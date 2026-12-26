"""API-01 收款与结清的账户、凭证、幂等及末期金额。"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.installments.repayments.pay import pay as inst_pay
from app.domain.enums import InstallmentStatus
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import InstallmentSchedule
from app.shared.orders.installment_amounts import total_receivable
from integration.shared.installment_service_data import TODAY, _contract, _order
from integration.shared.query_counts import count_selects


@pytest.mark.parametrize("scope,action", [("INSTPAY", "payments"), ("INSTSETTLE", "settle-early")])
@pytest.mark.parametrize("active", [True, False])
def test_installment_receipts_require_pool_even_if_configured_optional(seeded_db, seeded_client, headers, scope, action, active):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.add(OrderFormField(order_type_code=scope, field_key="pool_id", label="收款账户", field_type="SELECT",
                                 required=False, is_active=active, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    payload = {"paid_on": TODAY.isoformat()}
    if action == "payments":
        payload["amount"] = "20"
    for data in (payload, {**payload, "pool_id": None}):
        response = seeded_client.post(f"{url}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex}, json=data)
        assert response.status_code == 422 and "pool_id" in response.text, response.text
    assert seeded_client.post(f"{url}/payments/pending/1/link", headers=headers, json={"pool_id": 2}).status_code == 404
    assert seeded_client.delete(f"{url}/payments/pending/1", headers=headers).status_code == 404
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_id == contract.inst_no)) is None
    seeded_db.refresh(contract)
    assert contract.paid_amount == 0
    result = seeded_client.post(f"{url}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "pool_id": 2})
    assert result.status_code == 200, result.text
    assert "pending_payment" not in result.text and "settlement_pending" not in result.text
    assert seeded_db.scalar(select(Cashflow.pool_id).where(Cashflow.source_id == contract.inst_no)) == 2


def test_payment_requires_fields_triggered_by_selected_pool(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.add_all([
        OrderFormField(order_type_code="INSTPAY", field_key="pool_id", label="收款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"),
        OrderFormField(order_type_code="INSTPAY", field_key="receipt", label="收款凭据", field_type="TEXT", required=False, required_when={"field": "pool_id", "op": "filled"}, is_active=True, is_custom=True, created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/payments"
    data = {"amount": "20", "paid_on": TODAY.isoformat(), "pool_id": 2}
    missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=data)
    assert missing.status_code == 422
    paid = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={**data, "form_extra": {"receipt": "凭据A"}})
    assert paid.status_code == 200, paid.text


def test_settle_early_keeps_submitted_form_extra(seeded_db):
    from app.business.installments.repayments.settlement import settle_early
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, principal="100", down_payment="0", periods=1, per_period="100")
    result = settle_early(seeded_db, contract.id, pool_id=1, paid_on=TODAY, actor="pytest", form_extra={"settlement_reference": "结清备注"})
    seeded_db.flush()
    seeded_db.refresh(result)
    assert result.form_extra["settlement_reference"] == "结清备注"


def test_final_period_absorbs_rounding_difference(seeded_db):
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, principal="1000", down_payment="0", periods=3, per_period="333.34", adjust_final_period=True)
    schedules = seeded_db.scalars(select(InstallmentSchedule).where(InstallmentSchedule.installment_id == contract.id).order_by(InstallmentSchedule.period_no)).all()
    assert [item.due_amount for item in schedules] == [Decimal("0"), Decimal("333.34"), Decimal("333.34"), Decimal("333.32")]
    assert total_receivable(contract) == Decimal("1000.00")
    for number, amount in [(1, "333.34"), (2, "333.34"), (3, "333.32")]:
        inst_pay(seeded_db, contract.id, pool_id=1, amount=amount, paid_on=TODAY, period_no=number, actor="pytest")
    assert contract.status == InstallmentStatus.SETTLED.value
    assert contract.paid_amount == Decimal("1000.00")


def test_payment_retry_and_settlement_use_confirmed_pool(seeded_db, seeded_client, headers):
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    url = f"/api/installments/{contract.id}"
    pay = {"pool_id": 2, "amount": "20", "paid_on": TODAY.isoformat()}
    keyed = {**headers, "Idempotency-Key": "payment-retry"}
    first = seeded_client.post(f"{url}/payments", headers=keyed, json=pay)
    assert first.status_code == 200, first.text
    repeat = seeded_client.post(f"{url}/payments", headers=keyed, json=pay)
    assert repeat.status_code == 200, repeat.text
    assert repeat.json() == first.json()
    receipt, = seeded_db.scalars(select(Cashflow).where(
        Cashflow.order_id == contract.order_id, Cashflow.category == "INSTALLMENT_PAYMENT",
    )).all()
    assert receipt.source_type == "INSTALLMENT"
    assert receipt.source_id == contract.inst_no
    assert receipt.note is None
    page = seeded_client.get("/api/installments", headers=headers).json()
    assert page["items"][0]["last_payment_pool_id"] == 2
    settled = seeded_client.post(f"{url}/settle-early", headers={**headers, "Idempotency-Key": "settle-contract"}, json={"pool_id": 2, "paid_on": TODAY.isoformat()})
    assert settled.status_code == 200, settled.text
    payments = seeded_db.execute(select(Cashflow.pool_id, Cashflow.amount).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no,
    ).order_by(Cashflow.id)).all()
    assert payments == [(2, Decimal("20")), (2, Decimal("80"))]


@pytest.mark.parametrize("action", ["payments", "settle-early", "cancel"])
def test_versioned_receipt_locks_contract_once_and_preserves_period_amounts(seeded_client, seeded_db, headers, action):
    """收款、终止及提前结清只锁定一次合约，实际流水笔数和每期金额正确。"""
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=3, per_period="50")
    before = seeded_client.get("/api/installments", params={"order_id": contract.order_id}, headers=headers).json()["items"][0]
    payload = {
        "payments": {"paid_on": TODAY.isoformat(), "pool_id": 1, "amount": "20"},
        "settle-early": {"paid_on": TODAY.isoformat(), "pool_id": 1},
        "cancel": {"cancelled_on": TODAY.isoformat(), "refund_amount": "0", "reason": "终止合约"},
    }[action]
    with count_selects(seeded_db) as queries:
        response = seeded_client.post(
            f"/api/installments/{contract.id}/{action}", headers={**headers, "Idempotency-Key": "one-lock"},
            json={**payload, "expected_revision": before["revision"]},
        )
    assert response.status_code == 200, response.text
    amounts = seeded_db.scalars(select(Cashflow.amount).where(
        Cashflow.order_id == contract.order_id, Cashflow.category == "INSTALLMENT_PAYMENT",
    ).order_by(Cashflow.id)).all()
    assert amounts == {"payments": [Decimal("20")], "settle-early": [Decimal("50")] * 3, "cancel": []}[action]
    assert sum(n for (sql, _), n in queries.items()
               if "from installments " in " ".join(sql.lower().split()) and "FOR UPDATE" in sql) == 1


@pytest.mark.parametrize("action", ["payments", "settle-early", "cancel"])
def test_stale_installment_confirmation_cannot_change_the_next_period(seeded_client, seeded_db, headers, action):
    from uuid import uuid4

    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=2, per_period="100")
    base = f"/api/installments/{contract.id}"
    before = seeded_client.get("/api/installments", params={"order_id": contract.order_id}, headers=headers).json()["items"][0]
    payment = {"paid_on": TODAY.isoformat(), "pool_id": 1, "amount": "100"}
    key = {**headers, "Idempotency-Key": uuid4().hex}
    payment["expected_revision"] = before["revision"]
    first = seeded_client.post(f"{base}/payments", headers=key, json=payment)
    assert first.status_code == 200, first.text
    seeded_db.commit()
    receipt = seeded_client.post(f"{base}/payments/confirmation", headers=key, json=payment)
    assert receipt.status_code == 200 and receipt.json() == first.json()
    assert seeded_client.post(f"{base}/payments/confirmation", headers=key, json={**payment, "amount": "90"}).json() is None
    payload = {"payments": payment, "settle-early": {"paid_on": TODAY.isoformat(), "pool_id": 1},
               "cancel": {"cancelled_on": TODAY.isoformat(), "refund_amount": "0", "reason": "重复确认"}}[action]
    stale = seeded_client.post(f"{base}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex},
                               json={**payload, "expected_revision": before["revision"]})
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"
    assert contract.paid_amount == Decimal("100")
    assert seeded_client.post(f"{base}/payments", headers=key, json=payment).json() == first.json()


@pytest.mark.parametrize("action", ["payments", "settle-early", "cancel", "order-cancel"])
def test_installment_payment_proof_follows_actual_flow(seeded_db, seeded_client, headers, action):
    import base64
    from io import BytesIO
    from PIL import Image

    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=2, per_period="50")
    payload = {"paid_on": TODAY.isoformat(), "pool_id": 2}
    if action == "payments":
        payload["amount"] = "10"
    elif action in ("cancel", "order-cancel"):
        inst_pay(seeded_db, contract.id, amount=Decimal("30"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
        payload = {"cancelled_on": TODAY.isoformat(), "refund_amount": "10", "refund_pool_id": 2, "reason": "退款"}
    from app.domain.trade_models.form_config import OrderFormField
    scope = {"payments": "INSTPAY", "settle-early": "INSTSETTLE", "cancel": "INSTCANCEL", "order-cancel": "INVCANCEL"}[action]
    field = OrderFormField(order_type_code=scope, field_key="proof_images", label="支付凭证",
                           field_type="TEXT", required=True, is_custom=False)
    seeded_db.add(field)
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/{action}"
    keyed = {**headers, "Idempotency-Key": "installment-proof"}
    image = BytesIO()
    Image.new("RGB", (3, 3)).save(image, "PNG")
    encoded = "data:image/png;base64," + base64.b64encode(image.getvalue()).decode()
    missing = seeded_client.post(url, headers=keyed, json={**payload, "form_extra": {"proof_images": "fake"}})
    assert missing.status_code == 422 and "支付凭证" in missing.text
    seeded_db.rollback()
    field.is_active = False
    seeded_db.commit()
    disabled = seeded_client.post(url, headers=keyed, json={**payload, "proof_images": [encoded]})
    assert disabled.status_code == 422 and "未启用" in disabled.text
    seeded_db.rollback()
    field.is_active = True
    seeded_db.commit()
    invalid = seeded_client.post(url, headers=keyed, json={**payload, "proof_images": [encoded, "ZmFrZQ=="]})
    assert invalid.status_code == 422, invalid.text
    # seeded_client 复用测试会话，在此执行生产 get_db 的失败请求回滚。
    seeded_db.rollback()
    for _ in range(2):
        response = seeded_client.post(url, headers=keyed, json={**payload, "proof_images": [encoded]})
        assert response.status_code == 200, response.text
    category = "REFUND" if action in ("cancel", "order-cancel") else "INSTALLMENT_PAYMENT"
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category == category).order_by(Cashflow.id)).all()
    assert len(flows) == (2 if action == "settle-early" else 1)
    for index, flow in enumerate(flows):
        files = seeded_client.get("/api/attachments", headers=headers, params={"entity_type": "cashflow", "entity_id": flow.flow_no}).json()["items"]
        assert len(files) == (1 if index == 0 else 0)
        if files:
            assert seeded_client.get(f"/api/attachments/{files[0]['id']}/download", headers=headers).content == image.getvalue()


@pytest.mark.parametrize("recovery", [True, False])
def test_settlement_keeps_required_custom_fields_and_operation_note(seeded_db, seeded_client, headers, recovery):
    from uuid import uuid4
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    from app.business.installments.repayments.settlement import mark_default

    day = date.today()
    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100",
                     first_due_on=day - timedelta(days=3))
    if recovery:
        mark_default(seeded_db, item.id, reason="失联", actor="pytest")
        inst_pay(seeded_db, item.id, amount="100", paid_on=day, pool_id=1, actor="pytest")
    create_order_form_field(seeded_db, order_type_code="INSTSETTLE", field_key="voucher", label="结清凭据",
                            actor="pytest", required=True)
    seeded_db.commit()
    data = {"paid_on": day.isoformat(), "note": "确认备注", "confirm_recovery": recovery}
    if not recovery:
        data["pool_id"] = 1
    url = f"/api/installments/{item.id}/settle-early"
    missing = seeded_client.post(url, json=data, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422 and "结清凭据" in missing.text
    result = seeded_client.post(url, json={**data, "form_extra": {"voucher": "结清明细"}},
                                headers={**headers, "Idempotency-Key": uuid4().hex})
    assert result.status_code == 200, result.text
    row, = seeded_client.get("/api/installments", params={"order_id": item.order_id}, headers=headers).json()["items"]
    assert row["status"] == "SETTLED" and row["form_extra"]["voucher"] == "结清明细"
    key = "CONFIRM_RECOVERY" if recovery else "SETTLE"
    op, = [op for op in row["operation_operators"] if op["operation_key"] == key]
    assert op["note"] == "确认备注" and op["form_extra"] == {"voucher": "结清明细"}
    assert len([op for op in row["operation_operators"] if op["flow_no"]]) == 1


def test_settlement_operator_queries(seeded_db, seeded_client, headers):
    """三期结清仅核验一次员工，修改结清操作人复用已读取的动作及审计。"""
    from uuid import uuid4

    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=3, per_period="50")
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    with count_selects(seeded_db) as settlement:
        result = seeded_client.post(f"{url}/settle-early", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={"paid_on": TODAY.isoformat(), "pool_id": 1, "operator_user_ids": [1, 2]})
    assert result.status_code == 200, result.text
    seeded_db.commit()
    with count_selects(seeded_db) as edit:
        result = seeded_client.put(f"{url}/operation-operators/SETTLE", headers=headers,
                                   json={"operator_user_ids": [2], "expected_operator_user_ids": [1, 2]})
    assert result.status_code == 200, result.text

    def count(queries, pattern):
        return sum(n for (sql, _), n in queries.items() if pattern in " ".join(sql.lower().split()))

    assert count(settlement, "pg_advisory_xact_lock_shared") == 1
    assert count(settlement, "from pools where pools.id =") == 1
    assert (count(settlement, "from users where users.id in"),
            count(edit, "business_operation_operators.operation_key ="),
            count(edit, "audit_logs.entity_id in") + count(edit, "audit_logs.entity_id =")) == (1, 1, 1)


def test_payment_operator_validation_is_per_receipt(seeded_db):
    """同一事务第二次收款仍拒绝重复选择、空操作人及刚停用的员工。"""
    from app.core.errors import Validation
    from app.domain.users import User

    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")

    def receive(ids):
        inst_pay(seeded_db, contract.id, amount="10", paid_on=TODAY, actor="pytest", pool_id=1, operator_user_ids=ids)

    receive([2])
    seeded_db.get(User, 2).is_active = False
    seeded_db.flush()
    for ids in ([2], [1, 1], []):
        with pytest.raises(Validation), seeded_db.begin_nested():
            receive(ids)
    assert contract.paid_amount == Decimal("10")


@pytest.mark.parametrize("action", ["extend", "waive"])
def test_overdue_adjustment_queries(seeded_db, action):
    """延期和减免复用锁定期次，一次读取原因和扩展字段配置。"""
    from app.business.installments.repayments.extend import extend_schedule
    from app.business.installments.repayments.waive import waive_schedule

    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=2, per_period="50",
                         first_due_on=date.today() - timedelta(days=1))
    contract.status = "OVERDUE"
    seeded_db.flush()
    common = dict(actor="pytest", period_no=1, reason="调整首期")
    with count_selects(seeded_db) as queries:
        if action == "extend":
            extend_schedule(seeded_db, contract.id, new_due_on=date.today(), **common)
        else:
            waive_schedule(seeded_db, contract.id, amount="50", waived_on=date.today(), **common)
    assert contract.status == "PENDING"
    assert sum(n for (sql, _), n in queries.items() if "from order_form_fields" in sql.lower()) == 1
    assert not any("select installment_schedules.id from" in " ".join(sql.lower().split()) for sql, _ in queries)
