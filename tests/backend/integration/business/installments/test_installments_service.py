"""API-01 分期创建与取消服务规则。"""

from __future__ import annotations

from integration.shared.installment_service_data import TODAY, FUTURE, _account, _order, _buy, _contract

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import event as sql_event, select

from app.core.errors import Conflict, NotFound, Validation
from app.domain.enums import (
    EventType,
    InstallmentContractType,
    InstallmentStatus)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import InstallmentSchedule
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.installments.repayments.cancel import cancel_installment as inst_cancel
from app.business.installments.repayments.waive import waive_schedule as inst_waive
from app.business.orders.event_processing.events import post_event


def test_stock_sale_checks_posted_events_once_per_step_and_keeps_custom_plan(seeded_db):
    account = _account(seeded_db, "stock-sale-plan")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id)
    connection = seeded_db.connection()
    reads = []

    def count_posted_reads(_conn, _cursor, statement, *_args):
        sql = statement.lower()
        if sql.startswith("select") and "order_events.is_posted" in sql:
            reads.append(statement)

    sql_event.listen(connection, "before_cursor_execute", count_posted_reads)
    try:
        _, flow = post_event(
            seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT",
            amount="1000", occurred_on=TODAY, actor="pytest",
        )
        sale_reads = len(reads)
        contract = _contract(
            seeded_db, order.id, contract_type="STOCK_SALE", principal="1000",
            down_payment="100", periods=3, per_period="304", service_fee="10",
            adjust_final_period=True, first_due_on=date(2026, 10, 31),
            schedule=[{"period_no": 3, "due_on": date(2027, 1, 3), "service_fee_rate": "2.5"}],
        )
    finally:
        sql_event.remove(connection, "before_cursor_execute", count_posted_reads)

    assert flow is None
    assert order.status == "INSTALLMENT" and account.status == "SOLD"
    rows = seeded_db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == contract.id
    ).order_by(InstallmentSchedule.period_no)).all()
    assert [(row.period_no, row.due_on, row.due_amount) for row in rows] == [
        (0, date(2026, 10, 31), Decimal("100")),
        (1, date(2026, 10, 31), Decimal("304")),
        (2, date(2026, 11, 30), Decimal("304")),
        (3, date(2027, 1, 3), Decimal("302")),
    ]
    assert rows[-1].service_fee_rate == Decimal("2.5")
    assert (sale_reads, len(reads) - sale_reads) == (1, 1)


def test_installment_sale_posts_sell_attribute_without_sale_cashflow(seeded_db):
    """分期售出先登记 SELL 属性，收入在后续分期资金明细中登记。"""
    account = _account(seeded_db, "installment-sale-attribute")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id)

    event, flow = post_event(
        seeded_db,
        order.id,
        event_type=EventType.SELL.value,
        sale_mode="INSTALLMENT",
        amount=Decimal("1000.00"),
        occurred_on=TODAY,
        actor="pytest",
        portion="PROFIT",
    )

    assert flow is None
    assert event.event_type == EventType.SELL.value
    assert event.form_extra == {"sale_mode": "INSTALLMENT"}
    assert order.status == "ACTIVE"
    assert seeded_db.scalar(
        select(Cashflow.id).where(
            Cashflow.source_type == "ORDER_EVENT",
            Cashflow.source_id == event.event_no,
        )
    ) is None

    contract = _contract(
        seeded_db,
        order.id,
        contract_type=InstallmentContractType.STOCK_SALE.value,
        principal="1000.00",
        down_payment="100.00",
        periods=1,
        per_period="900.00",
    )
    assert contract.order_id == order.id
    assert order.status == "INSTALLMENT"

    inst_pay(
        seeded_db,
        contract.id,
        pool_id=1, amount=Decimal("100.00"),
        paid_on=TODAY,
        period_no=0,
        actor="pytest",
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

# ------------------------------------------------------- 建单：合约类型与计划
def test_create_rejects_contract_type_without_order_rules(seeded_db, monkeypatch):
    from app.business.installments.creation.create_details import validation

    order = _order(seeded_db, order_type="TH")
    monkeypatch.delitem(validation._CONTRACT_ALLOWED_ORDER_TYPES, InstallmentContractType.PICKUP_SALE.value)
    with pytest.raises(Validation, match="分期合约类型未配置适用订单"):
        _contract(seeded_db, order.id)


def test_create_pickup_sale_requires_th_order(seeded_db):
    order = _order(seeded_db, order_type="DG")
    with pytest.raises(Validation, match="PICKUP_SALE 只能用于 TH 订单"):
        _contract(
            seeded_db,
            order.id,
            contract_type=InstallmentContractType.PICKUP_SALE.value,
        )  # 320-326

def test_consignment_sale_is_rejected_for_consignment_orders(seeded_db):
    """代挂售出仅全款：DG 订单既不能建 STOCK_SALE，也不能建遗留的 CONSIGNMENT_SALE。"""
    order = _order(seeded_db, order_type="DG")
    with pytest.raises(Validation, match="代挂售出仅全款，不提供分期出售"):
        _contract(
            seeded_db,
            order.id,
            contract_type=InstallmentContractType.STOCK_SALE.value,
        )  # 327-333
    with pytest.raises(Validation, match="代挂售出仅全款，不提供分期出售"):
        _contract(
            seeded_db,
            order.id,
            contract_type=InstallmentContractType.CONSIGNMENT_SALE.value,
        )

def test_create_rejects_schedule_period_out_of_range(seeded_db):
    order = _order(seeded_db, order_type="TH")
    with pytest.raises(Validation, match="分期计划期次必须从 1 开始且不能重复"):
        _contract(
            seeded_db,
            order.id,
            periods=2,
            schedule=[
                {"period_no": 1, "due_on": TODAY},
                {"period_no": 3, "due_on": FUTURE},
            ],
        )  # 349-352

def test_create_rejects_negative_final_period(seeded_db):
    order = _order(seeded_db, order_type="TH")
    # 本金 0 + 每期 100×2 = 200 的还款计划，尾期调整后为负
    with pytest.raises(Validation, match="每期金额过高"):
        _contract(
            seeded_db,
            order.id,
            principal="0",
            down_payment="0",
            per_period="100",
            periods=2,
            adjust_final_period=True,
        )  # 393-395

# --------------------------------------------- 快照账号物化（回收前置）

# ------------------------------------------------------------- 取消：状态守卫
def test_cancel_rejects_closed_contract(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    contract.status = InstallmentStatus.CLOSED.value
    seeded_db.flush()
    with pytest.raises(Conflict, match="不能取消"):
        inst_cancel(
            seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="客户取消",
            refund_amount=Decimal("0"), refund_pool_id=None,
        )  # 661-672

def test_cancel_rejects_settled_contract(seeded_db, seeded_client, headers):
    """已结清合约不得再走退款/终止分期，避免反向冲销已完成交易。"""
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    contract.status = InstallmentStatus.SETTLED.value
    seeded_db.flush()
    with pytest.raises(Conflict, match="不能取消"):
        inst_cancel(
            seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="客户取消",
            refund_amount=Decimal("0"), refund_pool_id=None,
        )
    response = seeded_client.post(
        f"/api/installments/{contract.id}/cancel",
        headers={**headers, "Idempotency-Key": "settled-cancel"},
        json={"cancelled_on": TODAY.isoformat(), "reason": "已结清", "refund_amount": "0"},
    )
    assert response.status_code == 409, response.text

def test_cancel_rejects_non_active_order(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    order.status = "CANCELLED"
    seeded_db.flush()
    with pytest.raises(Conflict, match="不能取消分期"):
        inst_cancel(
            seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="客户取消",
            refund_amount=Decimal("0"), refund_pool_id=None,
        )  # 674-682

def test_cancel_refunds_direct_installment_cashflows(seeded_db):
    """取消分期登记实际退款，不创建 CANCEL 订单事件。"""
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id, principal="1000", down_payment="100", periods=1, per_period="900")
    inst_pay(seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY, period_no=0, actor="pytest")
    result = inst_cancel(
        seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="客户取消",
        refund_amount=Decimal("100"), refund_pool_id=1,
    )
    assert result["refund_amount"] == Decimal("100.00")
    assert "cancel_event_ids" not in result
    assert "reversed_amount" not in result
    assert seeded_db.scalar(
        select(Cashflow.id).where(
            Cashflow.order_id == order.id,
            Cashflow.category == "REFUND",
            Cashflow.accounting_attribute == "REFUND",
            Cashflow.source_type == "INSTALLMENT",
            Cashflow.source_id == contract.inst_no,
            Cashflow.direction == "OUT",
        )
    ) is not None


def test_cancel_paid_hs_installment_refunds_and_restores_order(seeded_client, seeded_db, headers):
    from uuid import uuid4

    account = _account(seeded_db, "cancel-paid-hs")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, amount="1200")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="1200",
                         down_payment="0", periods=3, per_period="400")
    payment = seeded_client.post(
        f"/api/installments/{contract.id}/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"pool_id": 1, "operator_user_ids": [1], "amount": "400", "paid_on": TODAY.isoformat(), "period_no": 1},
    )
    assert payment.status_code == 200, payment.text
    cancelled = seeded_client.post(
        f"/api/installments/{contract.id}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"operator_user_ids": [1], "cancelled_on": TODAY.isoformat(), "reason": "客户取消",
              "refund_amount": "400", "refund_pool_id": 1},
    )
    assert cancelled.status_code == 200, cancelled.text
    result = cancelled.json()
    assert Decimal(result["refund_amount"]) == Decimal("400")
    assert result["order_status"] == "ACTIVE"
    assert result["installment"]["status"] == "CANCELLED"
    assert "reversed_amount" not in result
    refunds = seeded_db.scalars(select(Cashflow).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no, Cashflow.category == "REFUND",
    )).all()
    assert [(row.pool_id, row.direction, row.amount) for row in refunds] == [(1, "OUT", Decimal("400"))]


def test_cancel_partial_refund_uses_selected_account(seeded_client, seeded_db, headers):
    from uuid import uuid4

    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id, principal="1000", down_payment="100", periods=1, per_period="900")
    inst_pay(seeded_db, contract.id, amount=Decimal("100"), paid_on=TODAY, period_no=0, actor="pytest", pool_id=1)
    for invalid in ({"refund_amount": "101", "refund_pool_id": 2}, {"refund_amount": "-1"}, {"refund_amount": "50"}):
        rejected = seeded_client.post(f"/api/installments/{contract.id}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "cancelled_on": TODAY.isoformat(), "reason": "退款校验", **invalid,
        })
        assert rejected.status_code == 422, rejected.text
        assert seeded_db.get(type(contract), contract.id).status != "CANCELLED"
    response = seeded_client.post(f"/api/installments/{contract.id}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "cancelled_on": TODAY.isoformat(), "reason": "部分退款", "refund_amount": "50", "refund_pool_id": 2,
    })
    assert response.status_code == 200, response.text
    assert Decimal(response.json()["refund_amount"]) == Decimal("50")
    refunds = seeded_db.scalars(select(Cashflow).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no, Cashflow.category == "REFUND")).all()
    assert [(row.pool_id, row.direction, row.amount) for row in refunds] == [(2, "OUT", Decimal("50"))]


def test_cancel_without_refund_keeps_all_receipts(seeded_client, seeded_db, headers):
    from uuid import uuid4

    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id, principal="1000", down_payment="100", periods=1, per_period="900")
    inst_pay(seeded_db, contract.id, amount=Decimal("100"), paid_on=TODAY, period_no=0, actor="pytest", pool_id=1)
    response = seeded_client.post(f"/api/installments/{contract.id}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "cancelled_on": TODAY.isoformat(), "reason": "不退款", "refund_amount": "0",
    })
    assert response.status_code == 200, response.text
    assert Decimal(response.json()["refund_amount"]) == 0
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no, Cashflow.category == "REFUND")) is None


def test_cancel_rejects_unreconciled_payment_history(seeded_client, seeded_db, headers):
    from uuid import uuid4

    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id, principal="1000", down_payment="100", periods=1, per_period="900")
    contract.paid_amount = Decimal("100")
    seeded_db.flush()
    response = seeded_client.post(f"/api/installments/{contract.id}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "cancelled_on": TODAY.isoformat(), "reason": "退款", "refund_amount": "0",
    })
    assert response.status_code == 422, response.text
    assert "收款记录与资金流水不一致" in response.text


def test_installment_payment_cannot_be_reversed_via_generic_cashflow_api(
    seeded_client, seeded_db, headers,
):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id, principal="1000", down_payment="100", periods=1, per_period="900")
    _, schedule = inst_pay(
        seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY,
        period_no=0, actor="pytest",
    )
    payment = seeded_db.scalar(select(Cashflow).where(
        Cashflow.order_id == order.id,
        Cashflow.source_type == "INSTALLMENT",
        Cashflow.category == "INSTALLMENT_PAYMENT",
    ))
    assert payment is not None

    response = seeded_client.post(
        f"/api/cashflows/{payment.id}/reverse",
        json={"reversed_on": TODAY.isoformat(), "reason": "测试直接冲销"},
        headers=headers,
    )

    assert response.status_code == 404, response.text
    assert seeded_db.scalar(select(Cashflow.id).where(
        Cashflow.source_type == "REVERSAL", Cashflow.source_id == payment.flow_no,
    )) is None
    assert contract.paid_amount == Decimal("100.00")
    assert schedule.received_amount == Decimal("100.00")

# ------------------------------------------------------------- 减免：期次守卫
def test_waive_rejects_missing_period(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    with pytest.raises(NotFound, match="期次 99 不存在"):
        inst_waive(
            seeded_db,
            contract.id,
            period_no=99,
            amount=Decimal("10"),
            waived_on=TODAY,
            actor="pytest",
            reason="减免",
        )  # 790-797
