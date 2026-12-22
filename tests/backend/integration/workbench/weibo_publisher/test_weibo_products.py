"""WEIBO-13 微博商品只在获授权工作台账号间共享，提醒已读按账号隔离。"""
from __future__ import annotations

import pytest
from sqlalchemy import select

from app.domain.foundation import AuditLog
from app.domain.notifications import Notification
from app.domain.users import CustomRole

pytestmark = pytest.mark.integration
URL = "/api/workbench/weibo/products"


def sync(client, headers, *items):
    response = client.post(f"{URL}/sync", headers=headers, json={"items": list(items)})
    assert response.status_code == 200, response.text
    return response.json()["items"]


def capture(cost="100", at=0, **fields):
    return {"goods": "00123", "capture": {"syncedAt": at, "cost": cost, **fields}}


def test_weibo_products_require_permission_for_all_operations(client, viewer_headers):
    for method, suffix, body in (
        ("GET", "", None),
        ("POST", "/sync", {"items": [capture()]}),
        ("POST", "/00123/read", {"alertId": "obsolete"}),
    ):
        assert client.request(method, URL + suffix, json=body).status_code == 401
        denied = client.request(method, URL + suffix, headers=viewer_headers, json=body)
        assert denied.status_code == 403
        assert denied.json()["details"]["required"] == (["weibo.use", "weibo.collect"] if suffix == "/sync" else ["weibo.use"])


def test_collection_grant_cannot_sync_edited_product_fields(client, headers, viewer_headers):
    role = client.put("/api/roles/VIEWER", headers=headers, json={
        "name": "仅采集", "permissions": ["weibo.use", "weibo.collect"],
    })
    assert role.status_code == 200, role.text
    first, = sync(client, viewer_headers, capture())
    item = {**capture(), "product": {"code": "EDIT", "updatedAt": 1}}
    denied = client.post(URL + "/sync", headers=viewer_headers, json={"items": [item]})
    assert denied.status_code == 403
    assert client.get(URL, headers=viewer_headers).json()["items"] == [first]


def test_shared_product_edit_preserves_capture_and_rejects_concurrent_changes(client, headers, viewer_headers):
    first, = sync(client, headers, capture())
    body = {"code": "YYW001", "peer": "同行", "peerCode": None, "price": "110.00",
            "privatePrice": "108.00", "expectedVersion": None, "expectedCost": "100.00"}
    path = URL + "/00123"
    assert client.patch(path, headers=viewer_headers, json=body).status_code == 403
    edited = client.patch(path, headers=headers, json=body)
    assert edited.status_code == 200
    item = edited.json()
    assert item["capture"] == first["capture"]
    assert item["product"]["privatePrice"] == "108.00"
    assert client.patch(path, headers=headers, json=body).status_code == 409
    sync(client, headers, capture("90", 2))
    body["expectedVersion"] = item["product"]["updatedAt"]
    assert client.patch(path, headers=headers, json=body).status_code == 409


def test_weibo_sync_independent_versions_prevent_stale_overwrite(client, db, headers):
    other = {"goods": "456", "product": {"code": "YYW002", "updatedAt": 0}}
    first = capture(at=3, original="99", camp="87654321", game="王者荣耀")
    first["product"] = {"updatedAt": 0, "floorPriceAuto": False, "privatePrice": "109.99"}
    created = sync(client, headers, first, other)
    assert [item["goods"] for item in created] == ["00123", "456"]
    assert all("priceAlert" not in item for item in created)
    changed = capture("3", at=2)
    changed["product"] = {"updatedAt": 5, "floorPriceAuto": True, "price": "110"}
    current, = sync(client, headers, changed)
    assert current["capture"] == {**first["capture"], "cost": "100.00", "original": "99.00"}
    assert current["product"] == {**changed["product"], "price": "110.00"}
    assert "priceAlert" not in current
    stale = capture("1", at=3)
    stale["product"] = {"updatedAt": 1, "price": "2"}
    assert sync(client, headers, stale) == [current]
    assert len(client.get(URL, headers=headers).json()["items"]) == 2
    logs = db.scalars(select(AuditLog).where(AuditLog.entity_type == "weibo_product",
                                            AuditLog.entity_id == "00123")).all()
    assert len(logs) == 2
    assert all(log.actor == "admin" for log in logs)


def test_weibo_price_alert_is_per_account_and_per_change(seeded_client, seeded_db, headers, operator_headers):
    seeded_db.merge(CustomRole(code="OPERATOR", name="微博商品测试", permissions=["weibo.use"]))
    seeded_db.flush()
    client = seeded_client
    sync(client, headers, capture(original="200", display="222.20"))
    changed, = sync(client, headers, capture("99.99", 1, original="300", display="221"))
    alert = changed["priceAlert"]
    assert alert["id"] and alert["at"] > 0
    assert alert["changes"] == [
        {"label": "原价", "before": "200.00", "after": "300.00", "delta": "+100.00"},
        {"label": "折后提货价", "before": "100.00", "after": "99.99", "delta": "-0.01"},
        {"label": "展示价", "before": "222.20", "after": "221.00", "delta": "-1.20"},
    ]
    body = {"alertId": alert["id"]}
    path = f"{URL}/00123/read"
    for _ in range(2):
        read = client.post(path, headers=headers, json=body)
        assert read.status_code == 200
        assert "priceAlert" not in read.json()
    assert "priceAlert" not in client.get(URL, headers=headers).json()["items"][0]
    assert client.get(URL, headers=operator_headers).json()["items"] == [changed]
    same, = sync(client, operator_headers, capture("99.99", 2, original="300.00", display="221"))
    assert same["priceAlert"] == alert
    assert "priceAlert" not in client.get(URL, headers=headers).json()["items"][0]
    newer, = sync(client, operator_headers, capture("102.00", 3, original="300", display="221"))
    assert newer["priceAlert"]["id"] != alert["id"]
    assert client.post(path, headers=headers, json=body).status_code == 409
    cost = {"label": "折后提货价", "before": "99.99", "after": "102.00", "delta": "+2.01"}
    assert newer["priceAlert"]["changes"] == [alert["changes"][0], cost, alert["changes"][2]]
    assert client.get(URL, headers=headers).json()["items"] == [
        {**newer, "priceAlert": {**newer["priceAlert"], "changes": [cost]}},
    ]
    assert client.post(path, headers=headers, json={**body, "userId": 2}).status_code == 422
    assert client.post(f"{URL}/999/read", headers=headers, json=body).status_code == 404
    reads = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "weibo_product_read")).all()
    assert len(reads) == 1
    assert reads[0].after_json == {"alertId": alert["id"], "userId": 1}
    assert seeded_db.scalar(select(Notification)) is None


def test_weibo_rejects_private_content_and_invalid_versions_atomically(client, headers):
    for invalid in (
        {"goods": "1"},
        {"goods": "1234567890123456789", "product": {"updatedAt": 1}},
        {"goods": "１２", "product": {"updatedAt": 1}},
        {"goods": 123, "product": {"updatedAt": 1}},
        {"goods": "1", "capture": {"original": "10"}},
        {"goods": "1", "capture": {"syncedAt": -1}},
        {"goods": "1", "capture": {"syncedAt": "1"}},
        {"goods": "1", "product": {"updatedAt": 9999999999999}},
        {"goods": "1", "capture": {"syncedAt": 1, "capturedAt": True}},
        {"goods": "1", "capture": {"syncedAt": 1, "cost": 100}},
        {"goods": "1", "capture": {"syncedAt": 1, "cost": "1.001"}},
        {"goods": "1", "product": {"updatedAt": 1, "privatePrice": "0"}},
        {"goods": "1", "product": {"updatedAt": 1, "floorPriceAuto": "true"}},
        {"goods": "1", "product": {"updatedAt": 1, "copy": "公开文案"}},
        {"goods": "1", "product": {"updatedAt": 1, "peer": "https://example.org/sensitive"}},
        {"goods": "1", "capture": {"syncedAt": 1, "images": ["secret"]}},
        {"goods": "1", "capture": {"syncedAt": 1, "title": "商家原始标题"}},
        {"goods": "1", "capture": {"syncedAt": 1, "game": "照片 data:image/png;base64,abc"}},
        {"goods": "1", "capture": {"syncedAt": 1, "detail": "https://example.org"}},
        {"goods": "1", "capture": {"syncedAt": 1}, "priceAlert": {"id": "fake"}},
        {"goods": "1", "capture": {"syncedAt": 1}, "apiKey": "secret"},
        {"goods": "1", "capture": {"syncedAt": 1}, "jobs": []},
    ):
        response = client.post(f"{URL}/sync", headers=headers, json={"items": [capture(), invalid]})
        assert response.status_code == 422, invalid
    assert client.get(URL, headers=headers).json() == {"items": []}


def test_weibo_sync_batch_limit_and_unique_goods(client, headers):
    rows = [{"goods": str(i), "product": {"updatedAt": 0}} for i in range(101)]
    for invalid in ([], rows, [rows[0], rows[0]]):
        assert client.post(f"{URL}/sync", headers=headers, json={"items": invalid}).status_code == 422
    assert sync(client, headers, *rows[:100]) == rows[:100]
    assert sync(client, headers, rows[100]) == [rows[100]]
    assert len(client.get(URL, headers=headers).json()["items"]) == 101


def test_weibo_concurrent_import_keeps_each_sources_newest_snapshot(v1_engine):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from uuid import uuid4

    from sqlalchemy.orm import Session
    from sqlalchemy.schema import CreateSchema, DropSchema

    from app.core.security import DEV_USERS
    from app.domain.base import Base
    from app.domain.users import Team, User
    from app.domain.weibo import WeiboProduct, WeiboProductRead
    from app.workbench.weibo_publisher import schemas, service

    # 两个连接必须能看到真实提交。使用测试库里的独立 schema，避免提交到共享夹具表。
    name = f"weibo_import_{uuid4().hex}"
    with v1_engine.begin() as connection:
        connection.execute(CreateSchema(name))
    engine = v1_engine.execution_options(schema_translate_map={None: name})
    barrier = Barrier(2, timeout=10)

    def upload(goods, capture_at, product_at):
        batch = schemas.SyncRequest.model_validate({"items": [
            {"goods": key, "capture": {"syncedAt": capture_at, "cost": str(capture_at)},
             "product": {"updatedAt": product_at, "code": f"YYW{product_at}"}}
            for key in goods
        ]})
        with Session(engine, autoflush=False) as session, session.begin():
            session.connection()
            barrier.wait()
            service.sync_products(session, DEV_USERS["admin"], batch)

    try:
        Base.metadata.create_all(engine, tables=[
            table.__table__ for table in (Team, User, WeiboProduct, WeiboProductRead, AuditLog)
        ])
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(upload, ("123", "456"), 11, 20)
            second = pool.submit(upload, ("456", "123"), 10, 21)
            first.result(timeout=15)
            second.result(timeout=15)
        with Session(engine) as session:
            rows = service.list_products(session, DEV_USERS["admin"]).items
            assert {row.goods for row in rows} == {"123", "456"}
            for row in rows:
                assert (row.capture.synced_at, row.capture.cost) == (11, "11.00")
                assert (row.product.updated_at, row.product.code) == (21, "YYW21")
    finally:
        with v1_engine.begin() as connection:
            connection.execute(DropSchema(name, cascade=True))


def test_weibo_unread_changes_merge_by_price_and_account(seeded_client, seeded_db, headers, operator_headers):
    seeded_db.merge(CustomRole(code="OPERATOR", name="微博商品测试", permissions=["weibo.use"]))
    seeded_db.flush()
    client = seeded_client
    path = f"{URL}/00123/read"
    sync(client, headers, capture(original="200", display="300"))
    first, = sync(client, headers, capture(at=1, original="210", display="300"))
    first_alert = first["priceAlert"]
    assert client.post(path, headers=headers, json={"alertId": first_alert["id"]}).status_code == 200

    second, = sync(client, headers, capture("90", 2, original="210", display="300"))
    cost = {"label": "折后提货价", "before": "100.00", "after": "90.00", "delta": "-10.00"}
    second_alert = second["priceAlert"]
    assert second_alert["changes"] == [cost]
    assert second_alert["id"] != first_alert["id"]
    unread = client.get(URL, headers=operator_headers).json()["items"][0]["priceAlert"]
    assert unread == {**second_alert, "changes": [*first_alert["changes"], cost]}
    assert client.post(path, headers=headers, json={"alertId": second_alert["id"]}).status_code == 200

    # 再次修改已读过的同一项，旧版已读仍应覆盖更早的原价变化。
    latest, = sync(client, operator_headers, capture("85", 10, original="210", display="320"))
    changes = [
        {"label": "折后提货价", "before": "90.00", "after": "85.00", "delta": "-5.00"},
        {"label": "展示价", "before": "300.00", "after": "320.00", "delta": "+20.00"},
    ]
    latest_alert = latest["priceAlert"]
    assert latest_alert["changes"] == [*first_alert["changes"], *changes]
    assert latest_alert["id"] != second_alert["id"]
    assert client.get(URL, headers=headers).json()["items"][0]["priceAlert"] == {
        **latest_alert, "changes": changes,
    }
    assert client.post(path, headers=operator_headers, json={"alertId": second_alert["id"]}).status_code == 409
    assert client.post(path, headers=operator_headers, json={"alertId": latest_alert["id"]}).status_code == 200
    assert "priceAlert" not in client.get(URL, headers=operator_headers).json()["items"][0]
    assert client.get(URL, headers=headers).json()["items"][0]["priceAlert"]["changes"] == changes


def test_weibo_legacy_alert_retains_its_readers_after_new_changes(seeded_client, seeded_db, headers, operator_headers):
    from uuid import uuid4

    from app.core.money import to_money
    from app.domain.weibo import WeiboProduct

    seeded_db.merge(CustomRole(code="OPERATOR", name="微博商品测试", permissions=["weibo.use"]))
    old = {"label": "原价", "before": "190.00", "after": "200.00", "delta": "+10.00"}
    legacy = {"id": str(uuid4()), "at": 123, "changes": [old]}
    seeded_db.add(WeiboProduct(goods="00123", capture={"syncedAt": 1}, price_alert=legacy,
                               original=to_money("200"), cost=to_money("100")))
    seeded_db.flush()
    client = seeded_client
    current, = client.get(URL, headers=headers).json()["items"]
    assert current["priceAlert"] == legacy
    assert "priceUpdatedAt" not in current["capture"]
    assert client.post(f"{URL}/00123/read", headers=headers, json={"alertId": legacy["id"]}).status_code == 200
    current, = sync(client, operator_headers, capture("95", 2, original="200"))
    cost = {"label": "折后提货价", "before": "100.00", "after": "95.00", "delta": "-5.00"}
    assert current["priceAlert"]["changes"] == [old, cost]
    assert client.get(URL, headers=headers).json()["items"][0]["priceAlert"]["changes"] == [cost]


def test_weibo_imported_cost_change_time_survives_same_price_and_read(seeded_client, headers):
    client = seeded_client
    first, = sync(client, headers, capture(at=30, capturedAt=10, priceUpdatedAt=20))
    assert first["capture"]["priceUpdatedAt"] == 20
    same, = sync(client, headers, capture("100.00", 40, shelfStatus="已下架", priceUpdatedAt=40))
    assert same["capture"]["priceUpdatedAt"] == 20
    archive, = sync(client, headers, {"goods": "00123", "product": {"updatedAt": 50, "privatePrice": "120"}})
    assert archive["capture"]["priceUpdatedAt"] == 20
    added, = sync(client, headers, capture(at=60, original="200", capturedAt=10, priceUpdatedAt=20))
    assert added["capture"]["priceUpdatedAt"] == 20
    assert "priceAlert" not in added
    changed, = sync(client, headers, capture("90", 70, original="200", priceUpdatedAt=20))
    assert changed["capture"]["priceUpdatedAt"] == 70
    read = client.post(f"{URL}/00123/read", headers=headers, json={"alertId": changed["priceAlert"]["id"]})
    assert read.json()["capture"]["priceUpdatedAt"] == 70
    assert client.get(URL, headers=headers).json()["items"] == [read.json()]
    stale, = sync(client, headers, capture("60", 50, priceUpdatedAt=80))
    assert stale == read.json()
    next_item, = sync(client, headers, capture("90", 80, original="190", priceUpdatedAt=80))
    assert next_item["capture"]["priceUpdatedAt"] == 70
    assert [change["label"] for change in next_item["priceAlert"]["changes"]] == ["原价"]


def test_weibo_first_or_missing_cost_has_no_price_change_time(client, headers):
    for invalid in (-1, "10", True, 9999999999999):
        body = {"items": [capture(at=10, priceUpdatedAt=invalid)]}
        assert client.post(f"{URL}/sync", headers=headers, json=body).status_code == 422
    blank, = sync(client, headers, {"goods": "00123", "capture": {
        "syncedAt": 1, "priceUpdatedAt": 1, "original": "300", "display": "200",
    }})
    assert "priceUpdatedAt" not in blank["capture"]
    initial, = sync(client, headers, capture(at=5, capturedAt=3, priceUpdatedAt=4))
    assert initial["capture"]["cost"] == "100.00"
    assert "priceUpdatedAt" not in initial["capture"]
    assert "priceAlert" not in initial
    unknown, = sync(client, headers, {"goods": "2", "capture": {
        "syncedAt": 10, "capturedAt": 9, "cost": "3", "priceUpdatedAt": 0,
    }})
    assert unknown["capture"]["cost"] == "3.00"
    assert "priceUpdatedAt" not in unknown["capture"]
    still_unknown, = sync(client, headers, {"goods": "2", "capture": {
        "syncedAt": 20, "cost": "3", "priceUpdatedAt": 15,
    }})
    assert "priceUpdatedAt" not in still_unknown["capture"]
    first, = sync(client, headers, {"goods": "3", "capture": {"syncedAt": 10, "priceUpdatedAt": 25, "cost": "1"}})
    assert "priceUpdatedAt" not in first["capture"]
    newer, = sync(client, headers, {"goods": "3", "capture": {"syncedAt": 20, "cost": "2"}})
    assert newer["capture"]["priceUpdatedAt"] == 20


def test_weibo_price_time_distinguishes_delayed_cost_updates_from_other_changes(client, headers):
    initial, = sync(client, headers, capture(at=10, original="200", display="250"))
    assert "priceUpdatedAt" not in initial["capture"]
    assert initial["capture"]["cost"] == "100.00"
    other, = sync(client, headers, capture(at=20, original="190", display="240", priceUpdatedAt=19))
    assert "priceUpdatedAt" not in other["capture"]
    assert [item["label"] for item in other["priceAlert"]["changes"]] == ["原价", "展示价"]
    delayed, = sync(client, headers, capture("90", 40, original="190", display="240", priceUpdatedAt=30))
    assert delayed["capture"]["priceUpdatedAt"] == 30
    same, = sync(client, headers, capture("90.00", 50, priceUpdatedAt=45))
    assert same["capture"]["priceUpdatedAt"] == 30
    stale_time, = sync(client, headers, capture("80", 60, priceUpdatedAt=50))
    assert stale_time["capture"]["priceUpdatedAt"] == 60
    future_time, = sync(client, headers, capture("70", 70, priceUpdatedAt=71))
    assert future_time["capture"]["priceUpdatedAt"] == 70
    missing, = sync(client, headers, {"goods": "00123", "capture": {"syncedAt": 80, "original": "180"}})
    assert "priceUpdatedAt" not in missing["capture"]
