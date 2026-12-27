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
from app.domain.trade_models.cashflow import Cashflow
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


def test_create_cashflow_writes_proofs_to_flow(seeded_db):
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

    from app.finance.cashflow.reads.page import cashflow_page

    assert len(rows) == 2
    viewer = replace(_user(), permissions=ALL_PERMS | {"cashflow.read"})
    keys = [flow.flow_no, "NOT_FOUND"]
    proofs = list_proofs(seeded_db, "cashflow", keys, viewer)
    assert {item.id for item in proofs} == {item.id for item in rows}
    assert list_proofs(seeded_db, "cashflow", keys, _user()) == []
    assert list_proofs(seeded_db, "cashflow", keys, replace(viewer, pool_ids=frozenset({2}))) == []
    assert Image.open(io.BytesIO(proof_thumbnail(proofs[0]))).size == (40, 40)
    assert all("支付凭证" in row.file_name for row in rows)

    def page(user):
        return cashflow_page(seeded_db, sort_desc=True, limit=1, offset=0, user=user,
                             conditions=(Cashflow.id == flow.id,), include_proof_hint=True)

    result = page(viewer)
    assert result["count"] == 1 and result["expense"] == Decimal("12.50")
    assert result["items"][0]["has_proof"] is True
    assert not page(replace(viewer, pool_ids=frozenset({2})))["items"]
    for row in rows:
        row.deleted_at = row.created_at
    seeded_db.flush()
    assert page(viewer)["items"][0]["has_proof"] is False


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
