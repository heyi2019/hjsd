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


def _png_data_url(color="white") -> str:
    buffer = io.BytesIO()
    Image.new("RGB", (40, 40), color).save(buffer, format="PNG")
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
    assert result["items"][0]["can_edit_proof"] is True
    readonly = replace(viewer, permissions=frozenset({"cashflow.read", "finance.read"}))
    assert page(readonly, include_proof_files=True)["items"][0]["can_edit_proof"] is False
    path = f"/api/attachments/{proofs[0].id}/proof"
    assert seeded_client.get(path).json()["can_edit"] is False
    assert seeded_client.put(path, json={"content_base64": _png_data_url("red")}).status_code == 403
    assert seeded_client.delete(path.removesuffix("/proof")).status_code == 403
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


def test_proof_exception_notify_creator_and_confirm(seeded_db, seeded_client, tmp_path, monkeypatch):
    """仅异常可通知，录入人收到一次首页消息，已读不核销，核实留痕且不改账。"""
    from dataclasses import replace
    from app.domain.foundation import AuditLog
    from app.finance.reconciliation import proof_scan
    from app.settings.attachments.ocr import OcrResult
    from app.settings.auth.session import get_current_user

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    monkeypatch.setattr(proof_scan, "recognize_amount", lambda _: OcrResult("隐私", ("11288.00",)))
    viewer = replace(_user(), permissions=ALL_PERMS | {"cashflow.read", "reconciliation.read", "notification.read"})
    creator = replace(viewer, username="pytest", id=10)
    reviewer = replace(viewer, permissions=viewer.permissions | {"reconciliation.resolve"})
    flow = create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY, direction="IN", ledger_type="BUSINESS",
        category="OTHER", amount=Decimal("11238"), actor=creator.username, user=creator,
        proof_images=[_png_data_url()],
    )
    url = "/api/reconciliations/proof-checks"
    target = f"{url}/{flow.flow_no}"
    inbox = "/api/notifications/inbox"
    current = reviewer
    seeded_client.app.dependency_overrides[get_current_user] = lambda: current
    assert seeded_client.get(url).json()["items"] == []
    assert proof_scan.scan_one(seeded_db)
    assert not proof_scan.scan_one(seeded_db)
    row, = seeded_client.get(url).json()["items"]
    assert row["issues"] == ["mismatch"] and row["difference"] == "50.00"
    assert "隐私" not in str(row)
    assert row["read_at"] is None and row["scanned_at"]
    read = {"version": row["version"]}
    assert seeded_client.post(target + "/read", json={"version": "0" * 64}).status_code == 409
    for _ in range(2):
        saved = seeded_client.post(target + "/read", json=read)
        assert saved.status_code == 200 and saved.json()["read_at"]
        assert seeded_client.get(url).json()["items"][0]["read_at"] == saved.json()["read_at"]
    assert len(list(seeded_db.scalars(select(AuditLog.id).where(AuditLog.action == "PROOF_READ")))) == 1
    from app.shared.audit import record_audit
    record_audit(seeded_db, action="PROOF_UNREAD", entity_type="cashflow", entity_id=flow.flow_no,
                 actor=reviewer.username, after={"user_id": reviewer.id, "version": row["version"]})
    assert seeded_client.get(url).json()["items"][0]["read_at"] is None
    assert seeded_client.post(target + "/read", json=read).status_code == 200
    assert seeded_client.get(url).json()["items"][0]["read_at"]
    current = creator
    assert seeded_client.get(url).json()["items"][0]["read_at"] is None
    data = {"action": "notify", "version": row["version"]}
    current = replace(reviewer, pool_ids=frozenset({2}))
    assert seeded_client.get(url).json()["items"] == []
    assert seeded_client.post(target, json=data).status_code == 409
    current = viewer
    assert seeded_client.post(target, json=data).status_code == 403
    current = reviewer
    page = seeded_client.get("/api/cashflows?proof_exception=true").json()
    assert page["total"] == 1 and page["items"][0]["proof_issues"] == ["mismatch"]
    assert Decimal(page["total_in"]) == flow.amount
    for _ in range(2):
        assert seeded_client.post(target, json=data).status_code == 200
    assert seeded_client.get(url).json()["items"][0]["notified"]
    assert not seeded_client.get(inbox).json()["items"]
    current = creator
    item, = seeded_client.get(inbox).json()["items"]
    assert item["entity_id"] == flow.flow_no and item["notification_type"] == "PROOF_NOTIFY"
    assert seeded_client.get(inbox + "?category=funds").json()["items"] == [item]
    from app.workbench.notifications.service import mark_read_batch
    mark_read_batch(seeded_db, [item["id"]], recipient_user_id=creator.id, actor=creator.username)
    assert seeded_client.get(url).json()["total"] == 1
    assert seeded_client.get(inbox).json()["items"] == []
    assert seeded_client.get(inbox + "?category=funds").json()["items"][0]["read_at"]
    image = seeded_db.scalar(select(Attachment).where(Attachment.entity_id == flow.flow_no))
    image.deleted_at = image.created_at
    seeded_db.flush()
    assert seeded_client.get(inbox).json()["items"] == []
    image.deleted_at = None
    seeded_db.flush()
    assert seeded_client.get(url + "/count").json() == {"total": 1}
    flow.amount = Decimal("11288")
    seeded_db.flush()
    assert seeded_client.get(inbox).json()["items"] == []
    assert seeded_client.get(url + "/count").json() == {"total": 0}
    flow.amount = Decimal("11238")
    seeded_db.flush()
    current = reviewer
    confirm = dict(data, action="confirm", reason="已比对原件")
    assert seeded_client.post(target, json=dict(confirm, version="0" * 64)).status_code == 409
    assert seeded_client.post(target, json=confirm).status_code == 200
    assert seeded_client.post(target, json=confirm).status_code == 409
    assert not seeded_client.get(url).json()["items"]
    assert seeded_client.get("/api/cashflows?proof_exception=true").json()["total"] == 0
    done, = seeded_client.get(url + "?reviewed=true").json()["items"]
    assert done["read_at"]
    assert done["reviewed_by"] == reviewer.username and done["reason"] == confirm["reason"]
    assert done["reviewed_at"] and flow.amount == Decimal("11238")
    assert list(seeded_db.scalars(select(AuditLog.action).where(
        AuditLog.action.in_(("PROOF_NOTIFY", "PROOF_REVIEW"))).order_by(AuditLog.id))) == ["PROOF_NOTIFY", "PROOF_REVIEW"]
    current = creator
    assert not seeded_client.get(inbox).json()["items"]
    flow.amount = Decimal("11288")
    seeded_db.flush()
    assert not seeded_client.get(url).json()["items"]
    flow.amount = Decimal("11287")
    seeded_db.flush()
    current = reviewer
    changed, = seeded_client.get(url).json()["items"]
    assert changed["difference"] == "1.00"
    assert changed["version"] != row["version"] and changed["read_at"] is None
    assert seeded_client.post(target + "/read", json=read).status_code == 409


def test_proof_exception_multiple_candidates_duplicates_and_failed_ocr(seeded_db, tmp_path, monkeypatch):
    """多候选能精确匹配则静默，同图复用、未识别独立判定，撤下图片立即重算。"""
    from dataclasses import replace
    from app.finance.reconciliation import proof_scan
    from app.finance.reconciliation.proof_checks import proof_check_page, proof_checks
    from app.settings.attachments.ocr import OcrResult

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    viewer = replace(_user(), permissions=ALL_PERMS | {"cashflow.read", "reconciliation.read"})
    results = iter([("12.39", "12.50"), ()])
    monkeypatch.setattr(proof_scan, "recognize_amount", lambda _: OcrResult("", next(results)))

    def register():
        return create_cashflow(
            seeded_db, pool_id=1, occurred_on=TODAY, direction="IN", ledger_type="BUSINESS",
            category="OTHER", amount=Decimal("12.50"), actor="pytest", user=viewer,
            proof_images=[_png_data_url()],
        )
    first = register()
    assert proof_scan.scan_one(seeded_db)
    assert not proof_checks(seeded_db, viewer)
    second = register()
    assert proof_scan.scan_one(seeded_db)
    assert {row["flow_no"]: row["issues"] for row in proof_checks(seeded_db, viewer)} == {
        first.flow_no: ["duplicate"], second.flow_no: ["unreadable", "duplicate"],
    }
    rows, total = proof_check_page(seeded_db, viewer, issue="duplicate", offset=1, limit=1)
    assert total == 2 and [row["flow_no"] for row in rows] == [first.flow_no]
    assert proof_checks(seeded_db, viewer, flow_numbers={first.flow_no}) == rows
    assert proof_check_page(seeded_db, viewer, limit=0) == ([], 2)
    image = seeded_db.scalar(select(Attachment).where(Attachment.entity_id == second.flow_no))
    image.deleted_at = image.created_at
    seeded_db.flush()
    assert not proof_checks(seeded_db, viewer)


def test_proof_exception_only_required_active_manual_scope(seeded_client, seeded_db, headers, tmp_path, monkeypatch):
    """手工必填凭证被撤下后提醒，配置取消必填则不再提醒。"""
    from dataclasses import replace
    from app.finance.reconciliation.proof_checks import proof_checks

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    field = seeded_client.post("/api/order-form-fields", headers=headers, json={
        "order_type_code": "STUDIOEXP", "field_key": "proof_images", "label": "支付凭证", "required": True,
    }).json()
    flow = create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY, direction="OUT", ledger_type="STUDIO",
        category="房租", amount=Decimal("12.50"), actor="pytest", user=_user(),
        proof_images=[_png_data_url()],
    )
    image = seeded_db.scalar(select(Attachment).where(Attachment.entity_id == flow.flow_no))
    image.deleted_at = image.created_at
    seeded_db.flush()
    viewer = replace(_user(), permissions=ALL_PERMS | {"cashflow.read.studio", "reconciliation.read"})
    row, = proof_checks(seeded_db, viewer)
    assert row["issues"] == ["missing"] and row["proof_files"] == []
    assert not proof_checks(seeded_db, replace(viewer, permissions=ALL_PERMS | {"cashflow.read", "reconciliation.read"}))
    assert seeded_client.patch(f"/api/order-form-fields/{field['id']}", headers=headers,
                               json={"required": False}).status_code == 200
    assert not proof_checks(seeded_db, viewer)


def test_proof_exception_edit_target_requires_order_access(seeded_db, seeded_client, tmp_path, monkeypatch):
    """凭证核对和录入人通知沿用订单查看、编辑权限，禁止串单。"""
    from dataclasses import replace
    from integration.finance.shared.finance_data import create_active_order
    from app.domain.trade_models.order import Order
    from app.finance.reconciliation import proof_scan
    from app.settings.attachments.ocr import OcrResult
    from app.settings.auth.session import get_current_user

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    monkeypatch.setattr(proof_scan, "recognize_amount", lambda _: OcrResult("", ("2.00",)))
    order_id = create_active_order(seeded_db, TODAY)
    account_id = seeded_db.get(Order, order_id).account_id
    viewer = replace(_user(), id=10, username="pytest", permissions=ALL_PERMS | {
        "cashflow.read", "reconciliation.read", "reconciliation.resolve", "notification.read",
    })
    flow = create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY, direction="OUT", ledger_type="BUSINESS",
        order_id=order_id, category="OTHER", amount=Decimal("1.00"), actor=viewer.username,
        user=viewer, proof_images=[_png_data_url()],
    )
    assert proof_scan.scan_one(seeded_db)
    current = viewer
    seeded_client.app.dependency_overrides[get_current_user] = lambda: current
    url = "/api/reconciliations/proof-checks"
    row, = seeded_client.get(url).json()["items"]
    assert row["order_id"] == order_id and row["account_id"] is None
    assert seeded_client.post(f"{url}/{flow.flow_no}", json={
        "version": row["version"], "action": "notify",
    }).status_code == 200
    inbox = "/api/notifications/inbox"
    assert seeded_client.get(inbox).json()["items"][0]["proof_order_id"] is None
    current = replace(viewer, permissions=viewer.permissions | {"order.update"})
    row, = seeded_client.get(url).json()["items"]
    notice, = seeded_client.get(inbox).json()["items"]
    assert row["order_id"] == notice["proof_order_id"] == order_id
    assert row["account_id"] == notice["proof_account_id"] == account_id
    current = replace(current, permissions=current.permissions - {"order.read"})
    assert seeded_client.get(inbox).json()["items"][0]["proof_order_id"] is None
    assert seeded_client.get(url).json()["items"][0]["order_id"] is None


def test_proof_ignores_same_order_rebate_even_when_difference_matches(seeded_db, tmp_path, monkeypatch):
    from dataclasses import replace
    from integration.finance.shared.finance_data import create_active_order
    from app.finance.reconciliation import proof_scan
    from app.finance.reconciliation.proof_checks import proof_checks
    from app.settings.attachments.ocr import OcrResult

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    monkeypatch.setattr(proof_scan, "recognize_amount", lambda _: OcrResult("", ("4815.00",)))
    viewer = replace(_user(), permissions=ALL_PERMS | {"cashflow.read", "reconciliation.read"})
    order_id = create_active_order(seeded_db, TODAY)

    def income(amount, proof=False):
        flow = create_cashflow(
            seeded_db, pool_id=1, occurred_on=TODAY, direction="IN", ledger_type="BUSINESS",
            order_id=order_id, category="OTHER", amount=Decimal(amount), actor="pytest", user=viewer,
            proof_images=[_png_data_url()] if proof else [],
        )
        flow.category = "SELL" if proof else "REBATE"
        seeded_db.flush()
        return flow

    sale = income("4500", True)
    assert proof_scan.scan_one(seeded_db)
    income("315")
    row, = proof_checks(seeded_db, viewer, flow_numbers={sale.flow_no})
    assert row["issues"] == ["mismatch"] and row["difference"] == "315.00"
    assert row["proof_amount"] == "4815.00" and "related_flows" not in row
    assert proof_checks(seeded_db, viewer) == [row]


def test_proof_multi_image_total_includes_trade_and_deposit_screenshots(seeded_db, tmp_path, monkeypatch):
    from dataclasses import replace
    from app.finance.reconciliation import proof_scan
    from app.finance.reconciliation.proof_checks import proof_checks
    from app.settings.attachments.ocr import OcrResult

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    viewer = replace(_user(), permissions=ALL_PERMS | {"cashflow.read", "reconciliation.read"})
    results = iter([OcrResult("已成交\n交付流程\n¥2840.50", ("2840.50",)),
                    OcrResult("¥1000.00", ("1000.00",)), OcrResult("¥2000.00", ("2000.00",)),
                    OcrResult("新增押金占用\n¥200.00", ("200.00",))])
    monkeypatch.setattr(proof_scan, "recognize_amount", lambda _: next(results))
    flow = create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY, direction="IN", ledger_type="BUSINESS",
        category="OTHER", amount=Decimal("2900.00"), actor="pytest", user=viewer,
        proof_images=[_png_data_url(color) for color in ("red", "blue", "green", "white")],
    )
    for _ in range(4):
        assert proof_scan.scan_one(seeded_db)
    row, = proof_checks(seeded_db, viewer)
    assert row["proof_amount"] == "6040.50" and row["difference"] == "3140.50"
    assert row["proof_files"][-1]["amounts"] == ["2840.50"]
    flow.amount = Decimal("6040.50")
    seeded_db.flush()
    assert not proof_checks(seeded_db, viewer)
    for item in seeded_db.scalars(select(Attachment).where(Attachment.id != row["proof_files"][-1]["id"],
                                                         Attachment.entity_id == flow.flow_no)):
        item.deleted_at = item.created_at
    seeded_db.flush()
    assert proof_checks(seeded_db, viewer)[0]["proof_amount"] == "2840.50"


def test_operator_proof_inbox_only_own_flows_and_personal_read(seeded_db, seeded_client, tmp_path, monkeypatch):
    from dataclasses import replace
    from app.domain.enums import AuditAction
    from app.finance.reconciliation import proof_scan
    from app.settings.attachments.ocr import OcrResult
    from app.settings.auth.session import get_current_user
    from app.shared.audit import record_audit

    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    monkeypatch.setattr(proof_scan, "recognize_amount", lambda _: OcrResult("", ("125.00",)))
    operator = replace(_user(), id=10, username="pytest", roles=("OPERATOR",),
                       permissions=ALL_PERMS | {"cashflow.read", "reconciliation.read", "notification.read"})
    reviewer = replace(_user(), roles=("ADMIN",), permissions=operator.permissions | {"reconciliation.resolve"})

    def register(user, color):
        flow = create_cashflow(
            seeded_db, pool_id=1, occurred_on=TODAY, direction="IN", ledger_type="BUSINESS",
            category="OTHER", amount=Decimal("100"), actor=user.username, user=user,
            proof_images=[_png_data_url(color)],
        )
        assert proof_scan.scan_one(seeded_db)
        return flow.flow_no

    mine = register(operator, "blue")
    other = register(reviewer, "red")
    url = "/api/reconciliations/proof-checks"
    current = reviewer
    seeded_client.app.dependency_overrides[get_current_user] = lambda: current
    rows = {row["flow_no"]: row for row in seeded_client.get(url).json()["items"]}
    assert set(rows) == {mine, other}
    current = operator
    assert seeded_client.get(url + "/count").json()["total"] == 1
    assert seeded_client.get(url + "?limit=1").json()["items"][0]["flow_no"] == mine
    assert seeded_client.get(url, params={"flow_no": other}).json()["items"] == []
    assert seeded_client.post(f"{url}/{other}/read", json={"version": rows[other]["version"]}).status_code == 409
    payload = {"version": rows[mine]["version"]}
    assert seeded_client.post(f"{url}/{mine}/read", json=payload).status_code == 200
    assert seeded_client.get(url).json()["items"][0]["read_at"]
    for action in ["confirm", "notify"]:
        assert seeded_client.post(f"{url}/{mine}", json={**payload, "action": action}).status_code == 403
    current = replace(operator, permissions=operator.permissions - {"notification.read"})
    assert seeded_client.post(f"{url}/{mine}/read", json=payload).status_code == 403
    current = reviewer
    assert seeded_client.get(url, params={"flow_no": mine}).json()["items"][0]["read_at"] is None
    assert seeded_client.post(f"{url}/{mine}", json={**payload, "action": "confirm"}).status_code == 200
    current = operator
    assert seeded_client.get(url).json()["total"] == 0
    assert seeded_client.get(url + "?reviewed=true").json()["total"] == 1
    current = replace(operator, username="renamed-operator")
    for uid in [operator.id, 9]:
        record_audit(seeded_db, action=AuditAction.USER_UPDATE, entity_type="user", entity_id=uid,
                     actor=operator.username, before={"username": operator.username},
                     after={"username": current.username if uid == operator.id else "someone-else"})
        assert seeded_client.get(url + "?reviewed=true").json()["total"] == int(uid == operator.id)


def test_proof_worker_rolls_back_pauses_and_recovers_without_logging_payload(monkeypatch, caplog):
    """扫描异常须回滚、退避，再次处理成功后恢复空闲轮询。"""
    from contextlib import contextmanager
    from types import SimpleNamespace
    from app.finance.reconciliation import proof_scan

    delays, outcomes = [], []
    scans = iter([RuntimeError("private-sentinel"), True, False])

    @contextmanager
    def transaction():
        try:
            yield object()
        except RuntimeError:
            outcomes.append("rollback")
            raise
        else:
            outcomes.append("commit")

    def scan(_db):
        result = next(scans)
        if isinstance(result, Exception):
            raise result
        return result

    def wait(delay):
        delays.append(delay)
        return len(delays) == 4

    stop = SimpleNamespace(wait=wait)
    monkeypatch.setattr(proof_scan, "Event", lambda: stop)
    monkeypatch.setattr(proof_scan, "Thread", lambda target, **kw: SimpleNamespace(start=target))
    monkeypatch.setattr(proof_scan, "get_session_factory", lambda: SimpleNamespace(begin=transaction))
    monkeypatch.setattr(proof_scan, "scan_one", scan)
    assert proof_scan.start_proof_worker() is stop
    assert delays == [5, 120, 1, 60]
    assert outcomes == ["rollback", "commit", "commit"]
    assert "RuntimeError" in caplog.text and "private-sentinel" not in caplog.text
