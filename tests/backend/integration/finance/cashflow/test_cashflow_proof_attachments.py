"""PROOF-01 资金流水凭证写入：创建时附的凭证图随流水同事务落附件表，按 flow_no 关联。"""
from __future__ import annotations

import base64
import io
from datetime import date
from decimal import Decimal

import pytest
from PIL import Image
from sqlalchemy import select

from app.core.security import CurrentUser
from app.domain.attachments import Attachment
from app.finance.cashflow.writes.create import create_cashflow


TODAY = date(2026, 10, 17)
ALL_PERMS = frozenset({
    "studio.create", "finance.event.post", "finance.read", "finance.detail.read",
    "finance.order.event.post", "order.create", "order.read",
})


def _user() -> CurrentUser:
    return CurrentUser(
        id=1, username="proof-user", roles=frozenset(),
        permissions=ALL_PERMS, pool_ids=frozenset({1}), owner_scope="ALL",
    )


def _png_data_url() -> str:
    buffer = io.BytesIO()
    Image.new("RGB", (40, 40), "white").save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()


def test_create_cashflow_writes_proofs_to_flow(seeded_db, seeded_client):
    flow = create_cashflow(
        seeded_db,
        pool_id=1,
        occurred_on=TODAY,
        direction="OUT",
        ledger_type="BUSINESS",
        category="OTHER",
        amount=Decimal("12.50"),
        actor="pytest",
        note="with proof",
        user=_user(),
        proof_images=[_png_data_url(), _png_data_url()],
    )
    rows = seeded_db.scalars(
        select(Attachment).where(
            Attachment.entity_type == "cashflow",
            Attachment.entity_id == flow.flow_no,
            Attachment.deleted_at.is_(None),
        )
    ).all()
    from dataclasses import replace
    from app.settings.attachments.reads import list_proofs, proof_thumbnail

    from app.settings.auth.session import get_current_user

    assert len(rows) == 2
    viewer = replace(_user(), permissions=ALL_PERMS | {"cashflow.read"})
    keys = [flow.flow_no, "NOT_FOUND"]
    proofs = list_proofs(seeded_db, "cashflow", keys, viewer)
    assert {item.id for item in proofs} == {item.id for item in rows}
    assert list_proofs(seeded_db, "cashflow", keys, _user()) == proofs
    assert list_proofs(seeded_db, "cashflow", keys, replace(viewer, pool_ids=frozenset({2}))) == []
    assert Image.open(io.BytesIO(proof_thumbnail(proofs[0]))).size == (40, 40)
    assert all("支付凭证" in row.file_name for row in rows)

    def page(user, **params):
        seeded_client.app.dependency_overrides[get_current_user] = lambda: user
        response = seeded_client.get("/api/cashflows", params={"flow_no": flow.flow_no, "limit": 1, **params})
        assert response.status_code == 200, response.text
        return response.json()

    result = page(viewer, include_proof_files=True)
    assert result["total"] == 1 and Decimal(result["total_out"]) == Decimal("12.50")
    assert result["items"][0]["proof_files"] == [{"id": item.id, "file_name": item.file_name} for item in proofs]
    assert page(viewer, include_proof_hint=True)["items"][0]["has_proof"] is True
    assert page(viewer)["items"][0]["proof_files"] is None
    restricted = replace(viewer, permissions=frozenset({"cashflow.read"}))
    assert page(restricted, include_proof_files=True)["items"][0]["proof_files"] is None
    assert not page(replace(viewer, pool_ids=frozenset({2})), include_proof_files=True)["items"]
    for row in rows:
        row.deleted_at = row.created_at
    seeded_db.flush()
    assert page(viewer, include_proof_files=True)["items"][0]["proof_files"] == []


def test_create_cashflow_without_user_rejects_proofs(seeded_db):
    from app.core.errors import Validation

    with pytest.raises(Validation):
        create_cashflow(
            seeded_db,
            pool_id=1,
            occurred_on=TODAY,
            direction="IN",
            ledger_type="BUSINESS",
            category="OTHER",
            amount=Decimal("1"),
            actor="pytest",
            proof_images=[_png_data_url()],
        )


@pytest.mark.parametrize("scope", ["REFUND", "STUDIOEXP"])
def test_payment_proof_required_only_for_configured_manual_form(seeded_client, seeded_db, headers, scope, tmp_path, monkeypatch):
    from app.core.errors import Validation

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    response = seeded_client.post("/api/order-form-fields", headers=headers, json={
        "order_type_code": scope, "field_key": "proof_images", "label": "支付凭证", "required": False,
    })
    assert response.status_code in (200, 201), response.text
    field = response.json()
    assert not field["is_custom"]
    url = f"/api/order-form-fields/{field['id']}"

    def register(form, **extra):
        studio = form == "STUDIOEXP"
        return create_cashflow(
            seeded_db, pool_id=1, occurred_on=TODAY, direction="OUT",
            ledger_type="STUDIO" if studio else "BUSINESS", category="房租" if studio else "OTHER",
            form_extra_scope=None if studio else "REFUND", amount=Decimal("12.50"),
            actor="pytest", user=_user(), **extra,
        )

    register(scope)
    assert seeded_client.patch(url, headers=headers, json={"required": True}).status_code == 200
    register("REFUND" if scope == "STUDIOEXP" else "STUDIOEXP")
    for proofs in (None, []):
        with pytest.raises(Validation, match="支付凭证"):
            register(scope, proof_images=proofs, form_extra={"proof_images": "伪造"})
    register(scope, proof_images=[_png_data_url()])
    assert seeded_client.patch(url, headers=headers, json={"required": False}).status_code == 200
    register(scope)


def test_order_cashflow_proof_uses_order_permission_only_at_creation(seeded_client, seeded_db, headers, tmp_path, monkeypatch):
    from dataclasses import replace
    from uuid import uuid4

    from integration.finance.shared.finance_data import create_active_order
    from app.core.errors import PermissionDenied
    from app.settings.attachments import access
    from app.settings.auth.session import get_current_user

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    order_id = create_active_order(seeded_db, TODAY)
    field = seeded_client.post("/api/order-form-fields", headers=headers, json={
        "order_type_code": "REFUND", "field_key": "proof_images", "label": "支付凭证", "required": True,
    })
    assert field.status_code in (200, 201), field.text
    user = replace(_user(), permissions=frozenset({"order.read", "order.event.post"}))
    monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: user)
    payload = {
        "pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "OUT", "category": "OTHER",
        "amount": "84.00", "note": "补返点84", "proof_images": [_png_data_url()],
    }
    url = f"/api/orders/{order_id}/cashflows"
    key = {"Idempotency-Key": uuid4().hex}
    result = seeded_client.post(url, headers=key, json=payload)
    assert result.status_code == 201, result.text
    flow_no = result.json()["flow_no"]
    assert seeded_client.post(url, headers=key, json=payload).json()["flow_no"] == flow_no
    assert seeded_db.scalars(select(Attachment).where(
        Attachment.entity_type == "cashflow", Attachment.entity_id == flow_no,
    )).one()
    from app.settings.attachments.reads import get_attachment, list_attachments, list_proofs
    from app.settings.attachments.service import create_attachment
    from app.core.errors import NotFound

    own, = list_proofs(seeded_db, "cashflow", [flow_no], user)
    other = create_attachment(seeded_db, entity_type="cashflow", entity_id=flow_no,
                              file_name="other.png", content_type="image/png", content_base64=_png_data_url(),
                              user=replace(_user(), username="other"), allow_duplicate=True)
    assert list_proofs(seeded_db, "cashflow", [flow_no], user) == [own]
    assert list_attachments(seeded_db, entity_type="cashflow", entity_id=flow_no, user=user) == [own]
    assert get_attachment(seeded_db, own.id, user) == own
    with pytest.raises(PermissionDenied):
        get_attachment(seeded_db, other.id, user)
    restricted = replace(user, pool_ids=frozenset({2}))
    assert not list_proofs(seeded_db, "cashflow", [flow_no], restricted)
    with pytest.raises(NotFound):
        get_attachment(seeded_db, own.id, restricted)
    assert not list_proofs(seeded_db, "cashflow", [flow_no], replace(user, permissions=frozenset()))
    target = access.load_target(seeded_db, "cashflow", flow_no)
    with pytest.raises(PermissionDenied):
        access.assert_permission(user, target, write=True)
    assert seeded_client.post("/api/cashflows", headers={"Idempotency-Key": uuid4().hex},
                              json={**payload, "order_id": order_id}).status_code == 403


def test_proof_review_follows_account_rename_without_granting_other_accounts(seeded_db, tmp_path, monkeypatch):
    from dataclasses import replace
    from app.core.errors import PermissionDenied
    from app.domain.enums import AuditAction
    from app.settings.attachments.reads import get_attachment, list_proofs
    from app.shared.audit import record_audit

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    original = _user()
    flow = create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY, direction="OUT", ledger_type="BUSINESS",
        category="OTHER", amount=Decimal("84"), actor=original.username, user=original,
        proof_images=[_png_data_url()],
    )
    item, = list_proofs(seeded_db, "cashflow", [flow.flow_no], original)
    renamed = replace(original, username="renamed-user")
    for actor_id in (original.id, 2):
        record_audit(seeded_db, action=AuditAction.USER_UPDATE, entity_type="user", entity_id=actor_id,
                     actor=original.username, before={"username": original.username},
                     after={"username": renamed.username if actor_id == original.id else "other-user"})
        seeded_db.flush()
        if actor_id == original.id:
            assert list_proofs(seeded_db, "cashflow", [flow.flow_no], renamed) == [item]
            assert get_attachment(seeded_db, item.id, renamed) == item
        else:
            assert list_proofs(seeded_db, "cashflow", [flow.flow_no], renamed) == []
            with pytest.raises(PermissionDenied):
                get_attachment(seeded_db, item.id, renamed)


@pytest.mark.parametrize("endpoint,scope,grant", [
    ("deposits", "FUNDDEPOSIT", "deposit.post"),
    ("transfers", "FUNDTRANSFER", "finance.transfer"),
    ("rebates", "INVREBATE", "order.event.post"),
    ("reconciliations", "FUNDRECON", "reconciliation.create"),
])
def test_proof_write_review_and_revoke_in_same_session(
    seeded_db, seeded_client, headers, tmp_path, monkeypatch, endpoint, scope, grant,
):
    """独立操作授权能带图提交，撤权后旧令牌不能回放或继续查看原图。"""
    from integration.finance.shared.finance_data import create_active_order
    from app.core.tokens import build_access_token
    from app.domain.users import User
    from app.settings.auth.session import current_for_account

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    client = seeded_client
    user = seeded_db.get(User, 7)
    user.role, user.pool_ids = "FINANCE", [1, 2]
    seeded_db.flush()
    token = build_access_token(current_for_account(user, seeded_db), password_hash=user.password_hash)
    auth = {"Authorization": f"Bearer {token}", "Idempotency-Key": f"proof-{scope}"}
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from app.domain.trade_models.form_config import OrderFormField

    order_id = create_active_order(seeded_db, TODAY) if endpoint == "rebates" else None
    seed_catalog(seeded_db)
    seeded_db.flush()
    field = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == scope, OrderFormField.field_key == "proof_images",
    ))
    assert field and not field.is_custom and field.is_active

    def configure(permissions):
        response = client.put("/api/roles/FINANCE", headers=headers,
                              json={"name": "财务经办人", "permissions": permissions})
        assert response.status_code == 200, response.text
        assert set(client.get("/api/auth/me", headers=auth).json()["permissions"]) == set(permissions)

    day = TODAY.isoformat()
    body = {"amount": "84", "operator_user_ids": [7], "proof_images": [_png_data_url()]}
    if endpoint == "transfers":
        body.update(source_pool_id=1, target_pool_id=2, occurred_on=day)
    elif endpoint == "deposits":
        body.update(pool_id=1, paid_on=day)
    elif endpoint == "rebates":
        body.update(pool_id=1, rebate_type="BUY", collected_on=day, source_order_id=order_id)
    else:
        body.pop("amount")
        body.update(pool_id=1, reconciled_on=day, statement_balance="84", expected_system_balance="0", reason="实盘")
    url = f"/api/{endpoint}"
    configure([grant])
    created = client.post(url, headers=auth, json=body)
    assert created.status_code == 201, created.text
    if endpoint != "reconciliations":
        assert client.post(url, headers=auth, json=body).json() == created.json()
    items = seeded_db.scalars(select(Attachment).where(Attachment.created_by == user.username)).all()
    assert len(items) == (2 if endpoint == "transfers" else 1)
    for allowed in (True, False):
        if not allowed:
            configure([])
            assert client.post(url, headers=auth, json=body).status_code == 403
            if endpoint != "reconciliations":
                assert client.post(url + "/confirmation", headers=auth, json=body).status_code == 403
        for item in items:
            params = {"entity_type": item.entity_type, "entity_id": item.entity_id}
            listed = client.get("/api/attachments/proofs", headers=auth, params=params)
            assert listed.json()["total"] == int(allowed)
            for kind in ("thumbnail", "download"):
                response = client.get(f"/api/attachments/{item.id}/{kind}", headers=auth)
                assert response.status_code == (200 if allowed else 403), response.text[:100]
