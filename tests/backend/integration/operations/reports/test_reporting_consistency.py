"""REPORT-01：核对同日一致与跨期各自的日期口径。"""
from __future__ import annotations

from uuid import uuid4

from datetime import date
from decimal import Decimal

from app.business.orders.event_processing import events
from app.business.orders.creation.create import create_order
from app.business.inventory.account_create import create_account
from app.business.profit_allocation.write import set_allocations
from app.operations.data_center import data_center_summary
from app.operations.reports.profit import order_profit_detail
from app.operations.reports.business_pnl import business_pnl_report
from app.operations.reports.monthly_pnl import monthly_pnl_report
from app.operations.reports.commission import commission_reconciliation
from app.finance.cashflow.writes.create import create_cashflow

TODAY = date(2026, 10, 17)


def test_cross_month_order_profit_is_grouped_by_sale_date(seeded_db):
    buy_date, sale_date = date(2026, 9, 20), date(2026, 10, 2)
    account = create_account(seeded_db, game_account="cross-month-sale", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=buy_date, account_id=account.id, actor="pytest")
    events.post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=buy_date, actor="pytest")
    events.post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("160"), occurred_on=sale_date, actor="pytest")

    september = order_profit_detail(seeded_db, from_date=buy_date, to_date=buy_date)
    october = order_profit_detail(seeded_db, from_date=sale_date, to_date=sale_date)
    assert september["items"] == []
    assert october["total"]["net_profit"] == Decimal("60.00")
    assert business_pnl_report(seeded_db, from_date=sale_date, to_date=sale_date)["total"]["main_profit"] == Decimal("60.00")
    assert data_center_summary(seeded_db, from_date=sale_date, to_date=sale_date)["account_sale_profit"] == Decimal("60.00")
    month = monthly_pnl_report(seeded_db, from_date=sale_date, to_date=sale_date)
    assert month["total"]["operating_profit"] == Decimal("60.00")
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}])
    assert commission_reconciliation(seeded_db, from_date=buy_date, to_date=buy_date)["order_groups"] == []
    assert commission_reconciliation(seeded_db, from_date=sale_date, to_date=sale_date)["total"]["profit_base"] == Decimal("60.00")


def test_installment_payment_after_sale_month_is_reported_in_sale_month(seeded_db, seeded_client, headers):
    buy_date, sale_date, payment_date = date(2026, 9, 20), date(2026, 10, 2), date(2026, 11, 2)
    account = create_account(seeded_db, game_account="cross-month-installment", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=buy_date, account_id=account.id, actor="pytest")
    events.post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=buy_date, actor="pytest")
    sale = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "160", "down_payment": "60", "periods": 1,
        "per_period": "100", "first_due_on": payment_date.isoformat(), "paid_on": sale_date.isoformat(),
        "pool_id": 1, "operator_user_ids": [1],
    })
    assert sale.status_code == 201, sale.text
    allocation_payload = {"items": [{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}]}
    pending = seeded_client.put(f"/api/orders/{order.id}/profit-allocations", headers=headers, json=allocation_payload)
    assert pending.status_code == 422, pending.text
    assert "分期结束后才能配置分润" in pending.text
    pending_order = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers).json()["items"][0]
    assert pending_order["profit_allocation_allowed"] is False
    payment = seeded_client.post(f"/api/installments/{sale.json()['id']}/payments", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "amount": "100", "paid_on": payment_date.isoformat(), "period_no": 1, "pool_id": 1,
    })
    assert payment.status_code == 200, payment.text
    settled_order = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers).json()["items"][0]
    assert settled_order["installment_status"] == "SETTLED"
    assert settled_order["profit_allocation_allowed"] is True
    allocated = seeded_client.put(f"/api/orders/{order.id}/profit-allocations", headers=headers, json=allocation_payload)
    assert allocated.status_code == 200, allocated.text
    assert commission_reconciliation(seeded_db, order_id=order.id)["total"]["profit_base"] == Decimal("60.00")
    from sqlalchemy import select
    from app.domain.notifications import Notification
    assert seeded_db.scalar(select(Notification.id).where(
        Notification.entity_id == order.order_no, Notification.notification_type == "PROFIT_ALLOCATED",
        Notification.recipient_user_id == 1,
    )) is not None
    october = monthly_pnl_report(seeded_db, from_date=sale_date, to_date=date(2026, 10, 31))
    assert october["total"]["sales_income"] == Decimal("160.00")
    assert october["total"]["cost"] == Decimal("100.00")
    assert october["total"]["operating_profit"] == Decimal("60.00")
    assert monthly_pnl_report(seeded_db, from_date=payment_date, to_date=payment_date)["items"] == []
    sale_month = seeded_client.get("/api/reports/data-center", params={"from": "2026-10-01", "to": "2026-10-31"}, headers=headers)
    payment_month = seeded_client.get("/api/reports/data-center", params={"from": "2026-11-01", "to": "2026-11-30"}, headers=headers)
    assert sale_month.status_code == 200, sale_month.text
    assert payment_month.status_code == 200, payment_month.text
    assert sale_month.json()["account_sale_profit"] == "60.00"
    assert payment_month.json()["account_sale_profit"] == "0.00"


def test_recovered_installment_can_allocate_after_close(seeded_db, seeded_client, headers):
    from app.business.installments.overdue import mark_overdue
    from app.business.installments.recovery import recover_account
    from app.domain.trade_models.installment import Installment

    account = create_account(seeded_db, game_account="closed-installment-profit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, account_id=account.id, actor="pytest")
    events.post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=TODAY, actor="pytest")
    sale = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "160", "down_payment": "60", "periods": 1,
        "per_period": "100", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
        "pool_id": 1, "operator_user_ids": [1],
    })
    assert sale.status_code == 201, sale.text
    mark_overdue(seeded_db, as_of=date(2026, 11, 20))
    recover_account(seeded_db, sale.json()["id"], occurred_on=date(2026, 11, 20), recovery_cost=Decimal("20"),
                    actor="pytest", note="逾期回收")
    assert seeded_db.get(Installment, sale.json()["id"]).status == "CLOSED"
    allocated = seeded_client.put(f"/api/orders/{order.id}/profit-allocations", headers=headers, json={
        "items": [{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}],
    })
    assert allocated.status_code == 200, allocated.text
    assert commission_reconciliation(seeded_db, order_id=order.id)["order_groups"]


def test_business_pnl_and_order_profit_detail_agree_on_profit(seeded_db):
    # TH 售出单：先 BUY（成本）再 SELL（收入），无返点 / 坏账，口径干净。
    order = create_order(
        seeded_db, order_type="TH", trade_date=TODAY, actor="pytest",
    )
    events.post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest",
    )
    events.post_event(
        seeded_db, order.id, event_type="SELL", amount=Decimal("300"),
        occurred_on=TODAY, actor="pytest",
    )

    detail = order_profit_detail(seeded_db, from_date=TODAY, to_date=TODAY)
    business_report = business_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)

    # 订单利润明细自身口径
    assert detail["total"]["income"] == Decimal("300.00")
    assert detail["total"]["cost"] == Decimal("100.00")
    assert detail["total"]["net_profit"] == Decimal("200.00")

    # 交叉一致：业务损益 的 main_* 必须与订单利润明细的合计逐项相等
    assert business_report["total"]["main_income"] == detail["total"]["income"]
    assert business_report["total"]["cost"] == detail["total"]["cost"]
    assert business_report["total"]["main_profit"] == detail["total"]["net_profit"]
    # 历史无流水区间不应显示现存订单的业务类型。
    assert business_pnl_report(seeded_db, from_date=date(2000, 1, 1), to_date=date(2000, 1, 31))["items"] == []
    create_cashflow(
        seeded_db, pool_id=1, occurred_on=date(2026, 10, 18), direction="OUT",
        category="OTHER", amount=Decimal("10"), actor="pytest", order_id=order.id,
    )
    # 跨日支出仍归售出日，两张报表对同一订单使用相同的全部收支。
    detail = order_profit_detail(seeded_db, from_date=TODAY, to_date=TODAY)
    business_report = business_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)
    assert detail["total"]["net_profit"] == Decimal("190.00")
    assert business_report["total"]["main_profit"] == Decimal("190.00")
    next_day = business_pnl_report(seeded_db, from_date=date(2026, 10, 18), to_date=date(2026, 10, 18))
    assert next_day["total"]["main_profit"] == Decimal("0.00")
