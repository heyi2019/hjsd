"""INVENTORY-04 库存下架与关联平台事件保持原子性。"""

from datetime import date
from dataclasses import replace
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
pytestmark = pytest.mark.db
from integration.shared.execution_snapshot import event_original
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import Session

from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
from app.business.orders.event_processing.consignment import platform_unlist_consignment, register_consignment
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
from app.business.orders.routers.inventory_offsale_router import inventory_offsale
from app.core.errors import Conflict, PermissionDenied, Validation
from app.core.database import get_db
from app.core.security import DEV_USERS
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.form_config import OrderFormField
from app.domain.base import Base
from app.domain.foundation import IdempotencyRecord
from app.settings.field_definitions.seeds import seed_foundation


@pytest.fixture
def committed_offsale_client(v1_engine, app):
    database = f"heijin_offsale_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=5)
    try:
        Base.metadata.create_all(engine)
        with Session(engine, autoflush=False) as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.commit()

        def request_db():
            with Session(engine, autoflush=False) as session:
                try:
                    yield session
                    session.commit()
                except Exception:
                    session.rollback()
                    raise

        app.dependency_overrides[get_db] = request_db
        with TestClient(app) as client:
            yield client, engine
    finally:
        app.dependency_overrides.pop(get_db, None)
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()


def test_inventory_offsale_concurrent_retries_commit_once(committed_offsale_client, headers):
    client, engine = committed_offsale_client
    with Session(engine) as session:
        order = create_order(session, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest", account_snapshot={"game_account": "concurrent-offsale"})
        register_consignment(session, order.id, occurred_on=date(2026, 11, 1), actor="pytest", form_extra={"consignment_platforms": ["测试平台"]})
        order_id = order.id
        session.commit()
    payload = {"reason": "结束代挂", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"}
    request_headers = {**headers, "Idempotency-Key": "concurrent-offsale"}
    barrier = Barrier(2, timeout=10)

    def synchronize(_conn, _cursor, statement, _params, _context, _many):
        if statement.startswith("INSERT INTO idempotency_records"):
            barrier.wait()

    event.listen(engine, "before_cursor_execute", synchronize)
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(lambda _: client.post(f"/api/orders/{order_id}/inventory-offsale", json=payload, headers=request_headers), range(2)))
    finally:
        event.remove(engine, "before_cursor_execute", synchronize)
    assert [response.status_code for response in results] == [200, 200]
    assert results[0].json() == results[1].json() == {"ok": True}
    with Session(engine) as session:
        events = session.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)).all()
        assert sum((item.form_extra or {}).get("operation_type") == "UNLIST" for item in events) == 1
        assert len(session.scalars(select(IdempotencyRecord).where(IdempotencyRecord.key == "concurrent-offsale")).all()) == 1


def test_inventory_offsale_failure_rolls_back_idempotency_and_allows_retry(committed_offsale_client, headers, monkeypatch):
    from app.business.orders.routers import inventory_offsale_router

    client, engine = committed_offsale_client
    with Session(engine) as session:
        order = create_order(session, order_type="HS", trade_date=date(2026, 11, 1), actor="pytest", account_snapshot={"game_account": "rollback-offsale"})
        order_id, account_id = order.id, order.account_id
        session.commit()
    payload = {"reason": "取消交易", "amount": "0", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"}
    request_headers = {**headers, "Idempotency-Key": "rollback-offsale"}
    original = inventory_offsale_router.complete_idempotency
    def fail(_record, _response):
        raise RuntimeError("出库完成前失败")
    monkeypatch.setattr(inventory_offsale_router, "complete_idempotency", fail)
    with pytest.raises(RuntimeError, match="出库完成前失败"):
        client.post(f"/api/orders/{order_id}/inventory-offsale", json=payload, headers=request_headers)
    with Session(engine) as session:
        assert session.get(Order, order_id).status == "ACTIVE"
        assert session.get(Account, account_id).status == "WAITING"
        assert not session.scalars(select(IdempotencyRecord).where(IdempotencyRecord.key == "rollback-offsale")).all()
    monkeypatch.setattr(inventory_offsale_router, "complete_idempotency", original)
    response = client.post(f"/api/orders/{order_id}/inventory-offsale", json=payload, headers=request_headers)
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(("order_type", "amount"), [("HS", "0"), ("HS", "30"), ("DG", None)])
def test_inventory_offsale_idempotent_retry_and_conflicting_payload(seeded_db, seeded_client, headers, order_type, amount):
    order = create_order(seeded_db, order_type=order_type, trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": f"retry-{order_type}"})
    buy = None
    if amount == "30":
        buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
    seeded_db.commit()
    payload = {"reason": "取消交易", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"}
    if amount is not None:
        payload["amount"] = amount
    if buy:
        payload.update(pool_id=buy.pool_id, offset_event_id=buy.id)
    url = f"/api/orders/{order.id}/inventory-offsale"
    request_headers = {**headers, "Idempotency-Key": "inventory-offsale-retry"}
    missing = seeded_client.post(url, json=payload, headers=headers)
    assert missing.status_code == 422
    first = seeded_client.post(url, json=payload, headers=request_headers)
    assert first.status_code == 200, first.text
    before = len(seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all())
    retry = seeded_client.post(url, json=payload, headers=request_headers)
    assert retry.status_code == 200 and retry.json() == first.json()
    assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()) == before
    conflict = seeded_client.post(url, json={**payload, "reason": "不同原因"}, headers=request_headers)
    assert conflict.status_code == 409
    admin = DEV_USERS["admin"]
    restricted = replace(admin, permissions=frozenset())
    with pytest.raises(PermissionDenied):
        inventory_offsale(order.id, InventoryOffsaleIn(**payload), seeded_db, restricted, idempotency_key="inventory-offsale-retry")


def _conditional_receipt(seeded_db, scope, dependency):
    core = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == scope, OrderFormField.field_key == dependency,
    ))
    if core is None:
        core = create_order_form_field(seeded_db, order_type_code=scope, field_key=dependency,
                                       label="依赖字段", actor="pytest")
        core.is_custom = False
        seeded_db.flush()
    create_order_form_field(
        seeded_db, order_type_code=scope, field_key="receipt", label="条件凭据", actor="pytest",
        required_when={"field": dependency, "op": "filled"},
    )


def test_active_platforms_are_server_derived_and_legacy_whitespace_is_consistent(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": "server-listing-state"})
    first, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                                    form_extra={"consignment_platforms": ["平台甲", "平台乙"], "consignment_price": "120"})
    unlisted, _ = platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 2), actor="pytest",
                                               reason="平台下架", form_extra={"consignment_event_id": first.id,
                                               "consignment_platforms": ["平台甲"], "platform_unlist_scope": "PLATFORM"})
    # 历史资料可能带空格；读侧与写入前校验必须使用相同的归一化。
    unlisted.form_extra = {**unlisted.form_extra, "consignment_platforms": [" 平台甲 "]}
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert response.status_code == 200, response.text
    listings = response.json()["orders"][0]["active_consignments"]
    assert [(item["event_id"], item["platform"], item["price"]) for item in listings] == [(first.id, "平台乙", "120")]
    assert listings[0]["listed_at"].startswith("2026-11-01")
    events = response.json()["orders"][0]["events"]
    unlisted_at = next(event["occurred_at"] for event in events if event["id"] == unlisted.id)
    assert response.json()["detail_view"]["lifecycle"]["removed_at"] == unlisted_at
    import csv
    import io
    exported = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "full"})
    assert exported.status_code == 200, exported.text
    record = next(row for row in csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))) if row["订单号"] == order.order_no)
    assert record["下架时间"] == unlisted_at[:16].replace("T", " ")
    relisted = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "OPERATE", "operation_type": "CONSIGNMENT", "occurred_on": "2026-11-03",
        "form_extra": {"consignment_platforms": ["平台甲"]},
    })
    assert relisted.status_code == 201, relisted.text


def test_financial_reversal_does_not_become_unlisting_time(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "reversal-not-unlisting"})
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
    post_event(seeded_db, order.id, event_type="CANCEL", amount="20", occurred_on=date(2026, 11, 2),
               actor="pytest", offset_event_id=buy.id, pool_id=buy.pool_id, reason="部分退款")
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["detail_view"]["lifecycle"]["removed_at"] is None


@pytest.mark.parametrize("order_type", ["HS", "DG"])
def test_inventory_offsale_without_platform_listing_keeps_unlisted_time(seeded_db, seeded_client, headers, order_type):
    order = create_order(seeded_db, order_type=order_type, trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"no-listing-{order_type}"})
    seeded_db.commit()
    payload = {"reason": "取消", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"}
    if order_type == "HS":
        payload["amount"] = "0"
    saved = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert saved.status_code == 200, saved.text
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200, detail.text
    assert detail.json()["detail_view"]["lifecycle"]["removed_at"] == "2026-11-02T12:00:00"
    from app.business.orders.editing.mutations import update_order
    update_order(seeded_db, order.id, actor="pytest", trade_date=date(2026, 12, 1))
    seeded_db.commit()
    shifted = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    assert shifted["detail_view"]["lifecycle"]["removed_at"] == "2026-12-02T12:00:00"


def test_historical_system_unlisting_has_consistent_execution_and_export_platform(seeded_db, seeded_client, headers):
    from io import BytesIO
    from openpyxl import load_workbook

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "historical-system-unlist"})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                                      form_extra={"consignment_platforms": ["平台甲"]})
    unlisting, _ = platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 2), actor="pytest",
                                               form_extra={"consignment_event_id": listing.id, "consignment_platforms": ["平台甲"]})
    unlisting.form_extra = {**unlisting.form_extra, "platform_unlist_scope": "SYSTEM"}
    seeded_db.commit()
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200, detail.text
    assert set(detail.json()["detail_view"]["lifecycle"]) == {"sold_at", "removed_at"}
    execution_row = next(row for row in detail.json()["detail_view"]["execution_rows"] if row["event_id"] == unlisting.id)
    assert execution_row["platform"] == "本系统"
    exported = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200, exported.text
    sheet = list(load_workbook(BytesIO(exported.content), data_only=True)["操作明细"].values)
    rows = [dict(zip(sheet[0], row)) for row in sheet[1:]]
    assert next(row for row in rows if row["事件号"] == unlisting.event_no)["平台"] == execution_row["platform"]


def test_consignment_platform_code_keeps_original_name_after_rename(seeded_db, seeded_client, headers):
    from app.domain.options import OptionSet
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from scripts.test_example_seed import seed_example_catalog

    seed_catalog(seeded_db, actor="pytest")
    seed_example_catalog(seeded_db)
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "platform-snapshot", "game_type": "game_01",
                                           "channel_region": "channel_01", "game_password": "fixture-password"},
                         form_extra={"business_responsible_ids": [1]})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                                      form_extra={"consignment_platforms": ["intermediary_platform_02"]})
    assert listing.form_extra["consignment_platform_labels"] == {"intermediary_platform_02": "盼之"}
    dictionary = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "INTERMEDIARY_PLATFORM"))
    dictionary.options = [{**item, "label": "平台新名"} if item["value"] == "intermediary_platform_02" else item
                          for item in dictionary.options]
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert response.status_code == 200, response.text
    detail = response.json()
    active = detail["orders"][0]["active_consignments"][0]
    assert active["platform"] == "intermediary_platform_02"
    assert active["platform_label"] == "盼之"
    assert any("盼之" in row["content"] for row in detail["detail_view"]["operation_rows"])
    exported = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "full"})
    assert exported.status_code == 200, exported.text
    assert "盼之" in exported.text
    assert "平台新名" not in exported.text


def test_editing_consignment_keeps_platform_name_snapshots_in_sync(seeded_db, seeded_client, headers):
    from app.domain.options import OptionSet
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from scripts.test_example_seed import seed_example_catalog

    seed_catalog(seeded_db, actor="pytest")
    seed_example_catalog(seeded_db)
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "platform-edit-snapshot", "game_type": "game_01",
                                           "channel_region": "channel_01", "game_password": "fixture-password"},
                         form_extra={"business_responsible_ids": [1]})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                                      form_extra={"consignment_platforms": ["intermediary_platform_02"]})
    unlisting, _ = platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 2), actor="pytest",
                                               form_extra={"consignment_event_id": listing.id,
                                                           "consignment_platforms": ["intermediary_platform_02"]})
    dictionary = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "INTERMEDIARY_PLATFORM"))
    dictionary.options = [{**item, "label": "更名后的盼之"} if item["value"] == "intermediary_platform_02" else item
                          for item in dictionary.options]
    seeded_db.commit()
    url = f"/api/orders/{order.id}/execution-edit"

    def edit(platform):
        return seeded_client.patch(url, headers=headers, json={"events": [{
            "id": listing.id, "expected_amount": "0", "amount": "0",
            "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": [platform]},
         "expected": event_original(seeded_db, listing.id, 'form_extra')}]})

    unchanged = edit("intermediary_platform_02")
    assert unchanged.status_code == 200, unchanged.text
    seeded_db.expire_all()
    assert listing.form_extra["consignment_platform_labels"] == {"intermediary_platform_02": "盼之"}

    changed = edit("intermediary_platform_01")
    assert changed.status_code == 200, changed.text
    seeded_db.expire_all()
    assert listing.form_extra["consignment_platform_labels"] == {"intermediary_platform_01": "千寻"}
    assert unlisting.form_extra["consignment_platforms"] == ["intermediary_platform_01"]
    assert unlisting.form_extra["consignment_platform_labels"] == {"intermediary_platform_01": "千寻"}
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200, detail.text
    assert detail.json()["orders"][0]["active_consignments"] == []


@pytest.mark.parametrize("dependency", ["platform_ids", "operator_user_ids"])
def test_consignment_conditions_use_selected_platform_and_operators(seeded_db, seeded_client, headers, dependency):
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": f"consignment-condition-{dependency}"})
    _conditional_receipt(seeded_db, "CONSIGN", dependency)
    seeded_db.commit()
    url = f"/api/orders/{order.id}/events"
    payload = {"event_type": "OPERATE", "operation_type": "CONSIGNMENT", "occurred_on": "2026-11-02",
               "operator_user_ids": [1], "form_extra": {"consignment_platforms": ["测试平台"]}}
    missing = seeded_client.post(url, json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422 and "条件凭据" in missing.text
    spoofed = seeded_client.post(url, json={**payload, "form_extra": {**payload["form_extra"], dependency: []}}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert spoofed.status_code == 422 and "条件凭据" in spoofed.text
    saved = seeded_client.post(url, json={**payload, "form_extra": {**payload["form_extra"], "receipt": "凭据A"}}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert saved.status_code == 201, saved.text
    assert saved.json()["event"]["form_extra"]["receipt"] == "凭据A"


@pytest.mark.parametrize(("order_type", "amount", "dependency"), [
    ("HS", "0", "reason"), ("HS", "30", "reason"), ("TH", "0", "reason"),
    ("TH", "30", "reason"), ("DG", None, "reason"),
    ("HS", "30", "amount"), ("DG", None, "listing_id"),
])
def test_inventory_cancellation_conditions_use_parent_form_values(seeded_db, seeded_client, headers, order_type, amount, dependency):
    order = create_order(seeded_db, order_type=order_type, trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": f"condition-{order_type}-{amount}"})
    buy = None
    if order_type != "DG":
        buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100",
                            occurred_on=date(2026, 11, 1), actor="pytest")
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                         form_extra={"consignment_platforms": ["测试平台"]})
    scope = "INVOID" if order_type == "DG" else "INVREFUND"
    _conditional_receipt(seeded_db, scope, dependency)
    seeded_db.commit()
    payload = {"reason": "取消交易", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"}
    if amount is not None:
        payload["amount"] = amount
    if buy is not None and amount != "0":
        payload.update(pool_id=buy.pool_id, offset_event_id=buy.id)
    url = f"/api/orders/{order.id}/inventory-offsale"
    missing = seeded_client.post(url, json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    assert "条件凭据" in missing.text
    assert seeded_db.get(Order, order.id).status == "ACTIVE"
    spoofed = seeded_client.post(url, json={**payload, "form_extra": {dependency: ""}}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert spoofed.status_code == 422 and "条件凭据" in spoofed.text
    saved = seeded_client.post(url, json={**payload, "form_extra": {"receipt": "凭据A"}}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert saved.status_code == 200, saved.text
    assert seeded_db.get(Order, order.id).form_extra["receipt"] == "凭据A"


def test_plain_order_cancellation_conditions_use_reason(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": "plain-conditional-cancel"})
    _conditional_receipt(seeded_db, "ORDERCANC", "reason")
    seeded_db.commit()
    url = f"/api/orders/{order.id}/cancel"
    missing = seeded_client.post(url, json={"reason": "取消交易"}, headers=headers)
    assert missing.status_code == 422 and "条件凭据" in missing.text
    saved = seeded_client.post(url, json={"reason": "取消交易", "form_extra": {"receipt": "凭据A"}}, headers=headers)
    assert saved.status_code == 200, saved.text
    assert seeded_db.get(Order, order.id).form_extra["receipt"] == "凭据A"


def test_inventory_refund_records_selected_operators(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": "refund-operators"})
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100",
                        occurred_on=date(2026, 11, 1), actor="pytest")
    seeded_db.commit()
    response = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "reason": "取消交易", "amount": "30", "pool_id": buy.pool_id, "offset_event_id": buy.id,
        "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00", "operator_user_ids": [1, 2],
    })
    assert response.status_code == 200, response.text
    refund = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "CANCEL"))
    assert refund.operator_user_ids == [1, 2]
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == refund.event_no))
    assert flow is not None and flow.operator_user_ids == [1, 2]


@pytest.mark.parametrize(("is_sale", "dependency"), [
    (False, "reason"), (False, "refund_amount"), (True, "amount"), (True, "cancel_amount"),
])
def test_cancel_event_conditions_use_reason_and_amount(seeded_db, seeded_client, headers, is_sale, dependency):
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": f"conditional-event-{is_sale}"})
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
    source = buy
    if is_sale:
        source, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="200",
                               occurred_on=date(2026, 11, 1), actor="pytest")
    _conditional_receipt(seeded_db, "ORDERCANC" if is_sale else "INVREFUND", dependency)
    seeded_db.commit()
    payload = {"event_type": "CANCEL", "amount": "30", "occurred_on": "2026-11-02", "reason": "取消交易",
               "offset_event_id": source.id, "pool_id": source.pool_id, "finalize_sale_cancel": is_sale}
    url = f"/api/orders/{order.id}/events"
    missing = seeded_client.post(url, json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422 and "条件凭据" in missing.text
    saved = seeded_client.post(url, json={**payload, "form_extra": {"receipt": "凭据A"}}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert saved.status_code == 201, saved.text
    assert saved.json()["event"]["form_extra"]["receipt"] == "凭据A"


@pytest.mark.parametrize("dependency", ["reason", "listing_id", "unlisted_at"])
def test_platform_unlist_conditions_use_original_form_values(seeded_db, seeded_client, headers, dependency):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": f"platform-condition-{dependency}"})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                                      form_extra={"consignment_platforms": ["测试平台"]})
    _conditional_receipt(seeded_db, "INVOID", dependency)
    seeded_db.commit()
    payload = {"event_type": "OPERATE", "operation_type": "UNLIST", "occurred_on": "2026-11-02", "reason": "平台下架",
               "form_extra": {"consignment_event_id": listing.id, "consignment_platforms": ["测试平台"],
                              "platform_unlisted_at": "2026-11-02T12:00", "platform_unlist_scope": "PLATFORM"}}
    url = f"/api/orders/{order.id}/events"
    missing = seeded_client.post(url, json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422 and "条件凭据" in missing.text
    saved = seeded_client.post(url, json={**payload, "form_extra": {**payload["form_extra"], "receipt": "凭据A"}}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert saved.status_code == 201, saved.text
    assert saved.json()["event"]["form_extra"]["receipt"] == "凭据A"


@pytest.mark.parametrize(("order_type", "amount", "scope", "other_scope"), [
    ("HS", "0", "INVREFUND", "INVOID"),
    ("HS", "30", "INVREFUND", "INVOID"),
    ("DG", None, "INVOID", "INVREFUND"),
])
def test_offsale_uses_its_own_custom_fields(seeded_db, seeded_client, headers, order_type, amount, scope, other_scope):
    order = create_order(seeded_db, order_type=order_type, trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": f"fields-{order_type}-{amount}"})
    buy = None
    if order_type == "HS":
        buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100",
                            occurred_on=date(2026, 11, 1), actor="pytest")
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                         form_extra={"consignment_platforms": ["测试平台"]})
    for field_scope, key, label in [(scope, "receipt", "取消凭据"), (other_scope, "other", "其他操作凭据")]:
        create_order_form_field(seeded_db, order_type_code=field_scope, field_key=key,
                                label=label, required=True, actor="pytest")
    seeded_db.commit()
    payload = {"reason": "取消", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"}
    if amount is not None:
        payload["amount"] = amount
    if buy is not None and amount != "0":
        payload.update(pool_id=buy.pool_id, offset_event_id=buy.id)
    url = f"/api/orders/{order.id}/inventory-offsale"
    missing = seeded_client.post(url, json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    assert "取消凭据" in missing.text
    assert seeded_db.get(Order, order.id).status == "ACTIVE"
    done = seeded_client.post(url, json={**payload, "form_extra": {"receipt": "凭据A"}}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert done.status_code == 200, done.text
    assert seeded_db.get(Order, order.id).form_extra["receipt"] == "凭据A"


def test_plain_order_cancel_cannot_skip_required_fields(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": "plain-cancel-fields"})
    create_order_form_field(seeded_db, order_type_code="ORDERCANC", field_key="receipt",
                            label="取消凭据", required=True, actor="pytest")
    seeded_db.commit()
    url = f"/api/orders/{order.id}/cancel"
    missing = seeded_client.post(url, json={"reason": "取消", "form_extra_scope": "REFUND"}, headers=headers)
    assert missing.status_code == 422, missing.text
    assert "form_extra_scope" in missing.text
    assert seeded_db.get(Order, order.id).status == "ACTIVE"
    done = seeded_client.post(url, json={"reason": "取消",
                                        "form_extra": {"receipt": "凭据A"}}, headers=headers)
    assert done.status_code == 200, done.text
    assert seeded_db.get(Order, order.id).form_extra["receipt"] == "凭据A"


def test_sale_cancel_event_cannot_change_field_scope(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": "cancel-sale-fields"})
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="200",
                         occurred_on=date(2026, 11, 1), actor="pytest")
    create_order_form_field(seeded_db, order_type_code="ORDERCANC", field_key="receipt",
                            label="取消凭据", required=True, actor="pytest")
    seeded_db.commit()
    payload = {"event_type": "CANCEL", "finalize_sale_cancel": True, "amount": "50",
               "occurred_on": "2026-11-02", "offset_event_id": sale.id, "pool_id": sale.pool_id,
               "reason": "退货"}
    url = f"/api/orders/{order.id}/events"
    invalid = seeded_client.post(url, json={**payload, "form_extra_scope": "REFUND"}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert invalid.status_code == 422, invalid.text
    assert "form_extra_scope" in invalid.text
    missing = seeded_client.post(url, json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    assert "取消凭据" in missing.text
    done = seeded_client.post(url, json={**payload, "form_extra": {"receipt": "凭据A"}}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert done.status_code == 201, done.text
    assert done.json()["event"]["form_extra"]["receipt"] == "凭据A"


def test_consignment_event_cannot_change_field_scope(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
                         actor="pytest", account_snapshot={"game_account": "consignment-fields"})
    create_order_form_field(seeded_db, order_type_code="CONSIGN", field_key="receipt",
                            label="上架凭据", required=True, actor="pytest")
    seeded_db.commit()
    payload = {"event_type": "OPERATE", "operation_type": "CONSIGNMENT", "occurred_on": "2026-11-02",
               "form_extra": {"consignment_platforms": ["测试平台"]}}
    url = f"/api/orders/{order.id}/events"
    invalid = seeded_client.post(url, json={**payload, "form_extra_scope": "REFUND"}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert invalid.status_code == 422, invalid.text
    assert "form_extra_scope" in invalid.text
    missing = seeded_client.post(url, json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    assert "上架凭据" in missing.text
    done = seeded_client.post(url, json={**payload, "form_extra": {**payload["form_extra"], "receipt": "凭据A"}}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert done.status_code == 201, done.text
    assert done.json()["event"]["form_extra"]["receipt"] == "凭据A"


def test_failed_system_offsale_rolls_back_platform_events(seeded_db):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "atomic-offsale", "game_type": "王者荣耀"})
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
        form_extra={"consignment_platforms": ["测试平台"]})
    seeded_db.commit()
    order_id, account_id = order.id, order.account_id
    payload = InventoryOffsaleIn(reason=" ", occurred_on=date(2026, 11, 2), unlisted_at="2026-11-02T12:00")
    with pytest.raises(Validation):
        inventory_offsale(order_id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.rollback()
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)).all()
    assert all((event.form_extra or {}).get("operation_type") != "UNLIST" for event in events)
    assert seeded_db.get(Order, order_id).status == "ACTIVE"
    assert seeded_db.get(Account, account_id).status == "WAITING"


def test_system_offsale_cancels_order_and_unlists_platform(seeded_db):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "atomic-success", "game_type": "王者荣耀"})
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
        form_extra={"consignment_platforms": ["测试平台"]})
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 11, 2), unlisted_at="2026-11-02T12:00")
    assert inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex) == {"ok": True}
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    unlisted = [event for event in events if (event.form_extra or {}).get("operation_type") == "UNLIST"]
    assert len(unlisted) == 1
    assert unlisted[0].note is None
    assert unlisted[0].form_extra["platform_unlisted_at"] == "2026-11-02T12:00"
    assert order.status == "CANCELLED"
    assert seeded_db.get(Account, order.account_id).status == "VOID"


@pytest.mark.parametrize("invalid", ["sold", "out_of_stock", "wrong_inventory_type"])
def test_active_consignment_offsale_rejects_invalid_inventory_state(seeded_db, seeded_client, headers, invalid):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"invalid-active-inventory-{invalid}"})
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                         form_extra={"consignment_platforms": ["测试平台"]})
    account = seeded_db.get(Account, order.account_id)
    if invalid == "sold":
        account.status = "SOLD"
    elif invalid == "out_of_stock":
        account.inventory_status = "OUT_OF_STOCK"
    else:
        account.business_mode = "SELF"
        account.inventory_type = "RECOVERY"
    seeded_db.commit()
    state_before = (order.status, account.status, account.inventory_status, account.inventory_type)
    event_ids = seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id)).all()

    response = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-11-03", "unlisted_at": "2026-11-03T12:00"})

    assert response.status_code == 422, response.text
    seeded_db.refresh(order)
    seeded_db.refresh(account)
    assert (order.status, account.status, account.inventory_status, account.inventory_type) == state_before
    assert seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id)).all() == event_ids


@pytest.mark.parametrize(
    ("cycles", "with_listing"),
    [
        ([('1600', ['1600'])], False),
        ([('1600', ['600', '1000'])], True),
        ([('1000', ['1000']), ('600', ['600'])], True),
    ],
)
def test_fully_refunded_consignment_can_exit_inventory_without_changing_finance(seeded_db, cycles, with_listing):
    from app.business.shared.cancellation.cancellation_model import cancel_order
    from app.business.shared.listing_state import active_listings
    from app.domain.foundation import AuditLog
    from app.shared.orders.order_amounts import order_cashflow_profit

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"refunded-offsale-{uuid4().hex}"})
    if with_listing:
        register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                             form_extra={"consignment_platforms": ["测试平台"]})
    for sale_amount, refund_parts in cycles:
        sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount=sale_amount,
                             occurred_on=date(2026, 11, 1), actor="pytest")
        for refund_amount in refund_parts:
            post_event(seeded_db, order.id, event_type="CANCEL", amount=refund_amount,
                       offset_event_id=sale.id, pool_id=sale.pool_id, reason="售出退款",
                       occurred_on=date(2026, 11, 2), actor="pytest")
    seeded_db.flush()
    account = seeded_db.get(Account, order.account_id)
    assert order.status == "ACTIVE" and account.status == "WAITING" and account.inventory_status == "IN_STOCK"
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all()
    before = [(flow.id, flow.flow_no, flow.direction, flow.amount, flow.source_type, flow.source_id) for flow in flows]
    assert order_cashflow_profit(seeded_db, order.id) == 0
    with pytest.raises(Validation, match="订单已有登记事件"):
        cancel_order(seeded_db, order.id, actor="pytest", reason="普通取消")
    with pytest.raises(Validation, match="订单已有登记事件"):
        cancel_order(seeded_db, order.id, actor="pytest", reason="普通取消", allow_returned_sales=True)

    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 11, 3), unlisted_at="2026-11-03T12:00")
    key = uuid4().hex
    assert inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=key) == {"ok": True}
    assert inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=key) == {"ok": True}
    seeded_db.flush()
    after = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all()
    assert [(flow.id, flow.flow_no, flow.direction, flow.amount, flow.source_type, flow.source_id) for flow in after] == before
    assert order.status == "CANCELLED" and account.status == "VOID" and account.inventory_status == "OUT_OF_STOCK"
    assert active_listings(seeded_db, order.id) == set()
    assert order_cashflow_profit(seeded_db, order.id) == 0
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.entity_id == order.order_no, AuditLog.action == "ORDER_CANCEL"))


def test_fully_refunded_consignment_offsale_preserves_rebate_expense_and_profit(seeded_db):
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.rebate.rebate_create import create_rebate
    from app.shared.orders.order_amounts import order_cashflow_profit

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "refunded-offsale-with-profit"})
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="1600",
                         occurred_on=date(2026, 11, 1), actor="pytest")
    create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL", amount="100",
                  collected_on=date(2026, 11, 1), actor="pytest")
    create_cashflow(seeded_db, order_id=order.id, pool_id=sale.pool_id, occurred_on=date(2026, 11, 1),
                    actor="pytest", direction="OUT", category="OTHER", accounting_attribute="OTHER_EXPENSE", amount="20")
    post_event(seeded_db, order.id, event_type="CANCEL", amount="1600", offset_event_id=sale.id,
               pool_id=sale.pool_id, reason="售出退款", occurred_on=date(2026, 11, 2), actor="pytest")
    seeded_db.flush()
    before = [(flow.id, flow.direction, flow.amount, flow.source_id) for flow in seeded_db.scalars(
        select(Cashflow).where(Cashflow.order_id == order.id).order_by(Cashflow.id)
    )]
    assert order_cashflow_profit(seeded_db, order.id) == 80
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 11, 3), unlisted_at="2026-11-03T12:00")
    assert inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex) == {"ok": True}
    seeded_db.flush()
    after = [(flow.id, flow.direction, flow.amount, flow.source_id) for flow in seeded_db.scalars(
        select(Cashflow).where(Cashflow.order_id == order.id).order_by(Cashflow.id)
    )]
    assert after == before
    assert order_cashflow_profit(seeded_db, order.id) == 80


@pytest.mark.parametrize("refund_amount", ["600", "0"])
def test_finalized_consignment_sale_can_offsale_with_retained_income(seeded_db, seeded_client, headers, refund_amount):
    from decimal import Decimal
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.rebate.rebate_create import create_rebate
    from app.operations.reports.profit import order_profit_detail
    from app.shared.orders.order_amounts import order_cashflow_profit

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"finalized-sale-{refund_amount}"})
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="1600",
                         occurred_on=date(2026, 11, 1), actor="pytest")
    create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL", amount="100",
                  collected_on=date(2026, 11, 1), actor="pytest")
    create_cashflow(seeded_db, order_id=order.id, pool_id=sale.pool_id, occurred_on=date(2026, 11, 1),
                    actor="pytest", direction="OUT", category="OTHER", accounting_attribute="OTHER_EXPENSE", amount="20")
    seeded_db.commit()
    response = seeded_client.post(
        f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"event_type": "CANCEL", "finalize_sale_cancel": True, "amount": refund_amount,
              "occurred_on": "2026-11-02", "offset_event_id": sale.id, "pool_id": sale.pool_id,
              "reason": "取消售出并按实际退款回库"},
    )
    assert response.status_code == 201, response.text
    assert response.json()["event"]["form_extra"]["sale_cancel_finalized"] is True
    seeded_db.refresh(order)
    account = seeded_db.get(Account, order.account_id)
    seeded_db.refresh(account)
    assert (order.status, account.status, account.inventory_status) == ("ACTIVE", "WAITING", "IN_STOCK")
    flows_before = [(flow.id, flow.direction, flow.amount, flow.source_id) for flow in seeded_db.scalars(
        select(Cashflow).where(Cashflow.order_id == order.id).order_by(Cashflow.id)
    )]
    expected_profit = Decimal("1680") - Decimal(refund_amount)
    assert order_cashflow_profit(seeded_db, order.id) == expected_profit
    offsale = seeded_client.post(
        f"/api/orders/{order.id}/inventory-offsale", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-12-03", "unlisted_at": "2026-12-03T12:00"},
    )
    assert offsale.status_code == 200, offsale.text
    seeded_db.refresh(order)
    seeded_db.refresh(account)
    assert [(flow.id, flow.direction, flow.amount, flow.source_id) for flow in seeded_db.scalars(
        select(Cashflow).where(Cashflow.order_id == order.id).order_by(Cashflow.id)
    )] == flows_before
    assert (order.status, account.status, account.inventory_status) == ("CANCELLED", "VOID", "OUT_OF_STOCK")
    assert order_cashflow_profit(seeded_db, order.id) == expected_profit
    assert order_profit_detail(seeded_db, from_date=date(2026, 11, 1), to_date=date(2026, 11, 30))["items"] == []
    rows = order_profit_detail(seeded_db, from_date=date(2026, 12, 3), to_date=date(2026, 12, 3))["items"]
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, expected_profit)]
    listed = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers)
    assert listed.status_code == 200, listed.text
    assert listed.json()["items"][0]["system_offsale_profit_date"] == "2026-12-03"


def test_sale_refund_is_not_labeled_as_system_offsale_in_detail_or_export(seeded_db, seeded_client, headers):
    from io import BytesIO
    from openpyxl import load_workbook

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "sale-refund-distinct-from-system-offsale"})
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="1600",
                         occurred_on=date(2026, 11, 1), actor="pytest")
    seeded_db.commit()
    refund = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"event_type": "CANCEL", "finalize_sale_cancel": True, "amount": "600", "occurred_on": "2026-11-02",
              "offset_event_id": sale.id, "pool_id": sale.pool_id, "reason": "取消售出"})
    assert refund.status_code == 201, refund.text
    offsale = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-12-03", "unlisted_at": "2026-12-03T12:00"})
    assert offsale.status_code == 200, offsale.text

    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200, detail.text
    event_rows = detail.json()["detail_view"]["execution_rows"]
    refund_id = refund.json()["event"]["id"]
    assert next(row["platform"] for row in event_rows if row["event_id"] == refund_id) == "-"
    system_event = next(event for event in detail.json()["orders"][0]["events"]
                        if (event["form_extra"] or {}).get("platform_unlist_scope") == "SYSTEM")
    assert next(row["platform"] for row in event_rows if row["event_id"] == system_event["id"]) == "本系统"

    exported = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", "keyword": order.order_no})
    assert exported.status_code == 200, exported.text
    values = list(load_workbook(BytesIO(exported.content), data_only=True)["操作明细"].values)
    rows = [dict(zip(values[0], row)) for row in values[1:]]
    assert next(row["平台"] for row in rows if row["事件号"] == refund.json()["event"]["event_no"]) == "-"
    assert next(row["平台"] for row in rows if row["事件号"] == system_event["event_no"]) == "本系统"


@pytest.mark.parametrize("case", ["partial", "wrong_refund_flow", "missing_refund_flow", "new_unrefunded_sale", "account_sold"])
def test_refunded_consignment_offsale_rejects_unsettled_or_inconsistent_history(seeded_db, case):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"bad-refund-{case}"})
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="1600",
                         occurred_on=date(2026, 11, 1), actor="pytest")
    _, refund_flow = post_event(seeded_db, order.id, event_type="CANCEL", amount="600" if case == "partial" else "1600",
                                offset_event_id=sale.id, pool_id=sale.pool_id, reason="售出退款",
                                occurred_on=date(2026, 11, 2), actor="pytest")
    if case == "wrong_refund_flow":
        refund_flow.amount = "1599"
    elif case == "missing_refund_flow":
        seeded_db.delete(refund_flow)
    elif case == "new_unrefunded_sale":
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="200",
                   occurred_on=date(2026, 11, 3), actor="pytest")
    account = seeded_db.get(Account, order.account_id)
    order.status = "ACTIVE"
    account.status = "SOLD" if case == "account_sold" else "WAITING"
    seeded_db.flush()
    original_events = seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id)).all()
    original_flows = seeded_db.scalars(select(Cashflow.id).where(Cashflow.order_id == order.id)).all()

    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 11, 4), unlisted_at="2026-11-04T12:00")
    with pytest.raises(Validation):
        inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    assert order.status == "ACTIVE" and account.status == ("SOLD" if case == "account_sold" else "WAITING")
    assert seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id)).all() == original_events
    assert seeded_db.scalars(select(Cashflow.id).where(Cashflow.order_id == order.id)).all() == original_flows


@pytest.mark.parametrize("case", ["unconfirmed_partial", "wrong_refund_flow", "missing_refund_flow", "new_unrefunded_sale", "invalid_inventory_status"])
def test_cancelled_consignment_offsale_rejects_inconsistent_sale_history(seeded_db, seeded_client, headers, case):
    """历史已取消订单不能绕过售出、退款和资金凭证核对。"""
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"cancelled-bad-sale-{case}"})
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                         form_extra={"consignment_platforms": ["测试平台"]})
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="1600",
                         occurred_on=date(2026, 11, 1), actor="pytest")
    _, refund_flow = post_event(seeded_db, order.id, event_type="CANCEL",
                                amount="600" if case == "unconfirmed_partial" else "1600",
                                offset_event_id=sale.id, pool_id=sale.pool_id, reason="售出退款",
                                occurred_on=date(2026, 11, 2), actor="pytest")
    if case == "wrong_refund_flow":
        refund_flow.amount = "1599"
    elif case == "missing_refund_flow":
        seeded_db.delete(refund_flow)
    elif case == "new_unrefunded_sale":
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="200",
                   occurred_on=date(2026, 11, 3), actor="pytest")
    account = seeded_db.get(Account, order.account_id)
    order.status = "CANCELLED"
    account.status = "WAITING"
    if case == "invalid_inventory_status":
        account.inventory_status = "OUT_OF_STOCK"
    seeded_db.commit()
    original_events = seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all()
    original_flows = seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                                       .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all()

    response = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-11-04", "unlisted_at": "2026-11-04T12:00"})
    assert response.status_code == 422, response.text
    seeded_db.refresh(order)
    seeded_db.refresh(account)
    inventory_status = "OUT_OF_STOCK" if case == "invalid_inventory_status" else "IN_STOCK"
    assert (order.status, account.status, account.inventory_status) == ("CANCELLED", "WAITING", inventory_status)
    assert seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all() == original_events
    assert seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                             .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all() == original_flows


@pytest.mark.parametrize(("refund", "finalize", "expected_profit"), [
    ("1600", False, "80.00"), ("600", True, "1080.00"), ("0", True, "1680.00"),
])
def test_cancelled_consignment_offsale_accepts_valid_returned_sale_history(
    seeded_db, seeded_client, headers, refund, finalize, expected_profit,
):
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.rebate.rebate_create import create_rebate
    from app.operations.reports.profit import order_profit_detail
    from app.shared.orders.order_amounts import order_cashflow_profit

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"cancelled-valid-sale-{refund}"})
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="1600",
                         occurred_on=date(2026, 11, 1), actor="pytest")
    create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL", amount="100",
                  collected_on=date(2026, 11, 1), actor="pytest")
    create_cashflow(seeded_db, order_id=order.id, pool_id=sale.pool_id, occurred_on=date(2026, 11, 1),
                    actor="pytest", direction="OUT", category="OTHER", accounting_attribute="OTHER_EXPENSE", amount="20")
    seeded_db.commit()
    if finalize:
        cancellation = seeded_client.post(f"/api/orders/{order.id}/events",
            headers={**headers, "Idempotency-Key": uuid4().hex}, json={"event_type": "CANCEL", "amount": refund,
                "occurred_on": "2026-11-02", "offset_event_id": sale.id, "pool_id": sale.pool_id,
                "reason": "取消售出", "finalize_sale_cancel": True})
        assert cancellation.status_code == 201, cancellation.text
    else:
        post_event(seeded_db, order.id, event_type="CANCEL", amount=refund, offset_event_id=sale.id,
                   pool_id=sale.pool_id, reason="全额退款", occurred_on=date(2026, 11, 2), actor="pytest")
    seeded_db.refresh(order)
    account = seeded_db.get(Account, order.account_id)
    seeded_db.refresh(account)
    assert (order.status, account.status) == ("ACTIVE", "WAITING")
    order.status = "CANCELLED"  # 历史订单已取消，但账号仍保留在库存。
    seeded_db.commit()
    assert order_profit_detail(seeded_db)["items"] == []
    original_flows = seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                                       .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all()
    response = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-12-03", "unlisted_at": "2026-12-03T12:00"})
    assert response.status_code == 200, response.text
    seeded_db.refresh(account)
    assert account.status == "VOID" and account.inventory_status == "OUT_OF_STOCK"
    assert seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                             .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all() == original_flows
    assert str(order_cashflow_profit(seeded_db, order.id)) == expected_profit
    assert order_profit_detail(seeded_db, from_date=date(2026, 11, 1), to_date=date(2026, 11, 30))["items"] == []
    rows = order_profit_detail(seeded_db, from_date=date(2026, 12, 3), to_date=date(2026, 12, 3))["items"]
    assert [(row["order_id"], str(row["net_profit"])) for row in rows] == [(order.id, expected_profit)]


@pytest.mark.parametrize("has_listing", [False, True])
def test_system_offsale_retires_cancelled_consignment_inventory(seeded_db, has_listing):
    from app.business.shared.cancellation.cancellation_model import cancel_order
    from app.business.shared.listing_state import active_listings
    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": f"cancelled-stock-{has_listing}"})
    if has_listing:
        register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
            form_extra={"consignment_platforms": ["测试平台"]})
    flow = create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1),
        actor="pytest", direction="OUT", category="OTHER", accounting_attribute="OTHER_EXPENSE", amount="25.50")
    cancel_order(seeded_db, order.id, actor="pytest", reason="普通取消")
    assert order.status == "CANCELLED"
    assert seeded_db.get(Account, order.account_id).status == "WAITING"
    with pytest.raises(Conflict):
        post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST",
            occurred_on=date(2026, 11, 3), actor="pytest", form_extra={"platform_unlist_scope": "SYSTEM"})
    with pytest.raises(Validation, match="仅已取消代挂订单的本系统下架"):
        post_event(seeded_db, order.id, event_type="OPERATE", operation_type="DESCRIPTION",
            occurred_on=date(2026, 11, 3), actor="pytest", allow_cancelled_system_unlist=True)
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 11, 3), unlisted_at="2026-11-03T12:00")
    assert inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex) == {"ok": True}
    assert order.status == "CANCELLED"
    assert seeded_db.get(Account, order.account_id).status == "VOID"
    assert active_listings(seeded_db, order.id) == set()
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert [(item.id, item.direction, item.amount) for item in flows] == [(flow.id, "OUT", flow.amount)]
    report = order_profit_detail(seeded_db, from_date=date(2026, 11, 3), to_date=date(2026, 11, 3))
    assert [(row["order_id"], row["sale_date"], str(row["net_profit"])) for row in report["items"]] == [
        (order.id, "2026-11-03", "-25.50")
    ]
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    unlistings = [event for event in events if (event.form_extra or {}).get("operation_type") == "UNLIST"]
    assert len(unlistings) == 1
    assert unlistings[0].form_extra["platform_unlist_scope"] == "SYSTEM"
    assert (unlistings[0].form_extra.get("consignment_event_id") is not None) == has_listing


def test_system_offsale_ignores_unposted_platform_unlisting(seeded_db):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "unposted-unlist"})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
        form_extra={"consignment_platforms": ["测试平台"]})
    unlisted, _ = platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 2), actor="pytest",
        form_extra={"consignment_event_id": listing.id, "consignment_platforms": ["测试平台"]})
    unlisted.is_posted = False
    seeded_db.flush()
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 11, 3), unlisted_at="2026-11-03T12:00")
    inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    posted = [event for event in events if event.is_posted and (event.form_extra or {}).get("operation_type") == "UNLIST"]
    assert len(posted) == 1
    assert posted[0].form_extra["consignment_event_id"] == listing.id
    assert order.status == "CANCELLED"
    assert seeded_db.get(Account, order.account_id).status == "VOID"


def test_system_offsale_ignores_unposted_platform_listing(seeded_db):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "unposted-listing"})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
        form_extra={"consignment_platforms": ["测试平台"]})
    listing.is_posted = False
    seeded_db.flush()
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 11, 3), unlisted_at="2026-11-03T12:00")
    inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    unlistings = [event for event in events if (event.form_extra or {}).get("operation_type") == "UNLIST"]
    assert len(unlistings) == 1
    assert unlistings[0].form_extra["platform_unlist_scope"] == "SYSTEM"
    assert unlistings[0].form_extra.get("consignment_event_id") is None
    assert order.status == "CANCELLED"
    assert seeded_db.get(Account, order.account_id).status == "VOID"


def test_system_offsale_does_not_repeat_whitespace_platform_unlisting(seeded_db):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "whitespace-offsale", "game_type": "王者荣耀"})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
        form_extra={"consignment_platforms": [" 测试平台 "]})
    platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 2), actor="pytest",
        form_extra={"consignment_event_id": listing.id, "consignment_platforms": ["测试平台"]})
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 11, 3), unlisted_at="2026-11-03T12:00")
    inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    unlisted = [event for event in events if (event.form_extra or {}).get("operation_type") == "UNLIST"]
    assert len(unlisted) == 2
    platform = [event for event in unlisted if event.form_extra.get("platform_unlist_scope") == "PLATFORM"]
    system = [event for event in unlisted if event.form_extra.get("platform_unlist_scope") == "SYSTEM"]
    assert len(platform) == len(system) == 1
    assert platform[0].form_extra["consignment_event_id"] == listing.id
    assert system[0].form_extra.get("consignment_event_id") is None
    assert order.status == "CANCELLED"


def test_other_platform_unlisting_does_not_hide_remaining_platform(seeded_db):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "renamed-platform", "game_type": "王者荣耀"})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
        form_extra={"consignment_platforms": ["旧平台"]})
    post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST", occurred_on=date(2026, 11, 1),
        actor="pytest", form_extra={"platform_unlist_scope": "PLATFORM", "consignment_event_id": listing.id, "consignment_platforms": ["旧平台"]})
    listing.form_extra = {**listing.form_extra, "consignment_platforms": ["新平台"]}
    seeded_db.flush()
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 11, 2), unlisted_at="2026-11-02T12:00")
    inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    assert sum((event.form_extra or {}).get("operation_type") == "UNLIST" for event in events) == 2


def test_recovery_offsale_rolls_back_unlisting_when_refund_invalid(seeded_db):
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "atomic-recovery", "game_type": "王者荣耀"})
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
        form_extra={"consignment_platforms": ["测试平台"]})
    seeded_db.commit()
    order_id, account_id, buy_id = order.id, order.account_id, buy.id
    payload = InventoryOffsaleIn(reason="出库", occurred_on=date(2026, 11, 2),
        unlisted_at="2026-11-02T12:00", amount="200", pool_id=buy.pool_id, offset_event_id=buy_id)
    with pytest.raises(Validation):
        inventory_offsale(order_id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.rollback()
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)).all()
    assert all((event.form_extra or {}).get("operation_type") != "UNLIST" for event in events)
    assert seeded_db.get(Account, account_id).status == "WAITING"


def test_recovery_offsale_unlists_and_reverses_buy(seeded_db):
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "atomic-recovery-success", "game_type": "王者荣耀"})
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
        form_extra={"consignment_platforms": ["测试平台"]})
    payload = InventoryOffsaleIn(reason="出库", occurred_on=date(2026, 11, 2),
        unlisted_at="2026-11-02T12:00", amount="100", pool_id=buy.pool_id, offset_event_id=buy.id)
    assert inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex) == {"ok": True}
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    unlisting = next(event for event in events if (event.form_extra or {}).get("operation_type") == "UNLIST")
    assert unlisting.form_extra["platform_unlist_scope"] == "PLATFORM"
    assert unlisting.form_extra["consignment_platforms"] == ["测试平台"]
    assert any(event.event_type == "CANCEL" and event.offset_event_id == buy.id for event in events)
    assert seeded_db.get(Account, order.account_id).status == "VOID"


def test_recovery_cancellation_with_partial_refund_exits_inventory(seeded_db):
    from app.business.orders.router_outputs.list_payload import order_list_payload
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 1), actor="pytest", account_snapshot={"game_account": "partial-cancel", "game_type": "王者荣耀"})
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
    seeded_db.add_all([
        Cashflow(flow_no="CF-CANCEL-OTHER-IN", pool_id=buy.pool_id, occurred_on=date(2026, 11, 1), direction="IN", category="OTHER", amount=40, order_id=order.id, created_by="pytest", updated_by="pytest"),
        Cashflow(flow_no="CF-CANCEL-OTHER-OUT", pool_id=buy.pool_id, occurred_on=date(2026, 11, 1), direction="OUT", category="OTHER", amount=10, order_id=order.id, created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.flush()
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest", form_extra={"consignment_platforms": ["测试平台"]})
    payload = InventoryOffsaleIn(reason="取消入库", occurred_on=date(2026, 11, 2), unlisted_at="2026-11-02T12:00", amount="80", pool_id=buy.pool_id, offset_event_id=buy.id)
    assert inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex) == {"ok": True}
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    assert sum((event.form_extra or {}).get("operation_type") == "UNLIST" for event in events) == 1
    cancel = next(event for event in events if event.event_type == "CANCEL")
    assert cancel.amount == 80 and cancel.offset_event_id == buy.id
    assert seeded_db.get(Account, order.account_id).status == "VOID"
    assert seeded_db.get(Account, order.account_id).cost_amount == 20
    assert order.status == "CANCELLED"
    seeded_db.flush()
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == 10
    assert order_list_payload(seeded_db, [order])[0]["profit_base"] == 10


@pytest.mark.parametrize("has_buy", [False, True])
def test_unsold_cancellation_without_refund_keeps_existing_finance(seeded_db, has_buy):
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order
    order = create_order(seeded_db, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest", account_snapshot={"game_account": f"zero-cancel-{has_buy}", "game_type": "王者荣耀"})
    if has_buy:
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
    payload = InventoryOffsaleIn(reason="取消交易", occurred_on=date(2026, 11, 2), unlisted_at="2026-11-02T12:00", amount="0")
    assert inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex) == {"ok": True}
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    assert sum(event.event_type == "BUY" for event in events) == int(has_buy)
    assert all(event.event_type != "CANCEL" for event in events)
    assert seeded_db.get(Account, order.account_id).status == "VOID"
    assert order.status == "CANCELLED"
    seeded_db.flush()
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id]).get(order.id, 0) == (-100 if has_buy else 0)


def test_http_failure_rolls_back_and_retry_succeeds(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "atomic-http", "game_type": "王者荣耀"})
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
        form_extra={"consignment_platforms": ["测试平台"]})
    seeded_db.commit()
    order_id = order.id

    def transactional_db():
        try:
            yield seeded_db
            seeded_db.commit()
        except Exception:
            seeded_db.rollback()
            raise

    seeded_client.app.dependency_overrides[get_db] = transactional_db
    payload = {"reason": " ", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"}
    response = seeded_client.post(f"/api/orders/{order_id}/inventory-offsale", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code >= 400
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)).all()
    assert all((event.form_extra or {}).get("operation_type") != "UNLIST" for event in events)
    payload["reason"] = "结束代挂"
    response = seeded_client.post(f"/api/orders/{order_id}/inventory-offsale", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 200, response.text
    assert seeded_db.get(Order, order_id).status == "CANCELLED"
    response = seeded_client.post(f"/api/orders/{order_id}/inventory-offsale", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code >= 400
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)).all()
    assert sum((event.form_extra or {}).get("operation_type") == "UNLIST" for event in events) == 1


@pytest.mark.parametrize("timestamp", ["无效时间", "2026-11-03T12:00", "2026-11-02T12:00+08:00"])
def test_http_rejects_invalid_offsale_timestamp(seeded_db, seeded_client, headers, timestamp):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "invalid-offsale-time", "game_type": "王者荣耀"})
    response = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-11-02", "unlisted_at": timestamp})
    assert response.status_code in (400, 422)
    assert order.status == "ACTIVE"


def test_http_requires_order_update_permission(seeded_db, seeded_client):
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 11, 1),
        actor="pytest", account_snapshot={"game_account": "off-sale-no-permission", "game_type": "王者荣耀"})
    response = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**{"X-Dev-User": "finance"}, "Idempotency-Key": uuid4().hex}, json={"reason": "结束代挂", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"})
    assert response.status_code == 403
    assert order.status == "ACTIVE"
