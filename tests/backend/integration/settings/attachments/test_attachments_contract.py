"""API-01 SYS-01-03 订单详情附件契约测试。"""
from __future__ import annotations

import base64
from datetime import date
from pathlib import Path

import pytest
from sqlalchemy import delete, select, text

from app.business.orders.creation.create import create_order
from app.domain.attachments import Attachment
from app.domain.foundation import AuditLog, DocumentSequence
from app.domain.options import OptionSet


@pytest.fixture(autouse=True)
def isolate_attachment_files(monkeypatch, tmp_path):
    from app.settings.attachments import files

    monkeypatch.setattr(files, "get_settings", lambda: type("Settings", (), {"attachment_storage_path": tmp_path})())


def test_new_database_does_not_initialize_attachment_numbering(seeded_db):
    from app.settings.field_definitions.catalog_seed import seed_catalog

    assert seeded_db.scalar(select(DocumentSequence).where(DocumentSequence.sequence_key == "ATTACHMENT")) is None
    seed_catalog(seeded_db, actor="pytest")
    dictionary = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "SEQUENCE_KEY"))
    assert dictionary is not None
    assert "ATTACHMENT" not in {item["value"] for item in dictionary.options}
    dictionary.options = [*dictionary.options, {"value": "ATTACHMENT", "label": "附件"}, {"value": "ORDER_CUSTOM", "label": "自定义"}]
    seeded_db.flush()
    seed_catalog(seeded_db, actor="pytest")
    assert "ATTACHMENT" not in {item["value"] for item in dictionary.options}
    assert {"value": "ORDER_CUSTOM", "label": "自定义"} in dictionary.options


def test_sequences_hide_retired_counters_but_keep_their_history(seeded_client, seeded_db, headers):
    seeded_db.add_all([
        DocumentSequence(sequence_key="ATTACHMENT", prefix="ATT", padding=4, current_value=7),
        DocumentSequence(sequence_key="INSTALLMENT", prefix="FQ", padding=4, current_value=4),
        DocumentSequence(sequence_key="IMPORT", prefix="IMP", padding=4, current_value=3),
        DocumentSequence(sequence_key="QUALITY_ISSUE", prefix="QI", padding=4, current_value=2),
        DocumentSequence(sequence_key="OTHER_ACTIVE", prefix="EX", padding=4, current_value=2),
    ])
    seeded_db.commit()
    response = seeded_client.get("/api/sequences", headers=headers)
    assert response.status_code == 200, response.text
    keys = {item["sequence_key"] for item in response.json()}
    assert {"ATTACHMENT", "INSTALLMENT", "IMPORT", "QUALITY_ISSUE"}.isdisjoint(keys)
    assert "OTHER_ACTIVE" in keys
    stored = set(seeded_db.scalars(select(DocumentSequence.sequence_key)))
    assert {"ATTACHMENT", "INSTALLMENT", "IMPORT", "QUALITY_ISSUE"} <= stored


def test_order_attachment_can_be_uploaded_listed_downloaded_and_deleted(
    seeded_client, seeded_db, headers
):
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest"
    )
    seeded_db.execute(delete(DocumentSequence).where(DocumentSequence.sequence_key == "ATTACHMENT"))
    seeded_db.commit()

    created = seeded_client.post(
        "/api/attachments",
        json={
            "entity_type": "order",
            "entity_id": order.order_no,
            "file_name": "回收凭证.png",
            "content_type": "image/png",
            "content_base64": base64.b64encode(b"png-test").decode(),
        },
        headers=headers,
    )
    assert created.status_code == 201, created.text
    item = created.json()
    assert "attachment_no" not in item
    assert "attachment_no" not in Attachment.__table__.c
    assert item["entity_id"] == order.order_no
    assert item["size_bytes"] == 8
    assert item["deleted_at"] is None

    listed = seeded_client.get(
        "/api/attachments",
        params={"entity_type": "order", "entity_id": order.order_no},
        headers=headers,
    )
    assert listed.status_code == 200, listed.text
    assert listed.json()["total"] == 1

    order_detail = seeded_client.get(
        f"/api/orders/{order.id}", headers=headers
    )
    assert order_detail.status_code == 200, order_detail.text
    assert order_detail.json()["attachments"][0]["id"] == item["id"]

    downloaded = seeded_client.get(
        f"/api/attachments/{item['id']}/download", headers=headers
    )
    assert downloaded.status_code == 200, downloaded.text
    assert downloaded.content == b"png-test"
    assert downloaded.headers["content-type"] == "image/png"

    deleted = seeded_client.delete(
        f"/api/attachments/{item['id']}", headers=headers
    )
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["deleted_at"] is not None

    audits = seeded_db.scalars(select(AuditLog).where(
        AuditLog.action.in_(["ATTACHMENT_UPLOAD", "ATTACHMENT_DELETE"]),
        AuditLog.entity_type == "order", AuditLog.entity_id == order.order_no,
    )).all()
    assert {audit.action for audit in audits} == {"ATTACHMENT_UPLOAD", "ATTACHMENT_DELETE"}
    assert all(audit.after_json["attachment_id"] == item["id"] for audit in audits)

    listed_after_delete = seeded_client.get(
        "/api/attachments",
        params={"entity_type": "order", "entity_id": order.order_no},
        headers=headers,
    )
    assert listed_after_delete.json()["total"] == 0


@pytest.mark.parametrize("kind", ["order", "cashflow"])
def test_saved_proof_replacement_is_atomic_and_keeps_audit(seeded_client, seeded_db, headers, kind):
    from io import BytesIO
    from PIL import Image
    from app.finance.cashflow.writes.create import create_cashflow
    from decimal import Decimal

    if kind == "order":
        number = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS",
                              trade_date=date(2026, 10, 17), actor="pytest").order_no
        stem = "业务凭证-1"
    else:
        number = create_cashflow(seeded_db, pool_id=1, occurred_on=date(2026, 10, 17), direction="OUT",
                                 ledger_type="BUSINESS", category="OTHER", amount=Decimal("10"), actor="pytest").flow_no
        stem = "支付凭证-1"
    seeded_db.commit()
    data = BytesIO()
    Image.new("RGB", (4, 4)).save(data, format="PNG")
    content = base64.b64encode(data.getvalue()).decode()
    params = {"entity_type": kind, "entity_id": number}
    original = seeded_client.post("/api/attachments", json={**params, "file_name": stem + ".png",
        "content_type": "image/png", "content_base64": content}, headers=headers).json()
    seeded_db.commit()
    url = f"/api/attachments/{original['id']}/proof"
    assert seeded_client.get(url, headers=headers).json()["can_edit"]
    assert seeded_client.put(url, json={"content_base64": "invalid"}, headers=headers).status_code == 422
    assert seeded_client.get(url, headers=headers).status_code == 200
    response = seeded_client.put(url, json={"content_base64": content}, headers=headers)
    assert response.status_code == 200, response.text
    replacement = response.json()
    assert replacement["id"] != original["id"] and replacement["file_name"] == stem + ".png"
    assert seeded_client.put(url, json={"content_base64": content}, headers=headers).status_code == 404
    assert seeded_client.delete(f"/api/attachments/{replacement['id']}", headers=headers).status_code == 200
    assert seeded_client.get("/api/attachments", params=params, headers=headers).json()["items"] == []
    deleted = seeded_db.scalars(select(AuditLog).where(AuditLog.action == "ATTACHMENT_DELETE",
                                AuditLog.entity_type == kind, AuditLog.entity_id == number))
    assert {entry.after_json["attachment_id"] for entry in deleted} == {original["id"], replacement["id"]}

    if kind == "cashflow":
        add = f"/api/attachments/cashflow/{number}/proof"
        payload = {"content_base64": content}
        assert seeded_client.post(add, json=payload, headers={"X-Dev-User": "viewer"}).status_code == 403
        for index in range(1, 4):
            response = seeded_client.post(add, json=payload, headers=headers)
            assert response.status_code == 201, response.text
            assert response.json()["file_name"] == f"支付凭证-{index}.png"
        assert seeded_client.post(add, json=payload, headers=headers).status_code == 422


def test_attachment_requires_existing_entity_and_read_permission(seeded_client, headers):
    missing = seeded_client.post(
        "/api/attachments",
        json={
            "entity_type": "order",
            "entity_id": "HS9999",
            "file_name": "x.txt",
            "content_type": "text/plain",
            "content_base64": base64.b64encode(b"x").decode(),
        },
        headers=headers,
    )
    assert missing.status_code == 404, missing.text

    no_auth = seeded_client.get(
        "/api/attachments",
        params={"entity_type": "order", "entity_id": "HS9999"},
    )
    assert no_auth.status_code == 401, no_auth.text


def test_duplicate_attachment_prompts_before_upload_and_can_continue(seeded_client, seeded_db, headers, monkeypatch, tmp_path):
    from app.settings.attachments import files

    monkeypatch.setattr(files, "get_settings", lambda: type("Settings", (), {"attachment_storage_path": Path(tmp_path)})())
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest")
    payload = {"entity_type": "order", "entity_id": order.order_no, "file_name": "receipt.txt",
        "content_type": "text/plain", "content_base64": base64.b64encode(b"same content").decode()}
    first = seeded_client.post("/api/attachments", json=payload, headers=headers)
    assert first.status_code == 201, first.text
    second = seeded_client.post("/api/attachments", json=payload, headers=headers)
    assert second.status_code == 409, second.text
    assert second.json()["code"] == "DUPLICATE_ATTACHMENT"
    assert len(list(tmp_path.iterdir())) == 1
    confirmed = seeded_client.post("/api/attachments", json={**payload, "allow_duplicate": True}, headers=headers)
    assert confirmed.status_code == 201, confirmed.text
    assert confirmed.json()["id"] != first.json()["id"]
    assert len(list(tmp_path.iterdir())) == 2


def test_legacy_attachment_remains_available_without_exposing_its_old_number(seeded_client, seeded_db, headers, tmp_path):
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest")
    (tmp_path / "old-file").write_bytes(b"legacy")
    old = Attachment(entity_type="order", entity_id=order.order_no,
        file_name="legacy.txt", storage_key="old-file", content_type="text/plain", size_bytes=6,
        sha256="a" * 64, created_by="pytest", updated_by="pytest")
    seeded_db.add(old)
    seeded_db.commit()

    listed = seeded_client.get("/api/attachments", params={"entity_type": "order", "entity_id": order.order_no}, headers=headers)
    assert listed.status_code == 200, listed.text
    assert listed.json()["items"][0]["id"] == old.id
    assert "attachment_no" not in listed.json()["items"][0]
    downloaded = seeded_client.get(f"/api/attachments/{old.id}/download", headers=headers)
    assert downloaded.status_code == 200 and downloaded.content == b"legacy"


def test_existing_attachment_number_constraint_can_be_relaxed_without_losing_history(seeded_db):
    from importlib.util import module_from_spec, spec_from_file_location
    import _repo

    path = _repo.BACKEND_DIR / "alembic" / "squashed_versions" / "0002_dictionary_codes.py"
    spec = spec_from_file_location("attachment_migration_0002", path)
    assert spec and spec.loader
    migration = module_from_spec(spec)
    spec.loader.exec_module(migration)

    old = Attachment(entity_type="order", entity_id="HS0001",
        file_name="old.txt", storage_key="old", content_type="text/plain", size_bytes=1,
        sha256="a" * 64, created_by="pytest", updated_by="pytest")
    seeded_db.add(old)
    seeded_db.flush()
    seeded_db.execute(text("ALTER TABLE public.attachments ADD COLUMN attachment_no VARCHAR(32)"))
    seeded_db.execute(text("UPDATE public.attachments SET attachment_no = 'ATT0001'"))
    seeded_db.execute(text("ALTER TABLE public.attachments ALTER COLUMN attachment_no SET NOT NULL"))

    assert migration.relax_attachment_number(seeded_db.connection()) is True
    assert migration.relax_attachment_number(seeded_db.connection()) is False
    new = Attachment(entity_type="order", entity_id="HS0001", file_name="new.txt",
        storage_key="new", content_type="text/plain", size_bytes=1, sha256="b" * 64,
        created_by="pytest", updated_by="pytest")
    seeded_db.add(new)
    seeded_db.flush()
    assert seeded_db.execute(text("SELECT attachment_no FROM public.attachments ORDER BY id")).scalars().all() == ["ATT0001", None]


def test_catalog_binary_upload_checks_permissions_and_deduplicates(seeded_client, seeded_db, headers):
    from io import BytesIO

    from PIL import Image
    from app.settings.field_definitions.games.game_catalog import CatalogDraft, save_entry
    from app.settings.field_definitions.games.game_types import list_game_types

    game = list_game_types(seeded_db)[0]
    entry = save_entry(seeded_db, game.id, CatalogDraft(kind="item", name="测试参考图"), "pytest")
    seeded_db.commit()
    path = f"/api/attachments/game-catalog/{entry['id']}/image?file_name=sample.png"
    image = BytesIO()
    Image.new("RGB", (2, 2), "red").save(image, "PNG")
    payload = image.getvalue()

    unauthorized = seeded_client.post(path, content=payload, headers={"X-Dev-User": "viewer", "Content-Type": "image/png"})
    assert unauthorized.status_code == 403
    request_headers = {**headers, "Content-Type": "image/png"}
    invalid = seeded_client.post(path, content=b"invalid", headers=request_headers)
    assert invalid.status_code in (400, 422)
    first = seeded_client.post(path, content=payload, headers=request_headers)
    assert first.status_code == 201, first.text
    again = seeded_client.post(path, content=payload, headers=request_headers)
    assert again.status_code == 201, again.text
    assert again.json()["id"] == first.json()["id"]
    download = seeded_client.get(f"/api/attachments/{first.json()['id']}/download", headers=headers)
    assert download.content == payload
