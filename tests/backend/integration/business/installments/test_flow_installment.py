"""FLOW-01 tests/backend/test_flow_installment：跨模块流程 D —— 分期与回款（BIZ-FLOW-INSTALLMENT）。

业务链路（项目跨模块测试·流程 D）
-------------------------------
HS 回收单 → BUY（入库）→ 建分期合约(STOCK_SALE) → 两期回款(PAYMENT) → 交付(DELIVER)
→ 分期状态机 PENDING→ACTIVE→SETTLED→DELIVERED，订单最终 COMPLETED，回款现金流
落入同一资金账户。另验 DG/代挂不允许分期（仅全款）。

本文件只验证**跨模块数据一致性**，不重复单模块规则断言。
测试分类：服务级集成与 API 集成，分别核验持久化状态和跨页面读取口径。
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from uuid import uuid4
from sqlalchemy import select

from app.domain.trade_models.installment import Installment
from app.domain.enums import Direction, InstallmentStatus, OrderStatus
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import Cashflow
from app.business.orders.event_processing import events
from app.business.orders.creation.create import create_order
from app.business.installments.creation.create import create_installment
from app.business.installments.dispositions.delivery import deliver
from app.business.installments.repayments.pay import pay

TODAY = date(2026, 10, 7)


def _first_active_pool(session) -> Pool:
    return session.scalars(select(Pool).where(Pool.status == "ACTIVE")).first()


def test_flow_d_installment_full_lifecycle(seeded_db):
    """BIZ-FLOW-INSTALLMENT-001：分期全链路，状态机 + 资金同源一致。"""
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest",
        account_snapshot={"game_account": "flow-d-001", "game_type": "王者荣耀"},
    )
    pool = _first_active_pool(seeded_db)

    events.post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal("1000"),
        occurred_on=TODAY, actor="pytest", pool_id=pool.id,
    )
    account = seeded_db.get(Account, order.account_id)
    assert account.status == "WAITING"

    # 建分期合约（STOCK_SALE，HS 允许）：起点 PENDING，订单进入 INSTALLMENT，账号 SOLD。
    inst = create_installment(
        seeded_db, order_id=order.id, contract_type="STOCK_SALE",
        principal=Decimal("1000"), periods=2, per_period=Decimal("600"),
        down_payment=Decimal("0"), first_due_on=TODAY, actor="pytest",
    )
    assert inst.status == InstallmentStatus.PENDING.value
    order = seeded_db.get(Order, order.id)
    assert order.status == OrderStatus.INSTALLMENT.value
    account = seeded_db.get(Account, order.account_id)
    assert account.status == "SOLD"

    inst, _ = pay(
        seeded_db, inst.id, amount=Decimal("600"), paid_on=TODAY,
        actor="pytest", pool_id=pool.id,
    )
    assert inst.status == InstallmentStatus.ACTIVE.value

    inst, _ = pay(
        seeded_db, inst.id, amount=Decimal("600"), paid_on=TODAY,
        actor="pytest", pool_id=pool.id,
    )
    assert inst.status == InstallmentStatus.SETTLED.value

    inst = deliver(
        seeded_db, inst.id,
        delivered_on=TODAY, note="换绑交付凭证", actor="pytest",
    )
    assert inst.status == InstallmentStatus.DELIVERED.value
    order = seeded_db.get(Order, order.id)
    assert order.status == OrderStatus.COMPLETED.value

    # 两笔 PAYMENT 现金流入同一资金账户，合计 1200。
    flows = seeded_db.scalars(
        select(Cashflow).where(Cashflow.order_id == order.id)
    ).all()
    payment_flows = [f for f in flows if f.direction == Direction.IN.value]
    assert len(payment_flows) == 2
    assert all(f.pool_id == pool.id for f in payment_flows)
    assert sum(f.amount for f in payment_flows) == Decimal("1200.00")


def test_flow_d_dg_not_allowed_installment(seeded_db, seeded_client, headers):
    """BIZ-FLOW-INSTALLMENT-002 代挂分期售出返回 422 和合约类型错误，指出对应订单且未创建合约。"""
    dg = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=TODAY, actor="pytest",
        account_snapshot={"game_account": "flow-d-dg-001", "game_type": "王者荣耀"},
    )
    response = seeded_client.post(
        "/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"order_id": dg.id, "contract_type": "STOCK_SALE", "principal": "1200.00",
              "down_payment": "0.00", "periods": 3, "per_period": "400.00",
              "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(), "operator_user_ids": [1]},
    )
    assert response.status_code == 422, response.text
    error = response.json()
    assert "代挂售出仅全款，不提供分期出售" in error["message"]
    assert error["code"] == "INSTALLMENT_TYPE_INVALID", error
    assert error["details"]["order_no"] == dg.order_no
    assert seeded_db.scalar(select(Installment.id).where(Installment.order_id == dg.id)) is None


def test_api_installment_cross_month_stock_balance_and_reports(seeded_client, headers):
    """建单、入库、分期首付和跨月还款在库存、资金与报表中保持一致。"""
    def post(path, payload):
        response = seeded_client.post(path, json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert response.status_code in (200, 201), response.text
        return response.json()

    def get(path, params=None):
        response = seeded_client.get(path, headers=headers, params=params)
        assert response.status_code == 200, response.text
        return response.json()

    period = {"from": "2026-10-01", "to": "2026-10-31"}
    order = post("/api/orders", {"form_extra": {"business_responsible_ids": [1]}, "order_type": "HS", "trade_date": "2026-09-20",
        "account_snapshot": {"game_account": "cross-api-installment"}})
    order_id = order["id"]
    post(f"/api/orders/{order_id}/events", {"event_type": "BUY", "amount": "100.00",
        "occurred_on": "2026-09-20", "pool_id": 1})
    inventory = get("/api/stocks/inventory/ledger", {"keyword": order["order_no"]})
    assert inventory["total"] == 1
    assert inventory["items"][0]["account"]["inventory_status"] == "IN_STOCK"
    assert Decimal(get("/api/finance/overview")["in_transit_cost"]) == Decimal("100.00")
    assert Decimal(get("/api/pools/1/balance")["available"]) == Decimal("-100.00")

    contract = post("/api/installments/stock-sale", {"order_id": order_id, "principal": "160.00",
        "down_payment": "60.00", "periods": 1, "per_period": "100.00", "first_due_on": "2026-11-02",
        "paid_on": "2026-10-02", "pool_id": 1, "operator_user_ids": [1]})
    assert get("/api/stocks/inventory/ledger", {"keyword": order["order_no"]})["total"] == 0
    assert Decimal(get("/api/finance/overview")["in_transit_cost"]) == Decimal("0.00")
    assert Decimal(get("/api/pools/1/balance")["available"]) == Decimal("-40.00")
    # 首付款已进入资金账户，但分期未结束前不核算订单利润。
    assert Decimal(get("/api/reports/order-profit", period)["total"]["net_profit"]) == Decimal("0.00")
    assert Decimal(get("/api/reports/data-center", period)["account_sale_profit"]) == Decimal("0.00")

    post(f"/api/installments/{contract['id']}/payments", {"amount": "100.00", "paid_on": "2026-11-02",
        "period_no": 1, "pool_id": 1})
    ledger = get("/api/orders", {"keyword": order["order_no"]})["items"][0]
    assert ledger["installment_status"] == "SETTLED"
    assert Decimal(ledger["profit_base"]) == Decimal("60.00")
    assert Decimal(get("/api/pools/1/balance")["available"]) == Decimal("60.00")
    flows = get(f"/api/orders/{order_id}/cashflow-details", {"scope": "all"})
    assert sorted((flow["direction"], Decimal(flow["amount"])) for flow in flows) == [
        ("IN", Decimal("60.00")), ("IN", Decimal("100.00")), ("OUT", Decimal("100.00"))]
    assert Decimal(get("/api/reports/order-profit", period)["total"]["net_profit"]) == Decimal("60.00")
    assert Decimal(get("/api/reports/monthly-pnl", period)["total"]["operating_profit"]) == Decimal("60.00")
    assert Decimal(get("/api/reports/data-center", period)["account_sale_profit"]) == Decimal("60.00")
    assert Decimal(get("/api/reports/data-center", {"from": "2026-11-01", "to": "2026-11-30"})["account_sale_profit"]) == 0
