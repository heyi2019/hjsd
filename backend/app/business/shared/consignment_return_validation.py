"""代挂售出取消回库后，校验本系统出库所需的交易与资金事实。"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.domain.cashflow_attributes import accounting_attribute_for_order_event
from app.domain.enums import (
    AccountStatus,
    CONSIGNMENT_ORDER_TYPE,
    CashflowLedgerType,
    CashflowSourceType,
    Direction,
    EventType,
    InstallmentStatus,
    InventoryStatus,
    InventoryType,
    OperationType,
    OrderStatus,
)
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent


def _returned_sale_events(
    events: list[OrderEvent], *, allow_recorded_rebate: bool,
) -> list[OrderEvent] | None:
    """每笔售出须已全额退款，或已由系统确认取消售出。"""
    sales = {event.id: event for event in events if event.event_type == EventType.SELL.value}
    if not sales:
        return None
    refunded = {event_id: Decimal("0.00") for event_id in sales}
    finalized: set[int] = set()
    financial_events = []
    for event in events:
        if event.event_type == EventType.SELL.value:
            if to_money(event.amount) <= 0:
                return None
            financial_events.append(event)
        elif event.event_type == EventType.CANCEL.value:
            if event.offset_event_id not in sales or to_money(event.amount) < 0:
                return None
            refunded[event.offset_event_id] += to_money(event.amount)
            if (event.form_extra or {}).get("sale_cancel_finalized") is True:
                finalized.add(event.offset_event_id)
            financial_events.append(event)
        elif event.event_type == EventType.OPERATE.value:
            if (event.form_extra or {}).get("operation_type") not in {item.value for item in OperationType}:
                return None
        elif event.event_type == EventType.REBATE.value:
            if not allow_recorded_rebate or event.source_type != "REBATE":
                return None
        elif event.event_type != EventType.DELIVER.value:
            return None
    for event_id, event in sales.items():
        amount = to_money(event.amount)
        if refunded[event_id] > amount or (refunded[event_id] < amount and event_id not in finalized):
            return None
    return financial_events


def _cashflows_match_events(session: Session, order: Order, events: list[OrderEvent]) -> bool:
    """交易事件与其有效资金凭证按方向、金额和核算属性逐笔核对。"""
    expected = {event.event_no: event for event in events}
    totals = {event_no: Decimal("0.00") for event_no in expected}
    flows = session.execute(select(
        Cashflow.source_id, Cashflow.order_id, Cashflow.ledger_type, Cashflow.direction,
        Cashflow.category, Cashflow.accounting_attribute, Cashflow.amount, Cashflow.deleted_at,
    ).where(
        Cashflow.source_type == CashflowSourceType.ORDER_EVENT.value,
        Cashflow.source_id.in_(expected),
    )).all()
    for source_id, order_id, ledger, direction, category, attribute, amount, deleted_at in flows:
        event = expected[source_id]
        is_sale = event.event_type == EventType.SELL.value
        if (order_id != order.id or ledger != CashflowLedgerType.BUSINESS.value or deleted_at is not None
                or direction != (Direction.IN.value if is_sale else Direction.OUT.value)
                or category != ("SELL" if is_sale else "CANCEL")
                or attribute != accounting_attribute_for_order_event(order.order_type, event.event_type)):
            return False
        totals[source_id] += to_money(amount)
    return all(totals[event_no] == to_money(event.amount) for event_no, event in expected.items())


def can_offsale_after_returned_sales(
    session: Session, order: Order, events: list[OrderEvent], *, allow_recorded_rebate: bool,
    allow_cancelled_order: bool = False,
) -> bool:
    """仅允许已取消售出、账号已回库且凭证一致的代挂从本系统出库。"""
    allowed_statuses = {OrderStatus.ACTIVE.value}
    if allow_cancelled_order:
        allowed_statuses.add(OrderStatus.CANCELLED.value)
    if order.order_type != CONSIGNMENT_ORDER_TYPE or order.status not in allowed_statuses or order.account_id is None:
        return False
    account = session.scalar(select(Account).where(Account.id == order.account_id).with_for_update())
    if (account is None or account.status != AccountStatus.WAITING.value
            or account.inventory_status != InventoryStatus.IN_STOCK.value
            or account.inventory_type != InventoryType.CONSIGNMENT.value):
        return False
    if session.scalar(select(Installment.id).where(
        Installment.order_id == order.id, Installment.status != InstallmentStatus.CANCELLED.value,
    ).limit(1)) is not None:
        return False
    financial_events = _returned_sale_events(events, allow_recorded_rebate=allow_recorded_rebate)
    return financial_events is not None and _cashflows_match_events(session, order, financial_events)
