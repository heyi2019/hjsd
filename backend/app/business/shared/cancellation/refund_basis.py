"""按原售出流水核算代挂可退佣金，排除返点及已冲销的收款。"""
from collections.abc import Iterable
from decimal import Decimal

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session, aliased

from app.core.money import ZERO
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent


def commission_receipts(session: Session, sales: Iterable[OrderEvent]) -> dict[int, Decimal]:
    ids = [e.id for e in sales if e.is_posted and e.event_type == "SELL"]
    if not ids:
        return {}
    reversal = aliased(Cashflow)
    receipts = select(OrderEvent.id, func.coalesce(func.sum(Cashflow.amount), ZERO)).select_from(
        OrderEvent
    ).join(Order, Order.id == OrderEvent.order_id).outerjoin(Cashflow, and_(
        Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == OrderEvent.event_no,
        Cashflow.order_id == OrderEvent.order_id, Cashflow.direction == "IN",
        Cashflow.accounting_attribute == "DG_REVENUE", Cashflow.ledger_type == "BUSINESS",
        Cashflow.category == "SELL", Cashflow.deleted_at.is_(None),
        ~select(reversal.id).where(reversal.source_type == "REVERSAL",
                                   reversal.source_id == Cashflow.flow_no, reversal.deleted_at.is_(None)).exists(),
    )).where(Order.order_type == "DG", OrderEvent.id.in_(ids)).group_by(OrderEvent.id)
    return dict(session.execute(receipts).all())
