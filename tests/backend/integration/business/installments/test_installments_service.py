"""API-01 分期创建与取消服务规则。"""

from __future__ import annotations

from integration.shared.installment_service_data import TODAY, FUTURE, _account, _order, _buy, _contract

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.core.errors import Conflict, Validation
from app.domain.enums import (
    EventType,
    InstallmentContractType,
    InstallmentStatus)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import InstallmentSchedule
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.installments.repayments.cancel import cancel_installment as inst_cancel
from app.business.orders.event_processing.events import post_event


def test_stock_sale_custom_plan_adjusts_month_end_and_final_amount(seeded_db):
    account = _account(seeded_db, "stock-sale-plan")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id)
    _, flow = post_event(
        seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT",
        amount="1000", occurred_on=TODAY, actor="pytest",
    )
    contract = _contract(
        seeded_db, order.id, contract_type="STOCK_SALE", principal="1000",
        down_payment="100", periods=3, per_period="304", service_fee="10",
        adjust_final_period=True, first_due_on=date(2026, 10, 31),
        schedule=[{"period_no": 3, "due_on": date(2027, 1, 3), "service_fee_rate": "2.5"}],
    )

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


@pytest.mark.parametrize(
    "contract_type, message",
    [
        (InstallmentContractType.CONSIGNMENT_SALE.value, "代挂售出仅全款，不提供分期出售"),
        (InstallmentContractType.PICKUP_SALE.value, "PICKUP_SALE 只能用于 TH 订单"),
    ],
)
def test_dg_rejects_legacy_and_pickup_installments(seeded_db, contract_type, message):
    order = _order(seeded_db, order_type="DG")
    with pytest.raises(Validation, match=message):
        _contract(seeded_db, order.id, contract_type=contract_type)

@pytest.mark.parametrize(
    "fields, message",
    [
        pytest.param(
            {'principal': '0',
             'down_payment': '0',
             'per_period': '100',
             'adjust_final_period': True},
            '每期金额过高',
            id="create-rejects-negative-final-period",
        ),
        pytest.param(
            {'schedule': [{'period_no': 1, 'due_on': TODAY}, {'period_no': 3, 'due_on': FUTURE}]},
            '分期计划期次必须从 1 开始且不能重复',
            id="create-rejects-schedule-period-out-of-range",
        ),
    ],
)
def test_installment_schedule_rejects_invalid_final_period(seeded_db, fields, message):
    order = _order(seeded_db, order_type="TH")
    # 本金 0 + 每期 100×2 = 200 的还款计划，尾期调整后为负
    with pytest.raises(Validation, match=message):
        _contract(
            seeded_db,
            order.id,
            periods=2,
            **fields,
        )


# ------------------------------------------------------------- 取消：状态守卫
@pytest.mark.parametrize("status", [InstallmentStatus.CLOSED.value, InstallmentStatus.SETTLED.value])
def test_cancel_rejects_terminal_contract(seeded_db, seeded_client, headers, status):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    contract.status = status
    seeded_db.flush()
    response = seeded_client.post(
        f"/api/installments/{contract.id}/cancel",
        headers={**headers, "Idempotency-Key": f"{status}-cancel"},
        json={"cancelled_on": TODAY.isoformat(), "reason": "客户取消", "refund_amount": "0"},
    )
    assert response.status_code == 409, response.text
    assert "不能取消" in response.json()["message"]
    seeded_db.refresh(contract)
    assert contract.status == status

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


@pytest.mark.parametrize(
    "amount, pool_id",
    [pytest.param("0", None, id="no-refund"), pytest.param("50", 2, id="partial"), pytest.param("100", 1, id="full")],
)
def test_cancel_pickup_refund_by_amount_and_pool(seeded_client, seeded_db, headers, amount, pool_id):
    from uuid import uuid4

    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id, principal="1000", down_payment="100", periods=1, per_period="900")
    inst_pay(seeded_db, contract.id, amount=Decimal("100"), paid_on=TODAY, period_no=0, actor="pytest", pool_id=1)
    if pool_id == 2:
        for invalid in ({"refund_amount": "101", "refund_pool_id": 2}, {"refund_amount": "-1"}, {"refund_amount": "50"}):
            rejected = seeded_client.post(f"/api/installments/{contract.id}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
                "cancelled_on": TODAY.isoformat(), "reason": "退款校验", **invalid,
            })
            assert rejected.status_code == 422, rejected.text
            assert seeded_db.get(type(contract), contract.id).status != "CANCELLED"
    payload = {"cancelled_on": TODAY.isoformat(), "reason": "客户取消", "refund_amount": amount}
    if pool_id is not None:
        payload["refund_pool_id"] = pool_id
    response = seeded_client.post(
        f"/api/installments/{contract.id}/cancel",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json=payload,
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["installment"]["status"] == "CANCELLED"
    assert Decimal(result["refund_amount"]) == Decimal(amount)
    assert "cancel_event_ids" not in result and "reversed_amount" not in result
    refunds = seeded_db.scalars(select(Cashflow).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no, Cashflow.category == "REFUND",
    )).all()
    expected = [] if pool_id is None else [(order.id, pool_id, "OUT", Decimal(amount), "REFUND")]
    assert [(r.order_id, r.pool_id, r.direction, r.amount, r.accounting_attribute) for r in refunds] == expected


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
