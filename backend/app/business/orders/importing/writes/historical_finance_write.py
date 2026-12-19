"""历史订单主表对应的买卖事件和资金流水生成。"""
from __future__ import annotations

from sqlalchemy.orm import Session

from app.business.collaboration import create_cashflow, create_rebate, update_rebate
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
        _, flow = post_event(
            session, order.id, event_type="BUY", amount=finance.buy_amount,
            occurred_on=finance.buy_on, pool_id=pool_id, portion="PRINCIPAL",
            operator_user_ids=inventory_operators, actor=user.username, user=user,
            historical_import=True,
        )
        event_count += 1
        flow_count += int(flow is not None)
    if finance.sale_amount is not None:
        assert finance.sale_on is not None
        sale_operators = resolve_operators(session, record.get("售卖操作人", ""), {})
        sale_event, flow = post_event(
            session, order.id, event_type="SELL", amount=finance.sale_amount,
            occurred_on=finance.sale_on, pool_id=pool_id, portion="GROSS", sale_mode="FULL",
            operator_user_ids=sale_operators, actor=user.username, user=user,
            historical_import=True,
            historical_cashflows_supplied=order.order_type == CONSIGNMENT_ORDER_TYPE,
            historical_sale_at=finance.sale_at,
        )
        event_count += 1
        flow_count += int(flow is not None)
        if order.order_type == CONSIGNMENT_ORDER_TYPE and finance.profit:
            create_cashflow(
                session, pool_id=pool_id, occurred_on=finance.sale_on,
                direction=Direction.IN.value, category="SELL", amount=finance.profit,
                accounting_attribute=AccountingAttribute.DG_REVENUE.value,
                order_id=order.id, source_type=CashflowSourceType.ORDER_EVENT.value,
                source_id=sale_event.event_no, operator_user_ids=sale_operators,
                actor=user.username, user=user,
                form_extra_scope=None,
            )
            flow_count += 1
    rebate_count = 0
    for direction, amount, timestamp, attribute in (
        (Direction.IN.value, finance.extra_income, finance.extra_income_at, AccountingAttribute.OTHER_INCOME.value),
        (Direction.OUT.value, finance.extra_expense, finance.extra_expense_at, AccountingAttribute.OTHER_EXPENSE.value),
    ):
        if not amount:
            continue
        assert timestamp is not None
        flow = create_cashflow(
            session, pool_id=pool_id, occurred_on=timestamp.date(), direction=direction,
            category="OTHER", accounting_attribute=attribute, amount=amount,
            order_id=order.id, source_type=CashflowSourceType.MANUAL.value,
            entry_source="ORDER_CASHFLOW", operator_user_ids=inventory_operators,
            actor=user.username, user=user, form_extra_scope=None,
        )
        flow_count += 1
        flow.created_at = timestamp
        session.flush()
    for kind, amount, timestamp in (("BUY", finance.buy_rebate, finance.buy_rebate_at),
                                    ("SELL", finance.sell_rebate, finance.sell_rebate_at)):
        if not amount:
            continue
        assert timestamp is not None
        rebate = create_rebate(
            session, source_order_id=order.id, amount=amount, rebate_type=kind,
            collected_on=timestamp.date(),
            pool_id=pool_id, operator_user_ids=inventory_operators, actor=user.username, user=user,
        )
        update_rebate(session, rebate.id, collected_at=timestamp, actor=user.username, user=user)
        rebate_count += 1
        event_count += 1
        flow_count += 1
    return event_count, flow_count, rebate_count


