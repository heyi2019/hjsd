"""批量计算订单售出、成本与利润摘要，供台账和工作台共用。"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from functools import cache

from sqlalchemy import and_, bindparam, func, select
from sqlalchemy.orm import Session, load_only

from app.core.money import to_money, to_money_or_zero
from app.domain.enums import AccountingAttribute, CashflowSourceType, Direction
from app.domain.enums import CONSIGNMENT_ORDER_TYPE, IN_STOCK_ORDER_TYPES
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.order_amounts import ZERO, event_totals, order_cashflow_profit_by_order


def sale_amount(order_type: str, events: list[OrderEvent]) -> Decimal | None:
    """列表展示的售出金额：只取 SELL，不把 BUY 成本合进来。"""
    sell_events = [event for event in events if event.event_type == "SELL"]
    if not sell_events:
        return None
    # 库存订单可取消售出后重新售出；补录日期可能早于前次，按事件编号识别本次。
    # 历史资金流水仍单独参与利润计算。
    if order_type in IN_STOCK_ORDER_TYPES:
        return to_money(max(sell_events, key=lambda event: event.id).amount)
    if order_type == CONSIGNMENT_ORDER_TYPE:
        last = max(sell_events, key=lambda event: event.id)
        if (last.form_extra or {}).get("historical_sale_amount_missing"):
            return None
        recorded = (last.form_extra or {}).get("sale_amount")
        return to_money_or_zero(recorded) if recorded not in (None, "") else to_money(last.amount)
    return sum((to_money(event.amount) for event in sell_events), ZERO)



@dataclass(frozen=True)
class OrderAmountSummary:
    sale_amount: Decimal | None
    cost_amount: Decimal
    profit_base: Decimal


@cache
def _event_cost_query():
    ids = bindparam("page_ids", expanding=True)
    # 费用先按订单汇总。以订单为主表，只有费用、没有已记账事件的订单仍能取到成本。
    costs = (
        select(Cashflow.order_id, func.sum(Cashflow.amount).label("direct_cost"))
        .where(
            Cashflow.order_id.in_(ids),
            Cashflow.source_type != CashflowSourceType.ORDER_EVENT.value,
            Cashflow.direction == Direction.OUT.value,
            Cashflow.accounting_attribute.in_((AccountingAttribute.SELF_DIRECT_COST.value, AccountingAttribute.TH_DIRECT_COST.value)),
        )
        .group_by(Cashflow.order_id).subquery()
    )
    return (
        select(Order.id, OrderEvent, costs.c.direct_cost)
        # 只装配金额、时间与操作人摘要，保留取消冲抵和历史售出所需字段。
        .options(load_only(
            OrderEvent.id, OrderEvent.order_id, OrderEvent.event_type, OrderEvent.amount,
            OrderEvent.is_posted, OrderEvent.offset_event_id, OrderEvent.operator_user_ids,
            OrderEvent.occurred_on, OrderEvent.posted_at, OrderEvent.created_at, OrderEvent.form_extra,
        ))
        .select_from(Order)
        .outerjoin(OrderEvent, and_(OrderEvent.order_id == Order.id, OrderEvent.is_posted.is_(True)))
        .outerjoin(costs, costs.c.order_id == Order.id)
        .where(Order.id.in_(ids))
        .order_by(OrderEvent.occurred_on.desc(), OrderEvent.id.desc())
    )


def order_amount_summaries(
    db: Session, orders: list[Order], *, profits: dict[int, Decimal] | None = None,
) -> tuple[dict[int, OrderAmountSummary], dict[int, list[OrderEvent]]]:
    """按订单批量汇总，返回金额和已记账事件，避免逐单查询。"""
    ids = [order.id for order in orders]
    if not ids:
        return {}, {}
    if profits is None:
        profits = order_cashflow_profit_by_order(db, order_ids=ids)
    events_by_order: dict[int, list[OrderEvent]] = {}
    unlinked_costs = {}
    for order_id, event, cost in db.execute(_event_cost_query(), {"page_ids": ids}):
        if event is not None:
            events_by_order.setdefault(order_id, []).append(event)
        if cost is not None and order_id not in unlinked_costs:
            unlinked_costs[order_id] = to_money(cost)
    result = {}
    for order in orders:
        events = events_by_order.get(order.id, [])
        _, event_cost = event_totals(events)
        result[order.id] = OrderAmountSummary(
            sale_amount=sale_amount(order.order_type, events),
            cost_amount=event_cost + unlinked_costs.get(order.id, ZERO),
            profit_base=profits.get(order.id, ZERO),
        )
    return result, events_by_order
