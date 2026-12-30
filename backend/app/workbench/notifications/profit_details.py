"""为消息列表批量构造可见订单的金额摘要。"""
from __future__ import annotations

from collections import defaultdict
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.orders.querying.amount_summaries import order_amount_summaries
from app.core.security import CurrentUser
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.business.profit_allocation.terms import allocatable_profit_for, company_rate_for_order
from app.business.profit_allocation.rules.matching import rules_for_orders
from app.business.profit_allocation.rules.distribution import distribution_for_rule
from app.shared.orders.profit_allocation import allocation_block_reasons, allocation_date_expression
from app.shared.scope import owner_scope_filter
from .schemas import ProfitNotificationDetailOut


def profit_details_for_notifications(db: Session, notifications: list[Notification], user: CurrentUser) -> list[ProfitNotificationDetailOut]:
    if not notifications:
        return []
    # 消息仅补全已授权订单，归期和入库时间随订单一次读取。
    stmt = select(Order, allocation_date_expression(), Account.inventory_entry_at).outerjoin(
        Account, Account.id == Order.account_id,
    ).where(
        Order.order_no.in_([item.entity_id for item in notifications])
    )
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    rows = db.execute(stmt).all()
    orders = [order for order, _, _ in rows]
    if not orders:
        return []
    amounts_by_id, _ = order_amount_summaries(db, orders)
    orders_by_number = {order.order_no: order for order in orders}
    block_reasons = allocation_block_reasons(db, orders)
    results = []
    sale_dates = {order.id: day for order, day, _ in rows if day is not None}
    entries = {order.id: entered.date() for order, _, entered in rows if entered is not None}
    rules = rules_for_orders(db, orders, sale_dates=sale_dates, entry_dates=entries,
                             profits={oid: summary.profit_base for oid, summary in amounts_by_id.items()})
    allocations_by_order: dict[int, list[OrderProfitAllocation]] = defaultdict(list)
    for allocation in db.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id.in_([order.id for order in orders]))):
        allocations_by_order[allocation.order_id].append(allocation)
    for notification in notifications:
        order = orders_by_number.get(notification.entity_id)
        if order is None:
            continue
        amounts = amounts_by_id[order.id]
        profit = amounts.profit_base
        company_rate = company_rate_for_order(
            profit, rule=rules.get(order.id), allocations=allocations_by_order[order.id],
        )
        _, _, _, needs_adjustment = distribution_for_rule(
            allocations_by_order[order.id], profit, company_rate, rules.get(order.id),
        )
        results.append(ProfitNotificationDetailOut(
            notification_id=notification.id, order_no=order.order_no,
            sale_amount=amounts.sale_amount, cost_amount=amounts.cost_amount,
            allocatable_profit=allocatable_profit_for(profit, company_rate) if company_rate is not None and block_reasons[order.id] is None else None,
            rule_configured=order.id in rules,
            needs_adjustment=needs_adjustment,
            allocation_block_reason=block_reasons[order.id],
        ))
    return results
