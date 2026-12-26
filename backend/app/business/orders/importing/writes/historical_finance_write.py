"""历史订单主表对应的买卖事件和资金流水生成。"""
from __future__ import annotations

from sqlalchemy.orm import Session

from app.business.collaboration import create_cashflow, create_rebate, update_rebate
from app.business.orders.event_processing.event_scenarios import HistoricalEvent
from app.business.orders.event_processing.events import post_event
from app.core.security import CurrentUser
from app.domain.enums import AccountingAttribute, CashflowSourceType, CONSIGNMENT_ORDER_TYPE, Direction
from app.domain.trade_models.order import Order

from app.business.orders.importing.references.operator_reference import resolve_operators
from app.business.orders.importing.parsing.ledger_finance import HistoricalFinance


def create_historical_finance(
    session: Session, order: Order, record: dict[str, str], finance: HistoricalFinance,
    *, user: CurrentUser, inventory_operators: list[int] | None, pool_id: int,
) -> tuple[int, int, int]:
    event_count = flow_count = 0
    if finance.buy_amount is not None:
        assert finance.buy_on is not None
        event, flow = post_event(
            session, order.id, event_type="BUY", amount=finance.buy_amount,
            occurred_on=finance.buy_on, pool_id=pool_id, portion="PRINCIPAL",
            operator_user_ids=inventory_operators, actor=user.username, user=user,
            history=HistoricalEvent(),
        )
        assert finance.entry_at is not None
        event.posted_at = finance.entry_at
        if flow is not None:
            flow.created_at = finance.entry_at
        event_count += 1
        flow_count += int(flow is not None)
    if finance.sale_at is not None:
        assert finance.sale_on is not None
        sale_operators = resolve_operators(session, record.get("售卖操作人", ""), {})
        sale_event, flow = post_event(
            session, order.id, event_type="SELL", amount=finance.sale_amount,
            occurred_on=finance.sale_on, pool_id=pool_id, portion="GROSS", sale_mode="FULL",
            operator_user_ids=sale_operators, actor=user.username, user=user,
            history=HistoricalEvent(
                cashflows_supplied=order.order_type == CONSIGNMENT_ORDER_TYPE, sale_at=finance.sale_at,
            ),
        )
        sale_event.posted_at = finance.sale_at
        if flow is not None:
            flow.created_at = finance.sale_at
        event_count += 1
        flow_count += int(flow is not None)
        if order.order_type == CONSIGNMENT_ORDER_TYPE and finance.profit:
            commission_flow = create_cashflow(
                session, pool_id=pool_id, occurred_on=finance.sale_on,
                direction=Direction.IN.value, category="SELL", amount=finance.profit,
                accounting_attribute=AccountingAttribute.DG_REVENUE.value,
                order_id=order.id, source_type=CashflowSourceType.ORDER_EVENT.value,
                source_id=sale_event.event_no, operator_user_ids=sale_operators,
                actor=user.username, user=user,
                form_extra_scope=None,
            )
            commission_flow.created_at = finance.sale_at
            flow_count += 1
    rebate_count = 0
    for posting in finance.postings:
        field = posting.field
        operators = (resolve_operators(session, posting.operator_text, {})
                     if posting.operator_text else inventory_operators)
        if field.rebate_type:
            rebate = create_rebate(
                session, source_order_id=order.id, amount=posting.amount, rebate_type=field.rebate_type,
                collected_on=posting.timestamp.date(), pool_id=pool_id, operator_user_ids=operators,
                actor=user.username, user=user,
            )
            update_rebate(session, rebate.id, collected_at=posting.timestamp, actor=user.username, user=user)
            rebate_count += 1
            event_count += 1
        else:
            flow = create_cashflow(
                session, pool_id=pool_id, occurred_on=posting.timestamp.date(), direction=field.direction,
                category="OTHER", amount=posting.amount, order_id=order.id,
                source_type=CashflowSourceType.MANUAL.value, entry_source="ORDER_CASHFLOW",
                operator_user_ids=operators, actor=user.username, user=user, form_extra_scope=None,
            )
            flow.created_at = posting.timestamp
        flow_count += 1
    session.flush()
    return event_count, flow_count, rebate_count
