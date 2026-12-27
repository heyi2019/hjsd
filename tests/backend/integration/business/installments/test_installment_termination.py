"""API-01 分期终止的退款、库存状态和后续再售。"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.installments.queries.contracts import list_installments
from app.business.installments.dispositions.cancel import cancel_installment as inst_cancel
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.event_processing.events import post_event
from app.domain.enums import AccountStatus
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from integration.shared.installment_service_data import TODAY, _account, _buy, _contract, _order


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
def test_cancellation_requires_complete_refund_before_posting(seeded_db, seeded_client, headers, scope, action):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    seeded_db.add_all([OrderFormField(order_type_code=scope, field_key=key, label=label, field_type=kind, required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest") for key, label, kind in [("refund_amount", "退款金额", "NUMBER"), ("refund_pool_id", "退款账户", "SELECT")]])
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    request_headers = {**headers, "Idempotency-Key": uuid4().hex}
    payload = {"cancelled_on": TODAY.isoformat(), "reason": "客户取消"}
    for fields in ({}, {"refund_amount": None}, {"refund_amount": "30"}, {"refund_amount": "51", "refund_pool_id": 2}):
        result = seeded_client.post(f"{url}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={**payload, **fields})
        assert result.status_code == 422, result.text
        seeded_db.refresh(contract)
        assert contract.status != "CANCELLED" and contract.paid_amount == 50
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.category == "REFUND", Cashflow.source_id == contract.inst_no)) is None
    assert seeded_client.delete(f"{url}/cancellations/pending/1", headers=headers).status_code == 404
    assert seeded_client.post(f"{url}/cancellations/pending/1/complete", headers=headers, json={"refund_amount": "0"}).status_code == 404
    detail = seeded_client.get(f"/api/orders/{contract.order_id}", headers=headers).json()
    assert detail["installment_cancel_target"] is not None
    if action == "order-cancel":
        revision = detail["installment_cancel_target"]["revision"]
    else:
        revision = seeded_client.get("/api/installments", headers=headers, params={"order_id": contract.order_id}).json()["items"][0]["revision"]
    refund = {**payload, "refund_amount": "30", "refund_pool_id": 2, "expected_revision": revision}
    confirmation = f"{url}/{action}/confirmation"
    empty = seeded_client.post(confirmation, headers=request_headers, json=refund)
    assert empty.status_code == 200 and empty.json() is None
    for _ in range(2):
        completed = seeded_client.post(f"{url}/{action}", headers=request_headers, json=refund)
        assert completed.status_code == 200, completed.text
        assert completed.json()["installment"]["status"] == "CANCELLED"
        assert "pending_cancellation" not in completed.text
        seeded_db.commit()
    receipt = seeded_client.post(confirmation, headers=request_headers, json=refund)
    assert receipt.status_code == 200 and receipt.json() == completed.json()
    other = "order-cancel" if action == "cancel" else "cancel"
    for path, draft in ((f"{url}/{other}/confirmation", refund), (confirmation, {**refund, "reason": "另一份草稿"})):
        missing = seeded_client.post(path, headers=request_headers, json=draft)
        assert missing.status_code == 200 and missing.json() is None
    flows = seeded_db.execute(select(Cashflow.amount).where(Cashflow.category == "REFUND", Cashflow.source_id == contract.inst_no)).all()
    assert flows == [(Decimal("30"),)]


def test_zero_refund_terminates_without_creating_cashflow(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    field = OrderFormField(order_type_code="INSTCANCEL", field_key="refund_pool_id", label="退款账户", field_type="SELECT", required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    payload = {"cancelled_on": TODAY.isoformat(), "reason": "取消", "refund_amount": "0"}
    rejected = seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert rejected.status_code == 422, rejected.text
    seeded_db.refresh(contract)
    assert contract.status != "CANCELLED"
    field.required = False
    seeded_db.commit()
    direct = seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert direct.status_code == 200, direct.text
    actions = seeded_client.get("/api/installments", headers=headers).json()["items"][0]["operation_operators"]
    assert [op["operation_key"] for op in actions].count("CANCEL") == 1
    assert not any("PENDING" in op["operation_key"] for op in actions)
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.category == "REFUND", Cashflow.source_id == contract.inst_no)) is None


def test_cancellation_requires_fields_triggered_by_refund_account(seeded_db, seeded_client, headers):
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
    data = {"cancelled_on": TODAY.isoformat(), "reason": "取消", "refund_amount": "30", "refund_pool_id": 2}
    assert seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json=data).status_code == 422
    completed = seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex},
                                   json={**data, "form_extra": {"receipt": "凭据A"}})
    assert completed.status_code == 200, completed.text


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
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("120"), occurred_on=TODAY, actor="pytest")
    assert account.status == "SOLD"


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
    assert len(list_installments(seeded_db, order_id=order.id)) == 2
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
    inst_pay(seeded_db, first.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消售出", refund_amount=Decimal("50"), refund_pool_id=1)
    post_event(seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("250"), occurred_on=TODAY, actor="pytest")
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="250", down_payment="50", periods=1, per_period="200")
    inst_pay(seeded_db, second.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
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
    inst_pay(seeded_db, second.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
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
    inst_pay(seeded_db, first.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    old_schedule = seeded_db.scalar(select(InstallmentSchedule).where(InstallmentSchedule.installment_id == first.id, InstallmentSchedule.period_no == 1))
    old_schedule.status = "OVERDUE"
    seeded_db.flush()
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消旧合约", refund_amount=Decimal("50"), refund_pool_id=1)
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="50", periods=1, per_period="150")
    inst_pay(seeded_db, second.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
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
    from app.business.shared.installments.revision import installment_revision
    assert detail["installment_cancel_target"] == {
        "revision": installment_revision(contract),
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


@pytest.mark.parametrize("action", ["cancel", "order-cancel"])
@pytest.mark.parametrize("damage", ["missing_period", "wrong_link"])
def test_cancel_checks_plan_and_payment_links_before_refund(seeded_client, seeded_db, headers, action, damage):
    """合计正确时，缺期或逐笔归属错误也不能退款。"""
    from uuid import uuid4
    from app.domain.foundation import BusinessOperationOperator

    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=2, per_period="100")
    inst_pay(seeded_db, item.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    if damage == "missing_period":
        seeded_db.delete(seeded_db.scalar(select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == item.id, InstallmentSchedule.period_no == 2)))
    else:
        op = seeded_db.scalar(select(BusinessOperationOperator).where(
            BusinessOperationOperator.entity_id == item.inst_no, BusinessOperationOperator.operation_key.like("PAY:1:%")))
        op.operation_key = op.operation_key.replace("PAY:1:", "PAY:2:")
    seeded_db.commit()
    response = seeded_client.post(f"/api/installments/{item.id}/{action}",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"cancelled_on": TODAY.isoformat(), "reason": "终止", "refund_amount": "50", "refund_pool_id": 2})
    assert response.status_code == 422, response.text
    assert ("计划不完整" if damage == "missing_period" else "收款动作与期次累计不一致") in response.text
    seeded_db.refresh(item)
    assert item.status != "CANCELLED" and item.paid_amount == 50
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_id == item.inst_no, Cashflow.category == "REFUND")) is None


def test_cancel_legacy_payment_without_link_or_zero_period_reads_config_once(seeded_db):
    """旧单零首付可缺首期零行，历史无分笔流水仍能按合计退款。"""
    from app.domain.foundation import BusinessOperationOperator
    from integration.shared.query_counts import count_selects

    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, item.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    seeded_db.delete(seeded_db.scalar(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == item.id, InstallmentSchedule.period_no == 0)))
    seeded_db.delete(seeded_db.scalar(select(BusinessOperationOperator).where(
        BusinessOperationOperator.entity_id == item.inst_no, BusinessOperationOperator.operation_key.like("PAY:1:%"))))
    seeded_db.flush()
    with count_selects(seeded_db) as queries:
        result = inst_cancel(seeded_db, item.id, cancelled_on=TODAY, actor="pytest", reason="终止",
                             refund_amount=Decimal("50"), refund_pool_id=2)
    assert result["refund_amount"] == Decimal("50")
    assert sum(n for (sql, _), n in queries.items() if "FROM order_form_fields" in sql) == 1
