"""为订单导入预检批量读取可见订单及关联资料。"""
from collections import Counter
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import select, func
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_ORDER_UPDATE
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.cashflow import Cashflow
from app.shared.games.game_references import game_reference_labels
from app.shared.orders.amount_scope import restricted_order_ids
from app.shared.orders.order_amounts import business_cashflow_filter
from app.shared.scope import owner_scope_filter
from app.business.orders.importing.references.ledger_reference import ledger_reference_values


@dataclass
class PreviewData:
    all_existing: set[str]
    visible_existing: set[str]
    visible_orders: dict[str, Order]
    references: dict[str, dict[str, str]]
    stock_frequencies: Counter[str]
    existing_stock_numbers: set[str]
    existing_accounts: dict[int, Account]
    game_labels: dict[str, str]
    events_by_order: dict[int, list[OrderEvent]]
    consignment_income: dict[int, Decimal | None]


def load_preview_data(
    session: Session, records: list[dict[str, str]], numbers: list[str], *, existing: str,
    inventory_mode: bool, ledger_labels: set[str], user: CurrentUser,
) -> PreviewData:
    query = select(Order.order_no).where(Order.order_no.in_(set(numbers)))
    all_existing = set(session.scalars(query).all())
    scope = owner_scope_filter(Order.owner_id, user, session)
    visible_existing = set(session.scalars(query.where(scope)).all()) if scope is not None else all_existing
    references = {}
    visible_orders = {}
    if existing in {"update", "inventory"} and user.has(PERM_ORDER_UPDATE) and visible_existing:
        visible_query = select(Order).where(Order.order_no.in_(visible_existing))
        if scope is not None:
            visible_query = visible_query.where(scope)
        visible_orders = {order.order_no: order for order in session.scalars(visible_query).all()}
        if existing == "update":
            reference_numbers = {
                number for number, record in zip(numbers, records, strict=True)
                if number in visible_orders and any(record.get(label, "").strip() for label in ledger_labels)
            }
            references = ledger_reference_values(session, [visible_orders[number] for number in reference_numbers], user)

    stock_frequencies = Counter(record.get("库存编号", "").strip().upper() for record in records if record.get("库存编号", "").strip())
    existing_stock_numbers = set(session.scalars(select(Account.stock_no).where(
        Account.stock_no.in_(stock_frequencies)
    )).all()) if inventory_mode and stock_frequencies else set()
    existing_accounts = {item.id: item for item in session.scalars(select(Account).where(
        Account.id.in_([order.account_id for order in visible_orders.values() if order.account_id is not None])
    )).all()} if existing in {"update", "inventory"} and visible_orders else {}
    game_labels = game_reference_labels(session)[0] if existing == "update" and visible_orders else {}
    events_by_order: dict[int, list[OrderEvent]] = {}
    if existing == "inventory" and visible_orders:
        for event in session.scalars(select(OrderEvent).where(OrderEvent.order_id.in_([order.id for order in visible_orders.values()]))).all():
            events_by_order.setdefault(event.order_id, []).append(event)
    consignment_income: dict[int, Decimal | None] = {}
    if existing == "inventory" and visible_orders:
        restricted = restricted_order_ids(session, list(visible_orders.values()), user)
        allowed = {order.id for order in visible_orders.values()} - restricted
        if allowed:
            consignment_income.update(dict.fromkeys(allowed, Decimal("0.00")))
            consignment_income.update(dict(session.execute(
                select(Cashflow.order_id, func.sum(Cashflow.amount))
                .join(OrderEvent, (Cashflow.source_type == "ORDER_EVENT")
                      & (Cashflow.source_id == OrderEvent.event_no) & (Cashflow.order_id == OrderEvent.order_id))
                .where(Cashflow.order_id.in_(allowed), Cashflow.direction == "IN", Cashflow.category == "SELL",
                       Cashflow.accounting_attribute == "DG_REVENUE", OrderEvent.event_type == "SELL",
                       OrderEvent.is_posted.is_(True), business_cashflow_filter())
                .group_by(Cashflow.order_id)
            ).all()))
        # 代挂利润列是售出佣金，不混入资金收支、返点或退款；不可见金额仍不可试探。
        consignment_income.update(dict.fromkeys(restricted))

    return PreviewData(
        all_existing=all_existing, visible_existing=visible_existing, visible_orders=visible_orders,
        references=references, stock_frequencies=stock_frequencies, existing_stock_numbers=existing_stock_numbers,
        existing_accounts=existing_accounts, game_labels=game_labels, events_by_order=events_by_order,
        consignment_income=consignment_income,
    )
