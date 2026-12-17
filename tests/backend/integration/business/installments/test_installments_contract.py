"""API-01 installments 顶层集成契约：取消分摊/流水归属/负责人范围/末期取整/端点（ACC-01）。

按 class 拆分后的保留文件：仅含模块级 test 函数与共享 helper。
"""

from __future__ import annotations

from integration.shared.installment_service_data import _account, _order, _buy, _contract

from datetime import date, timedelta
from decimal import Decimal
import pytest
from sqlalchemy import select

from app.core.errors import NotFound
from app.core.security import CurrentUser
from app.domain.enums import (
    AccountStatus,
    InstallmentContractType,
    InstallmentStatus,
    ScheduleStatus)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.business.installments import _shared as inst__shared
from app.shared.orders.installment_amounts import total_receivable
from app.business.installments import queries as inst_queries
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.installments.repayments.cancel import cancel_installment as inst_cancel
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

TODAY = date(2026, 10, 12)
PAST = date(2026, 9, 1)


def test_unassigned_payment_is_pending_until_pool_is_linked(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.add(OrderFormField(order_type_code="INSTPAY", field_key="pool_id", label="收款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    key = {**headers, "Idempotency-Key": uuid4().hex}
    url = f"/api/installments/{contract.id}/payments"
    pending = seeded_client.post(url, headers=key, json={"amount": "20", "paid_on": TODAY.isoformat()})
    assert pending.status_code == 200, pending.text
    pending_id = pending.json()["pending_payment_id"]
    assert pending.json()["installment"]["pending_payments"][0]["id"] == pending_id
    repeat = seeded_client.post(url, headers=key, json={"amount": "20", "paid_on": TODAY.isoformat()})
    assert repeat.json()["pending_payment_id"] == pending_id
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no)) is None
    seeded_db.refresh(contract)
    assert contract.paid_amount == Decimal("0")
    linked = seeded_client.post(f"/api/installments/{contract.id}/payments/pending/{pending_id}/link", headers=headers, json={"pool_id": 2})
    assert linked.status_code == 200, linked.text
    assert Decimal(linked.json()["installment"]["paid_amount"]) == Decimal("20")
    assert linked.json()["installment"]["pending_payments"] == []
    again = seeded_client.post(f"/api/installments/{contract.id}/payments/pending/{pending_id}/link", headers=headers, json={"pool_id": 2})
    assert again.status_code == 200, again.text
    flows = seeded_db.execute(select(Cashflow.pool_id, Cashflow.amount).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no)).all()
    assert flows == [(2, Decimal("20"))]


def test_pending_payment_reserves_capacity_until_cancelled(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.add(OrderFormField(order_type_code="INSTPAY", field_key="pool_id", label="收款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/payments"
    pending = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={"amount": "80", "paid_on": TODAY.isoformat()})
    assert pending.status_code == 200, pending.text
    pending_id = pending.json()["pending_payment_id"]
    excess = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={"amount": "30", "paid_on": TODAY.isoformat(), "pool_id": 2})
    assert excess.status_code == 422, excess.text
    waived = seeded_client.post(f"/api/installments/{contract.id}/schedules/1/waive", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"amount": "30", "waived_on": TODAY.isoformat(), "reason": "测试"})
    assert waived.status_code == 422, waived.text
    terminated = seeded_client.post(f"/api/installments/{contract.id}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"cancelled_on": TODAY.isoformat(), "reason": "测试", "refund_amount": "0"})
    assert terminated.status_code == 409, terminated.text
    detail = seeded_client.get(f"/api/orders/{contract.order_id}", headers=headers).json()
    assert detail["installment_cancel_target"] is None
    assert "待关联收款" in detail["installment_cancel_block_reason"]
    cancelled = seeded_client.delete(f"{url}/pending/{pending_id}", headers=headers)
    assert cancelled.status_code == 204, cancelled.text
    detail = seeded_client.get(f"/api/orders/{contract.order_id}", headers=headers).json()
    assert detail["installment_cancel_target"]["id"] == contract.id
    assert detail["installment_cancel_block_reason"] is None
    posted = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={"amount": "30", "paid_on": TODAY.isoformat(), "pool_id": 2})
    assert posted.status_code == 200, posted.text
    rejected = seeded_client.post(f"{url}/pending/{pending_id}/link", headers=headers, json={"pool_id": 2})
    assert rejected.status_code == 409, rejected.text


def test_automatic_period_skips_fully_reserved_pending_period(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=2, per_period="100")
    seeded_db.add(OrderFormField(order_type_code="INSTPAY", field_key="pool_id", label="收款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/payments"
    first = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={"amount": "100", "paid_on": TODAY.isoformat()})
    assert first.status_code == 200, first.text
    second = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={"amount": "20", "paid_on": TODAY.isoformat(), "pool_id": 2})
    assert second.status_code == 200, second.text
    assert second.json()["schedule"]["period_no"] == 2


def test_early_settlement_without_account_waits_for_link(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=2, per_period="100")
    seeded_db.add(OrderFormField(order_type_code="INSTSETTLE", field_key="pool_id", label="收款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    key = {**headers, "Idempotency-Key": uuid4().hex}
    pending = seeded_client.post(f"{url}/settle-early", headers=key, json={"paid_on": TODAY.isoformat()})
    assert pending.status_code == 200, pending.text
    pending_id = pending.json()["settlement_pending_id"]
    assert Decimal(pending.json()["paid_amount"]) == 0
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no)) is None
    assert seeded_client.post(f"{url}/settle-early", headers=key, json={"paid_on": TODAY.isoformat()}).json()["settlement_pending_id"] == pending_id
    listed = seeded_client.get("/api/installments", headers=headers).json()["items"]
    saved = next(item for item in listed if item["id"] == contract.id)["pending_payments"]
    assert any(item["id"] == pending_id and item["scope"] == "INSTSETTLE" and item["period_no"] is None for item in saved)
    blocked = seeded_client.post(f"{url}/payments", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"amount": "1", "paid_on": TODAY.isoformat(), "pool_id": 2})
    assert blocked.status_code in (409, 422)
    linked = seeded_client.post(f"{url}/payments/pending/{pending_id}/link", headers=headers, json={"pool_id": 2})
    assert linked.status_code == 200, linked.text
    assert Decimal(linked.json()["installment"]["paid_amount"]) == Decimal("200")
    repeated = seeded_client.post(f"{url}/payments/pending/{pending_id}/link", headers=headers, json={"pool_id": 2})
    assert repeated.status_code == 200, repeated.text
    flows = seeded_db.execute(select(Cashflow.pool_id, Cashflow.amount).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no)).all()
    assert len(flows) == 2 and sum((amount for _, amount in flows), Decimal(0)) == Decimal("200")


def test_pending_settlement_requires_newly_triggered_fields_and_can_be_cancelled(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.add_all([
        OrderFormField(order_type_code="INSTSETTLE", field_key="pool_id", label="收款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"),
        OrderFormField(order_type_code="INSTSETTLE", field_key="receipt", label="结清凭据", field_type="TEXT", required=False, required_when={"field": "pool_id", "op": "filled"}, is_active=True, is_custom=True, created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    pending = seeded_client.post(f"{url}/settle-early", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"paid_on": TODAY.isoformat()})
    assert pending.status_code == 200, pending.text
    pending_id = pending.json()["settlement_pending_id"]
    link_url = f"{url}/payments/pending/{pending_id}/link"
    assert seeded_client.post(link_url, headers=headers, json={"pool_id": 2}).status_code == 422
    cancelled = seeded_client.delete(f"{url}/payments/pending/{pending_id}", headers=headers)
    assert cancelled.status_code == 204, cancelled.text
    assert seeded_client.post(link_url, headers=headers, json={"pool_id": 2, "form_extra": {"receipt": "凭据"}}).status_code == 409
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no)) is None


def test_default_reason_follows_form_configuration(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    contract.status = "OVERDUE"
    field = OrderFormField(order_type_code="INSTDEFAULT", field_key="reason", label="违约原因", field_type="TEXT", required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/default"
    assert seeded_client.post(url, headers=headers, json={}).status_code == 422
    field.required = False
    seeded_db.commit()
    response = seeded_client.post(url, headers=headers, json={})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "DEFAULTED"


@pytest.mark.parametrize(("scope", "action", "payload"), [
    ("INSTWAIVE", "waive", {"amount": "10", "waived_on": "2026-10-13"}),
    ("INSTEXTEND", "extend", {"new_due_on": "2099-01-01"}),
])
def test_schedule_reason_follows_form_configuration(seeded_db, seeded_client, headers, scope, action, payload):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    field = OrderFormField(order_type_code=scope, field_key="reason", label="原因", field_type="TEXT", required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/schedules/1/{action}"
    assert seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload).status_code == 422
    field.required = False
    seeded_db.commit()
    response = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(("scope", "action"), [("INSTCANCEL", "cancel"), ("INVCANCEL", "order-cancel")])
def test_cancellation_reason_follows_form_configuration(seeded_db, seeded_client, headers, scope, action):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    field = OrderFormField(order_type_code=scope, field_key="reason", label="取消原因", field_type="TEXT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    response = seeded_client.post(f"/api/installments/{contract.id}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"cancelled_on": TODAY.isoformat(), "refund_amount": "0"})
    assert response.status_code == 200, response.text
    assert response.json()["installment"]["status"] == "CANCELLED"


@pytest.mark.parametrize(("scope", "action"), [("INSTCANCEL", "cancel"), ("INVCANCEL", "order-cancel")])
def test_cancellation_missing_refund_details_can_be_completed_later(seeded_db, seeded_client, headers, scope, action):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    seeded_db.add_all([OrderFormField(order_type_code=scope, field_key=key, label=label, field_type=kind, required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest") for key, label, kind in [("refund_amount", "退款金额", "NUMBER"), ("refund_pool_id", "退款账户", "SELECT")]])
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    request_headers = {**headers, "Idempotency-Key": uuid4().hex}
    payload = {"cancelled_on": TODAY.isoformat(), "reason": "客户取消"}
    pending = seeded_client.post(f"{url}/{action}", headers=request_headers, json=payload)
    assert pending.status_code == 200, pending.text
    pending_id = pending.json()["pending_cancellation_id"]
    assert pending_id and pending.json()["installment"]["status"] != "CANCELLED"
    assert seeded_client.post(f"{url}/{action}", headers=request_headers, json=payload).json()["pending_cancellation_id"] == pending_id
    competing = seeded_client.post(f"{url}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "refund_amount": "0"})
    assert competing.status_code == 409
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.category == "REFUND", Cashflow.source_id == contract.inst_no)) is None
    listed = seeded_client.get("/api/installments", headers=headers).json()["items"]
    assert any(item["id"] == pending_id for row in listed if row["id"] == contract.id for item in row["pending_cancellations"])
    detail = seeded_client.get(f"/api/orders/{contract.order_id}", headers=headers).json()
    assert detail["installment_cancel_target"] is None
    assert "待补退款资料" in detail["installment_cancel_block_reason"]
    link_url = f"{url}/cancellations/pending/{pending_id}/complete"
    assert seeded_client.post(link_url, headers=headers, json={"refund_amount": "0", "refund_pool_id": 999999}).status_code == 404
    completed = seeded_client.post(link_url, headers=headers, json={"refund_amount": "30", "refund_pool_id": 2})
    assert completed.status_code == 200, completed.text
    assert completed.json()["installment"]["status"] == "CANCELLED"
    assert seeded_client.post(link_url, headers=headers, json={"refund_amount": "30", "refund_pool_id": 2}).status_code == 200
    assert seeded_client.post(link_url, headers=headers, json={"refund_amount": "30", "refund_pool_id": 2, "form_extra": {"receipt": "changed"}}).status_code == 409
    flows = seeded_db.execute(select(Cashflow.amount).where(Cashflow.category == "REFUND", Cashflow.source_id == contract.inst_no)).all()
    assert flows == [(Decimal("30"),)]


def test_pending_cancellation_missing_account_can_be_discarded(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    seeded_db.add(OrderFormField(order_type_code="INSTCANCEL", field_key="refund_pool_id", label="退款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    pending = seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"cancelled_on": TODAY.isoformat(), "reason": "取消", "refund_amount": "30"})
    assert pending.status_code == 200, pending.text
    pending_id = pending.json()["pending_cancellation_id"]
    assert seeded_client.delete(f"{url}/cancellations/pending/{pending_id}", headers=headers).status_code == 204
    completed = seeded_client.post(f"{url}/cancellations/pending/{pending_id}/complete", headers=headers, json={"refund_amount": "30", "refund_pool_id": 2})
    assert completed.status_code == 409
    direct = seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"cancelled_on": TODAY.isoformat(), "reason": "取消", "refund_amount": "0"})
    assert direct.status_code == 200, direct.text


def test_configured_required_refund_account_is_enforced_even_for_zero(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.add(OrderFormField(order_type_code="INSTCANCEL", field_key="refund_pool_id", label="退款账户", field_type="SELECT", required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    response = seeded_client.post(f"/api/installments/{contract.id}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"cancelled_on": TODAY.isoformat(), "reason": "取消", "refund_amount": "0"})
    assert response.status_code == 422


def test_pending_cancellation_requires_fields_triggered_by_refund_account(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    seeded_db.add_all([
        OrderFormField(order_type_code="INSTCANCEL", field_key="refund_pool_id", label="退款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, created_by="pytest", updated_by="pytest"),
        OrderFormField(order_type_code="INSTCANCEL", field_key="receipt", label="退款凭据", field_type="TEXT", required=False, required_when={"field": "refund_pool_id", "op": "filled"}, is_active=True, is_custom=True, created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    pending = seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"cancelled_on": TODAY.isoformat(), "reason": "取消", "refund_amount": "30"})
    assert pending.status_code == 200, pending.text
    complete_url = f"{url}/cancellations/pending/{pending.json()['pending_cancellation_id']}/complete"
    assert seeded_client.post(complete_url, headers=headers, json={"refund_amount": "30", "refund_pool_id": 2}).status_code == 422
    completed = seeded_client.post(complete_url, headers=headers, json={"refund_amount": "30", "refund_pool_id": 2, "form_extra": {"receipt": "凭据A"}})
    assert completed.status_code == 200, completed.text


def test_pending_link_can_complete_fields_required_by_selected_pool(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.add_all([
        OrderFormField(order_type_code="INSTPAY", field_key="pool_id", label="收款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"),
        OrderFormField(order_type_code="INSTPAY", field_key="receipt", label="收款凭据", field_type="TEXT", required=False, required_when={"field": "pool_id", "op": "filled"}, is_active=True, is_custom=True, created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/payments"
    pending = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={"amount": "20", "paid_on": TODAY.isoformat()})
    assert pending.status_code == 200, pending.text
    pending_id = pending.json()["pending_payment_id"]
    missing = seeded_client.post(f"{url}/pending/{pending_id}/link", headers=headers, json={"pool_id": 2})
    assert missing.status_code == 422
    linked = seeded_client.post(f"{url}/pending/{pending_id}/link", headers=headers, json={"pool_id": 2, "form_extra": {"receipt": "凭据A"}})
    assert linked.status_code == 200, linked.text


def test_installments_page_limits_results_and_preserves_total(seeded_client, seeded_db, headers):
    contracts = [_contract(seeded_db, _order(seeded_db).id) for _ in range(11)]
    contracts[0].status = "CANCELLED"
    seeded_db.flush()

    first = seeded_client.get("/api/installments", params={"limit": 2, "offset": 0, "sort_desc": "true"}, headers=headers)
    assert first.status_code == 200, first.text
    assert first.json()["total"] == 11
    assert [item["id"] for item in first.json()["items"]] == [contracts[10].id, contracts[9].id]
    assert first.json()["items"][0]["schedules"]
    second = seeded_client.get("/api/installments", params={"limit": 2, "offset": 10, "sort_desc": "true"}, headers=headers)
    assert [item["id"] for item in second.json()["items"]] == [contracts[0].id]
    ascending = seeded_client.get("/api/installments", params={"limit": 2, "sort_desc": "false", "status": "PENDING"}, headers=headers)
    assert ascending.json()["total"] == 10
    assert [item["id"] for item in ascending.json()["items"]] == [contracts[1].id, contracts[2].id]
    exported = seeded_client.get("/api/installments/export.csv", headers=headers)
    assert exported.status_code == 200, exported.text
    assert all(contract.inst_no in exported.text for contract in contracts)


def test_installment_export_translates_custom_option_without_changing_text(seeded_client, seeded_db, headers):
    import csv
    import io
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(
        order_type_code="INVCANCEL", field_key="reason_choice", label="原因选项",
        field_type="SELECT", options=[{"value": "SELF", "label": "自定义选项"}],
        is_custom=True, is_active=True, created_by="pytest", updated_by="pytest",
    ))
    contract = _contract(seeded_db, _order(seeded_db).id)
    contract.form_extra = {"reason_choice": "SELF", "free_note": "SELF"}
    seeded_db.commit()
    created = seeded_client.post("/api/list-columns/INSTALLMENT/custom", headers=headers,
                                 json={"source_scope": "INVCANCEL", "field_key": "reason_choice", "label": "原因选项"})
    assert created.status_code == 200, created.text

    response = seeded_client.get("/api/installments/export.csv", headers=headers)
    assert response.status_code == 200, response.text
    rows = csv.DictReader(io.StringIO(response.text.lstrip("\ufeff")))
    row = next(item for item in rows if item["合约号"] == contract.inst_no)
    assert row["操作扩展字段"] == "reason_choice：自定义选项；free_note：SELF"


def test_installment_export_reuses_detail_queries_and_preserves_schedule_content(seeded_client, seeded_db, headers):
    import csv
    import io
    from sqlalchemy import event

    account = _account(seeded_db, "export-installment-account")
    account.business_mode = "DISTRIBUTION"
    account.inventory_type = "PICKUP"
    order = _order(seeded_db, account_id=account.id)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="200")
    statements = []
    connection = seeded_db.connection()
    def observe(_conn, _cursor, statement, _parameters, _context, _many):
        statements.append(" ".join(statement.lower().split()))
    event.listen(connection, "before_cursor_execute", observe)
    try:
        response = seeded_client.get("/api/installments/export.csv", headers=headers)
    finally:
        event.remove(connection, "before_cursor_execute", observe)
    assert response.status_code == 200, response.text
    rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
    row = next(item for item in rows if contract.inst_no in item.values())
    assert row["订单"] == order.order_no
    assert row["业务模式"] == "分销"
    assert row["业务类型"] == "提号"
    assert "export-installment-account" in row["产品"]
    assert Decimal(row["总应收"]) == Decimal("200.00")
    assert "期次：1" in row["期次明细"]
    assert "应收金额：200.00" in row["期次明细"]
    assert "available_actions" not in row["期次明细"]
    assert sum("from installment_schedules" in sql for sql in statements) == 1
    assert sum("from installment_dispositions" in sql for sql in statements) == 1


def test_installment_order_context_reads_only_display_fields(seeded_db):
    from sqlalchemy import event
    from app.customers.counterparty.counterparties import create_counterparty
    from app.customers.profiles.customer_ops.writes import create_customer

    account = _account(seeded_db, "installment-context-account")
    account.business_mode = "DISTRIBUTION"
    account.inventory_type = "PICKUP"
    account.bound_phone = "13800000000"
    customer = create_customer(seeded_db, display_name="分期客户", phone="13900000000", actor="pytest")
    counterparty = create_counterparty(seeded_db, display_name="分期同行", type="PEER", phone="13700000000", actor="pytest")
    order = create_order(seeded_db, order_type="TH", trade_date=TODAY, actor="pytest", account_id=account.id,
                         customer_roles=[(customer.id, "BUYER")], counterparty_roles=[(counterparty.id, "PEER")])
    order.form_extra = {"sell_bound_phone": "13900000001", "sell_bound_phone_owner": "卖号绑定人"}
    peer_order = create_order(seeded_db, order_type="TH", trade_date=TODAY, actor="pytest",
                              counterparty_roles=[(counterparty.id, "PEER")])
    peer_order.account_snapshot = {"game_account": "历史快照账号", "game_type": "游戏类型", "bound_phone": "13600000000", "bound_phone_owner": "客户"}
    cleared_order = create_order(seeded_db, order_type="TH", trade_date=TODAY, actor="pytest")
    cleared_order.account_snapshot = {"bound_phone": "13500000000", "bound_phone_owner": "原绑定人"}
    cleared_order.form_extra = {"sell_bound_phone": "", "sell_bound_phone_owner": None}
    seeded_db.flush()
    statements = []

    def record_sql(_conn, _cursor, statement, _params, _context, _many):
        statements.append(" ".join(statement.lower().split()))

    connection = seeded_db.connection()
    event.listen(connection, "after_cursor_execute", record_sql)
    try:
        contexts = inst_queries.installment_order_context(seeded_db, [order, peer_order, cleared_order])
    finally:
        event.remove(connection, "after_cursor_execute", record_sql)
    context = contexts[order.id]
    assert contexts[peer_order.id]["party_name"] is None
    assert contexts[peer_order.id]["account_game_account"] == "历史快照账号"
    assert contexts[peer_order.id]["bound_phone"] == "13600000000"
    assert contexts[peer_order.id]["bound_phone_owner"] == "客户"
    assert context["account_game_account"] == "installment-context-account"
    assert context["bound_phone"] == "13900000001"
    assert context["bound_phone_owner"] == "卖号绑定人"
    assert contexts[cleared_order.id]["bound_phone"] == ""
    assert contexts[cleared_order.id]["bound_phone_owner"] is None
    assert context["party_name"] == "分期客户"
    assert len(statements) == 2
    assert all("stocks.game_password" not in sql and "stocks.account_images" not in sql for sql in statements)
    assert all("customers.phone" not in sql and "counterparties.phone" not in sql for sql in statements)






@pytest.mark.parametrize(
    ("order_type", "contract_type", "business_mode", "inventory_type", "expected_status"),
    [
        ("TH", "PICKUP_SALE", "DISTRIBUTION", "PICKUP", AccountStatus.WAITING.value),
    ],
)
def test_cancel_distribution_installment_uses_business_specific_account_result(
    seeded_db, order_type, contract_type, business_mode, inventory_type, expected_status
):
    from app.business.inventory.account_create import create_account

    account = create_account(
        seeded_db,
        game_account=f"cancel-{order_type.lower()}-installment",
        business_mode=business_mode,
        inventory_type=inventory_type,
        actor="pytest",
    )
    order = _order(seeded_db, order_type=order_type, account_id=account.id)
    contract = _contract(
        seeded_db,
        order.id,
        contract_type=contract_type,
        principal="100",
        down_payment="0",
        periods=1,
        per_period="100",
    )

    inst_cancel(
        seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="取消分期",
        refund_amount=Decimal("0"), refund_pool_id=None,
    )

    seeded_db.refresh(account)
    assert account.status == expected_status
    seeded_db.refresh(order)
    assert order.status == "ACTIVE"
    post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("120"), occurred_on=TODAY, actor="pytest")
    assert account.status == "SOLD"

def test_installment_payment_is_cashflow_only(seeded_db):
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="100", principal="100")
    inst_pay(
        seeded_db, contract.id, amount=Decimal("100"), paid_on=TODAY, period_no=1, actor="pytest"
    )
    payment_flow = seeded_db.scalar(
        select(Cashflow).where(
            Cashflow.order_id == order.id,
            Cashflow.category == "INSTALLMENT_PAYMENT",
        )
    )
    assert payment_flow is not None
    assert payment_flow.source_type == "INSTALLMENT"
    assert payment_flow.source_id == contract.inst_no
    assert payment_flow.note is None


def test_settle_early_keeps_submitted_form_extra(seeded_db):
    from app.business.installments.repayments.settlement import settle_early
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, principal="100", down_payment="0", periods=1, per_period="100")
    result = settle_early(seeded_db, contract.id, paid_on=TODAY, actor="pytest", form_extra={"settlement_reference": "结清备注"})
    seeded_db.flush()
    seeded_db.refresh(result)
    assert result.form_extra["settlement_reference"] == "结清备注"


def test_cancelled_installment_can_be_replaced_without_losing_history(seeded_client, seeded_db, headers):
    from app.core.errors import Conflict
    from app.domain.attachments import Attachment
    from sqlalchemy.exc import IntegrityError
    account = _account(seeded_db, "installment-retry-account")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    first = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200")
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消售出", refund_amount=Decimal("0"), refund_pool_id=None)
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="250", down_payment="0", periods=1, per_period="250")
    assert second.id != first.id and second.inst_no != first.inst_no
    assert first.status == "CANCELLED" and second.status == "PENDING"
    for number, contract in enumerate((first, second), 1):
        seeded_db.add(Attachment(entity_type="installment", entity_id=contract.inst_no, file_name=f"{number}.png", storage_key=f"repeat/{number}.png", content_type="image/png", size_bytes=1, sha256="a" * 64, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    assert len(inst_queries.list_installments(seeded_db, order_id=order.id)) == 2
    with pytest.raises(Conflict):
        _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="250", down_payment="0", periods=1, per_period="250")
    with pytest.raises(IntegrityError):
        with seeded_db.begin_nested():
            seeded_db.add(Installment(inst_no="DB-DUPLICATE-ACTIVE", order_id=order.id, contract_type="STOCK_SALE", principal=250, down_payment=0, periods=1, per_period=250, first_due_on=TODAY, status="PENDING", created_by="pytest", updated_by="pytest"))
            seeded_db.flush()
    detail = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
    assert detail.status_code == 200, detail.text
    assert detail.json()["installment"]["id"] == second.id
    assert {item["file_name"] for item in detail.json()["attachments"]} >= {"1.png", "2.png"}


@pytest.mark.parametrize("order_type", ["HS", "TH"])
def test_cancel_installment_then_resell_in_installments(seeded_client, seeded_db, headers, order_type):
    from sqlalchemy import event
    from app.business.orders.router_outputs.list_payload import order_list_payload
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order
    from app.business.inventory.account_create import create_account
    account = create_account(seeded_db, game_account=f"repeat-installment-{order_type}", business_mode="SELF" if order_type == "HS" else "DISTRIBUTION", inventory_type="RECOVERY" if order_type == "HS" else "PICKUP", actor="pytest")
    order = _order(seeded_db, order_type=order_type, account_id=account.id)
    _buy(seeded_db, order.id, "100")
    post_event(seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("200"), occurred_on=TODAY, actor="pytest")
    first = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="50", periods=1, per_period="150")
    inst_pay(seeded_db, first.id, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消售出", refund_amount=Decimal("50"), refund_pool_id=1)
    post_event(seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("250"), occurred_on=TODAY, actor="pytest")
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="250", down_payment="50", periods=1, per_period="200")
    inst_pay(seeded_db, second.id, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert any(flow.source_id == first.inst_no for flow in flows)
    assert any(flow.source_id == second.inst_no for flow in flows)
    seeded_db.flush()
    # 买入 100、第一次收退各 50、再次收款 50；不重复扣回库成本。
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == Decimal("-50")
    contract_rows = []

    def record_rows(_conn, cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if "from installments where installments.order_id in" in sql:
            contract_rows.append(cursor.rowcount)

    connection = seeded_db.connection()
    event.listen(connection, "after_cursor_execute", record_rows)
    try:
        ledger = order_list_payload(seeded_db, [order])[0]
    finally:
        event.remove(connection, "after_cursor_execute", record_rows)
    assert contract_rows == [1]
    assert ledger["installment_principal"] == Decimal("250")
    assert ledger["installment_paid"] == Decimal("50")
    assert ledger["installment_periods"] == 1
    assert ledger["installment_status"] == second.status
    assert ledger["profit_base"] == Decimal("-50")
    other_order = _order(seeded_db)
    other_contract = _contract(seeded_db, other_order.id, principal="700", down_payment="100", periods=2, per_period="300")
    both = {item["id"]: item for item in order_list_payload(seeded_db, [order, other_order])}
    assert both[order.id]["installment_principal"] == Decimal("250")
    assert both[other_order.id]["installment_principal"] == Decimal("700")
    assert both[other_order.id]["installment_status"] == other_contract.status
    response = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["installment"]["id"] == second.id


def test_cancelling_new_installment_only_refunds_its_own_payments(seeded_db):
    account = _account(seeded_db, "separate-installment-refunds")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    first = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200")
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消旧合约", refund_amount=Decimal("0"), refund_pool_id=None)
    old_flow = Cashflow(flow_no="CF-OLD-INSTALLMENT-PAY", pool_id=1, occurred_on=TODAY, direction="IN", category="INSTALLMENT_PAYMENT", amount=Decimal("30"), source_type="INSTALLMENT", source_id=first.inst_no, order_id=order.id, created_by="pytest", updated_by="pytest")
    seeded_db.add(old_flow)
    seeded_db.flush()
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="250", down_payment="50", periods=1, per_period="200")
    inst_pay(seeded_db, second.id, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    result = inst_cancel(seeded_db, second.id, cancelled_on=TODAY, actor="pytest", reason="取消新合约", refund_amount=Decimal("50"), refund_pool_id=1)
    assert result["refund_amount"] == Decimal("50")
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == old_flow.flow_no)) is None


def test_cancelled_installment_does_not_inflate_receivable_totals(seeded_client, seeded_db, headers):
    from app.business.orders.creation.create_roles.roles import add_customer_role
    from app.customers.profiles.customer_detail import get_customer_detail
    from app.customers.profiles.customer_ops.writes import create_customer
    account = _account(seeded_db, "cancelled-installment-totals")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    customer = create_customer(seeded_db, display_name="分期统计客户", actor="pytest")
    add_customer_role(seeded_db, order.id, customer.id, "BUYER", actor="pytest")
    _buy(seeded_db, order.id, "100")
    first = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="100", down_payment="50", periods=1, per_period="50")
    inst_pay(seeded_db, first.id, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    old_schedule = seeded_db.scalar(select(InstallmentSchedule).where(InstallmentSchedule.installment_id == first.id, InstallmentSchedule.period_no == 1))
    old_schedule.status = "OVERDUE"
    seeded_db.flush()
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消旧合约", refund_amount=Decimal("50"), refund_pool_id=1)
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="50", periods=1, per_period="150")
    inst_pay(seeded_db, second.id, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    current_period = seeded_db.scalar(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == second.id, InstallmentSchedule.period_no == 1))
    current_period.due_on = date.today()
    seeded_db.flush()
    rows = seeded_client.get("/api/installments", params={"order_id": order.id}, headers=headers).json()["items"]
    old = next(row for row in rows if row["id"] == first.id)
    refund = next(op for op in old["operation_operators"] if op["operation_key"] == "CANCEL")
    assert refund["amount"] == "50.00" and refund["direction"] == "OUT"
    assert refund["flow_no"] and refund["pool_name"] and refund["note"] == "取消旧合约"
    assert Decimal(old["total_receivable"]) == 100 and Decimal(old["paid_amount"]) == 50
    assert Decimal(old["remaining_receivable"]) == 0
    totals = seeded_client.get("/api/installments/totals", params={"order_id": order.id}, headers=headers).json()
    assert Decimal(totals["total_receivable"]) == 200
    assert Decimal(totals["total_paid"]) == 50
    assert Decimal(totals["total_remaining"]) == 150
    detail = get_customer_detail(seeded_db, customer.id)
    assert detail["overview"]["installment_receivable_total"] == 200
    assert detail["overview"]["installment_paid_total"] == 50
    assert detail["overview"]["installment_remaining_total"] == 150
    assert detail["overview"]["overdue_period_count"] == 0
    assert next(item for item in detail["installments"] if item["id"] == first.id)["remaining_amount"] == 0

def test_installment_scope_follows_order_owner(seeded_db):
    scoped_user = CurrentUser.build(
        id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
    )
    own_order = _order(seeded_db, owner_id=9)
    other_order = _order(seeded_db, owner_id=8)
    own_contract = _contract(seeded_db, own_order.id)
    other_contract = _contract(seeded_db, other_order.id)

    visible = inst_queries.list_installments(seeded_db, user=scoped_user)
    assert [item.id for item in visible] == [own_contract.id]
    assert inst_queries.count_installments(seeded_db, user=scoped_user) == 1
    assert [item.id for item in inst_queries.list_installments(seeded_db, user=scoped_user, limit=10, sort_desc=True)] == [own_contract.id]
    with pytest.raises(NotFound):
        inst__shared.get_installment(seeded_db, other_contract.id, scoped_user)


def test_final_period_absorbs_rounding_difference(seeded_db):
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, principal="1000", down_payment="0", periods=3, per_period="333.34", adjust_final_period=True)
    schedules = seeded_db.scalars(select(InstallmentSchedule).where(InstallmentSchedule.installment_id == contract.id).order_by(InstallmentSchedule.period_no)).all()
    assert [item.due_amount for item in schedules] == [Decimal("0"), Decimal("333.34"), Decimal("333.34"), Decimal("333.32")]
    assert total_receivable(contract) == Decimal("1000.00")
    for number, amount in [(1, "333.34"), (2, "333.34"), (3, "333.32")]:
        inst_pay(seeded_db, contract.id, amount=amount, paid_on=TODAY, period_no=number, actor="pytest")
    assert contract.status == InstallmentStatus.SETTLED.value
    assert contract.paid_amount == Decimal("1000.00")

def test_cancel_endpoint_cancels_installment(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "cancel-endpoint-account")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, amount="800")
    contract = _contract(
        seeded_db, order.id,
        contract_type=InstallmentContractType.STOCK_SALE.value,
        principal="1000", down_payment="100", periods=1,
        per_period="900", first_due_on=TODAY,
    )
    response = seeded_client.post(
        f"/api/installments/{contract.id}/cancel",
        json={"cancelled_on": TODAY.isoformat(), "reason": "测试取消", "refund_amount": "0"},
        headers={**headers, "Idempotency-Key": "cancel-endpoint"},
    )
    assert response.status_code == 200, response.text
    # 路由接线与落库双重断言：接口即便返回 200 但 no-op 也必须判红。
    payload = response.json()
    assert payload["installment"]["status"] == InstallmentStatus.CANCELLED.value
    # HS + 已绑账号 + INSTALLMENT 走 CANCEL_SELL：订单回退 ACTIVE 可继续登记事件，
    # 而非终态 CANCELLED（与同文件 inst_cancel 用例的状态断言一致）。
    assert payload["order_status"] == "ACTIVE"
    assert "cancel_event_ids" not in payload
    assert "reversed_amount" not in payload
    seeded_db.refresh(contract)
    assert contract.status == InstallmentStatus.CANCELLED.value

def test_list_dispositions_endpoint_returns_records(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "list-dispo-account")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, amount="800")
    contract = _contract(
        seeded_db, order.id,
        contract_type=InstallmentContractType.STOCK_SALE.value,
        principal="1000", down_payment="100", periods=1,
        per_period="900", first_due_on=PAST,
    )
    seeded_client.post(
        "/api/installments/mark-overdue",
        params={"as_of": TODAY.isoformat()}, headers=headers,
    )
    seeded_client.post(
        f"/api/installments/{contract.id}/recover",
        json={"occurred_on": TODAY.isoformat(), "note": "逾期回收", "recovery_cost": "0"},
        headers={**headers, "Idempotency-Key": "list-disposition-recover"},
    )
    response = seeded_client.get(
        f"/api/installments/{contract.id}/dispositions", headers=headers
    )
    assert response.status_code == 200, response.text
    assert any(item["action"] == "RECOVER" for item in response.json())


# —— available_actions 下发契约 ——
def test_order_detail_only_targets_the_cancellable_contract(seeded_client, seeded_db, headers):
    """保留取消历史时也只允许操作当前可取消的合约，终态不回退为普通退款。"""
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("30"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    seeded_db.add(Installment(order_id=order.id, inst_no="FQ-HISTORY", contract_type=contract.contract_type,
                              periods=1, status="CANCELLED"))
    seeded_db.commit()
    url = f"/api/orders/{order.id}"
    detail = seeded_client.get(url, headers=headers).json()
    assert detail["installment_cancel_target"] == {
        "id": contract.id, "order_id": order.id, "inst_no": contract.inst_no, "paid_amount": "30.00",
    }
    assert detail["installment_cancel_block_reason"] is None
    for status in ("SETTLED", "DELIVERED", "CLOSED", "DEFAULTED"):
        contract.status = status
        seeded_db.commit()
        detail = seeded_client.get(url, headers=headers).json()
        assert detail["installment_cancel_target"] is None
        assert "不能取消" in detail["installment_cancel_block_reason"]
    contract.status = "CANCELLED"
    order.status = "ACTIVE"
    seeded_db.commit()
    detail = seeded_client.get(url, headers=headers).json()
    assert detail["installment_cancel_target"] is None
    assert detail["installment_cancel_block_reason"] is None


def test_available_actions_match_business_rules():
    """后端纯函数按合约状态和处置记录生成可执行动作。"""
    from app.business.installments import action_availability as av

    def expected_actions(status, disps):
        acts = []
        if status not in {"SETTLED", "DELIVERED", "CLOSED", "CANCELLED"}:
            acts.append("pay")
        if status == "SETTLED":
            acts.append("deliver")
        has_rec = "RECOVER" in disps
        if status in {"OVERDUE", "DEFAULTED"} and not has_rec:
            acts.append("recover")
        if status in {"PENDING", "ACTIVE", "OVERDUE"}:
            acts += ["cancel", "settle_early"]
        if status == "OVERDUE":
            acts.append("default")
        return acts

    for status in InstallmentStatus:
        for disps in ([], ["RECOVER"], ["RESELL"], ["RECOVER", "RESELL"]):
            assert av.available_installment_actions(status.value, disps) == expected_actions(status.value, disps)
    for status in ScheduleStatus:
        expected = [] if status in {ScheduleStatus.PAID, ScheduleStatus.WAIVED} else ["waive", "extend"]
        assert av.available_schedule_actions(
            status.value, None, due_amount=Decimal("100"), received_amount=Decimal("0"), waived_amount=Decimal("0")
        ) == expected


def test_list_endpoint_emits_available_actions(seeded_client, seeded_db, headers):
    """列表接口真实下发合约级 + 期次级 available_actions；前端只回显。"""
    account = _account(seeded_db, "avail-actions-account")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, amount="800")
    contract = _contract(
        seeded_db, order.id,
        contract_type=InstallmentContractType.STOCK_SALE.value,
        principal="1000", down_payment="100", periods=1,
        per_period="900", first_due_on=date.today() + timedelta(days=1),
    )
    response = seeded_client.get("/api/installments", headers=headers)
    assert response.status_code == 200, response.text
    row = next(item for item in response.json()["items"] if item["id"] == contract.id)
    # PENDING 合约：可收款/终止/提前结清，不可交付/回收/违约/出售
    assert set(row["available_actions"]) == {"pay", "cancel", "settle_early"}
    assert row["schedules"], "合约应带期次明细"
    # PENDING 期次：可减免/展期
    assert set(row["schedules"][0]["available_actions"]) == {"waive", "extend"}


def test_schedule_endpoints_return_consistent_available_actions(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "schedule-actions-consistency")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200")
    response = seeded_client.get(f"/api/installments/{contract.id}/schedules", headers=headers)
    assert response.status_code == 200
    schedule = next(item for item in response.json() if item["period_no"] == 1)
    assert set(schedule["available_actions"]) == {"waive", "extend"}
    result = seeded_client.post(f"/api/installments/{contract.id}/schedules/1/extend", headers={**headers, "Idempotency-Key": "extend-actions"}, json={"new_due_on": "2026-12-12", "reason": "客户申请"})
    assert result.status_code == 200, result.text
    assert set(result.json()["available_actions"]) == {"waive", "extend"}
    result = seeded_client.post(f"/api/installments/{contract.id}/schedules/1/waive", headers={**headers, "Idempotency-Key": "waive-actions"}, json={"amount": "10", "waived_on": "2026-10-13", "reason": "客户申请"})
    assert result.status_code == 200, result.text
    assert set(result.json()["available_actions"]) == {"waive", "extend"}
    listing = seeded_client.get("/api/installments", headers=headers).json()["items"]
    payment = next(item["next_payment"] for item in listing if item["id"] == contract.id)
    assert payment["due_on"] == "2026-12-12"
    assert Decimal(payment["remaining_amount"]) == Decimal("190")
    inst_cancel(seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="取消交易", refund_amount=Decimal("0"), refund_pool_id=None)
    response = seeded_client.get(f"/api/installments/{contract.id}/schedules", headers=headers)
    assert all(not row["available_actions"] for row in response.json())


def test_schedule_actions_exclude_zero_and_partially_received_periods(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "schedule-actions-receipts")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(
        seeded_db, order.id, contract_type="STOCK_SALE", principal="400",
        down_payment="0", periods=2, per_period="200", first_due_on=TODAY,
    )
    inst_pay(seeded_db, contract.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest")
    response = seeded_client.get(f"/api/installments/{contract.id}/schedules", headers=headers)
    assert response.status_code == 200
    schedules = {row["period_no"]: row for row in response.json()}
    assert schedules[0]["available_actions"] == []  # 零首付无剩余应收
    assert schedules[1]["available_actions"] == []  # 已部分收款不能减免或展期
    assert set(schedules[2]["available_actions"]) == {"waive", "extend"}
    listing = seeded_client.get("/api/installments", headers=headers).json()["items"]
    listed = next(item for item in listing if item["id"] == contract.id)
    assert listed["next_payment"]["period_no"] == 1
    assert listed["next_payment"]["due_on"] == TODAY.isoformat()
    assert Decimal(listed["next_payment"]["remaining_amount"]) == Decimal("150")
    assert {item["period_no"]: item["available_actions"] for item in listed["schedules"]} == {
        period: row["available_actions"] for period, row in schedules.items()
    }
    for period in (0, 1):
        result = seeded_client.post(
            f"/api/installments/{contract.id}/schedules/{period}/extend",
            headers={**headers, "Idempotency-Key": f"extend-invalid-{period}"}, json={"new_due_on": "2027-12-31", "reason": "客户申请"},
        )
        assert result.status_code == 422, result.text


def test_list_actions_match_default_and_recovery_status_guards(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "contract-action-status")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200", first_due_on=date.today() + timedelta(days=1))
    def actions(status):
        contract.status = status
        seeded_db.flush()
        rows = seeded_client.get("/api/installments", headers=headers).json()["items"]
        return next(row["available_actions"] for row in rows if row["id"] == contract.id)
    assert "default" not in actions("ACTIVE")
    assert "recover" not in actions("CLOSED")
    assert {"default", "recover"}.issubset(actions("OVERDUE"))


def test_cancelled_installment_schedules_cannot_be_waived_or_extended(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "cancelled-schedule-actions")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200")
    inst_cancel(seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="取消售出", refund_amount=Decimal("0"), refund_pool_id=None)
    row = next(row for row in seeded_client.get("/api/installments", headers=headers).json()["items"] if row["id"] == contract.id)
    assert all(not schedule["available_actions"] for schedule in row["schedules"])
    base = f"/api/installments/{contract.id}/schedules/1"
    waive = seeded_client.post(f"{base}/waive", headers={**headers, "Idempotency-Key": "waive-closed"}, json={"amount": "10", "waived_on": "2026-10-13", "reason": "减免"})
    extend = seeded_client.post(f"{base}/extend", headers={**headers, "Idempotency-Key": "extend-closed"}, json={"new_due_on": "2026-12-12", "reason": "展期"})
    assert waive.status_code in (400, 409, 422), waive.text
    assert extend.status_code in (400, 409, 422), extend.text
    seeded_db.refresh(contract)
    assert contract.waived_amount == 0


def test_recovered_installment_schedules_cannot_be_waived_or_extended(seeded_client, seeded_db, headers):
    from app.business.installments.recovery import recover_account
    account = _account(seeded_db, "recovered-schedule-actions")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200")
    contract.status = "OVERDUE"
    seeded_db.flush()
    recover_account(seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="违约回收", recovery_cost=0)
    row = next(row for row in seeded_client.get("/api/installments", headers=headers).json()["items"] if row["id"] == contract.id)
    assert all(not schedule["available_actions"] for schedule in row["schedules"])
    base = f"/api/installments/{contract.id}/schedules/1"
    waive = seeded_client.post(f"{base}/waive", headers={**headers, "Idempotency-Key": "waive-recovered"}, json={"amount": "10", "waived_on": "2026-10-13", "reason": "减免"})
    extend = seeded_client.post(f"{base}/extend", headers={**headers, "Idempotency-Key": "extend-recovered"}, json={"new_due_on": "2026-12-12", "reason": "展期"})
    assert waive.status_code in (400, 409, 422), waive.text
    assert extend.status_code in (400, 409, 422), extend.text
    seeded_db.refresh(contract)
    assert contract.waived_amount == 0 and contract.bad_debt_amount == 200



def test_installment_export_details_support_large_id_sets(seeded_db):
    schedules, dispositions = inst_queries.list_installment_export_details(seeded_db, list(range(1, 65537)))
    assert schedules == {}
    assert dispositions == {}


def test_bulk_operation_operators_support_large_id_sets(seeded_db):
    from app.shared.operation_operators import list_operation_operators_bulk

    result = list_operation_operators_bulk(seeded_db, entity_type="installment", entity_ids=list(range(1, 65537)))
    assert len(result) == 65536
    assert result["65536"] == []


def test_installment_order_context_supports_large_id_sets(seeded_db):
    from types import SimpleNamespace

    orders = [SimpleNamespace(id=i, account_id=None, order_no=f"O{i}", order_type="HS",
                              trade_date=date(2026, 1, 1), account_snapshot={}, form_extra={})
              for i in range(1, 65537)]
    result = inst_queries.installment_order_context(seeded_db, orders)
    assert len(result) == 65536
    assert result[65536]["order_no"] == "O65536"


def test_payment_retry_and_settlement_use_confirmed_pool(seeded_db, seeded_client, headers):
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    url = f"/api/installments/{contract.id}"
    pay = {"pool_id": 2, "amount": "20", "paid_on": TODAY.isoformat()}
    keyed = {**headers, "Idempotency-Key": "payment-retry"}
    first = seeded_client.post(f"{url}/payments", headers=keyed, json=pay)
    assert first.status_code == 200, first.text
    repeat = seeded_client.post(f"{url}/payments", headers=keyed, json=pay)
    assert repeat.json() == first.json()
    page = seeded_client.get("/api/installments", headers=headers).json()
    assert page["items"][0]["last_payment_pool_id"] == 2
    settled = seeded_client.post(f"{url}/settle-early", headers={**headers, "Idempotency-Key": "settle-contract"}, json={"paid_on": TODAY.isoformat()})
    assert settled.status_code == 200, settled.text
    payments = seeded_db.execute(select(Cashflow.pool_id, Cashflow.amount).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no,
    ).order_by(Cashflow.id)).all()
    assert payments == [(2, Decimal("20")), (2, Decimal("80"))]


def test_repayment_customer_comes_from_borrower_or_buyer(seeded_db):
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.business.orders.creation.create_roles.roles import add_customer_role
    seller, buyer, borrower = [create_customer(seeded_db, display_name=name, actor="pytest")
                               for name in ("原卖家", "售出买家", "分期客户")]
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
                         customer_roles=[(seller.id, "SELLER"), (buyer.id, "BUYER")])
    assert inst_queries.installment_order_context(seeded_db, [order])[order.id]["party_name"] == "售出买家"
    assert inst_queries.installment_order_context(seeded_db, [order])[order.id]["party_customers"] == [{"id": buyer.id, "name": "售出买家"}]
    add_customer_role(seeded_db, order.id, borrower.id, "INSTALLMENT_CUSTOMER", actor="pytest")
    assert inst_queries.installment_order_context(seeded_db, [order])[order.id]["party_name"] == "分期客户"
    assert inst_queries.installment_order_context(seeded_db, [order])[order.id]["party_customers"] == [{"id": borrower.id, "name": "分期客户"}]
