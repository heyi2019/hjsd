"""订单查询共享筛选：列表、台账统计和工作台使用相同条件。"""
from __future__ import annotations

from datetime import date
from app.business.profit_allocation.ledger_status import AllocationStatus, confirmed_allocation_ids
from app.shared.profit_allocation import allocation_block_reason
from app.domain.trade_models.installment import Installment
from decimal import Decimal

from sqlalchemy import Numeric, case, cast, exists, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from app.core.like_pattern import like_contains
from app.core.security import CurrentUser
from app.domain.enums import OrderStatus
from app.domain.enums import CONSIGNMENT_ORDER_TYPE, IN_STOCK_ORDER_TYPES
from app.domain.parties import Counterparty, Customer, OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from app.shared.amount_search import amount_keyword
from app.shared.game_references import matching_game_references
from app.shared.order_filters import latest_sale_operator_matches, scope_orders


def _order_price_matches(amount: Decimal):
    """买入事件和列表显示的售出金额，均在分页前匹配。"""
    buy_match = exists(select(OrderEvent.id).where(
        OrderEvent.order_id == Order.id, OrderEvent.event_type == "BUY",
        OrderEvent.is_posted.is_(True), OrderEvent.amount == amount,
    ))
    last_sale = (
        select(OrderEvent.amount)
        .where(OrderEvent.order_id == Order.id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True))
        .order_by(OrderEvent.id.desc()).limit(1).correlate(Order).scalar_subquery()
    )
    recorded_amount = OrderEvent.form_extra["sale_amount"].as_string()
    valid_amount = recorded_amount.op("~")(r"^[+]?[0-9]{1,16}(\.[0-9]+)?$")
    recorded_sum = func.sum(case((valid_amount, func.round(cast(recorded_amount, Numeric), 2)), else_=None))
    consignment_sale = (
        select(func.coalesce(recorded_sum, func.sum(OrderEvent.amount)))
        .where(OrderEvent.order_id == Order.id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True))
        .correlate(Order).scalar_subquery()
    )
    summed_sale = (
        select(func.sum(OrderEvent.amount))
        .where(OrderEvent.order_id == Order.id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True))
        .correlate(Order).scalar_subquery()
    )
    sale_amount = case(
        (Order.order_type.in_(IN_STOCK_ORDER_TYPES), last_sale),
        (Order.order_type == CONSIGNMENT_ORDER_TYPE, consignment_sale),
        else_=summed_sale,
    )
    return or_(buy_match, sale_amount == amount)


def order_list_statement(
    *, order_type: str | None, status: str | None,
    trade_date_from: date | None, trade_date_to: date | None,
    owner_id: int | None, pool_id: int | None, keyword: str | None,
    inventory_operator_ids: list[int] | None = None,
    sale_operator_ids: list[int] | None = None,
    business_mode: str | None = None, game_type: str | None = None,
    account_status: str | None = None,
    allocation_status: AllocationStatus | None = None,
    user: CurrentUser | None, mine: bool, session: Session,
):
    stmt = select(Order).outerjoin(Account, Account.id == Order.account_id)
    if order_type:
        stmt = stmt.where(Order.order_type == order_type)
    if status == "IN_PROGRESS":
        stmt = stmt.where(Order.status.in_((OrderStatus.ACTIVE.value, OrderStatus.INSTALLMENT.value)))
    elif status:
        stmt = stmt.where(Order.status == status)
    if business_mode:
        mode_by_order_type = case(
            {code: classification["business_mode"] for code, classification in BUSINESS_CLASSIFICATION.items()},
            value=Order.order_type,
            else_=None,
        )
        stmt = stmt.where(func.coalesce(mode_by_order_type, Account.business_mode) == business_mode)
    if game_type:
        stmt = stmt.where(
            func.coalesce(Account.game_type, Order.account_snapshot["game_type"].as_string()) == game_type
        )
    if account_status:
        stmt = stmt.where(Account.status == account_status)
    if inventory_operator_ids:
        stmt = stmt.where(or_(*(
            cast(Order.form_extra, JSONB).contains({"business_responsible_ids": [operator_id]})
            for operator_id in inventory_operator_ids
        )))
    if sale_operator_ids:
        stmt = stmt.where(latest_sale_operator_matches(sale_operator_ids))
    if owner_id is not None:
        stmt = stmt.where(Order.owner_id == owner_id)
    if pool_id is not None:
        stmt = stmt.where(
            or_(
                exists(
                    select(OrderEvent.id).where(
                        OrderEvent.order_id == Order.id,
                        OrderEvent.pool_id == pool_id,
                    )
                ),
                exists(
                    select(Cashflow.id).where(
                        Cashflow.order_id == Order.id,
                        Cashflow.pool_id == pool_id,
                    )
                ),
            )
        )
    if keyword and keyword.strip():
        pattern, escape = like_contains(keyword)
        amount = amount_keyword(keyword)
        matching_games, matching_channels = matching_game_references(session, keyword)
        stmt = stmt.where(
            or_(
                Order.order_no.ilike(pattern, escape=escape),
                Account.stock_no.ilike(pattern, escape=escape),
                func.coalesce(Account.game_type, Order.account_snapshot["game_type"].as_string()).ilike(pattern, escape=escape),
                Order.account_snapshot["game_account"].as_string().ilike(pattern, escape=escape),
                Account.game_account.ilike(pattern, escape=escape),
                Order.account_snapshot["channel_region"].as_string().ilike(pattern, escape=escape),
                Order.account_snapshot["game_type_label"].as_string().ilike(pattern, escape=escape),
                Order.account_snapshot["channel_region_label"].as_string().ilike(pattern, escape=escape),
                Account.channel_region.ilike(pattern, escape=escape),
                func.coalesce(Account.game_type, Order.account_snapshot["game_type"].as_string()).in_(matching_games),
                func.coalesce(Account.channel_region, Order.account_snapshot["channel_region"].as_string()).in_(matching_channels),
                Order.note.ilike(pattern, escape=escape),
                exists(
                    select(OrderCustomerRole.id)
                    .join(Customer, Customer.id == OrderCustomerRole.customer_id)
                    .where(
                        OrderCustomerRole.order_id == Order.id,
                        or_(Customer.display_name.ilike(pattern, escape=escape), Customer.source.ilike(pattern, escape=escape)),
                    )
                ),
                exists(
                    select(OrderCounterpartyRole.id)
                    .join(Counterparty, Counterparty.id == OrderCounterpartyRole.counterparty_id)
                    .where(
                        OrderCounterpartyRole.order_id == Order.id,
                        or_(Counterparty.display_name.ilike(pattern, escape=escape), Counterparty.source.ilike(pattern, escape=escape)),
                    )
                ),
                *([_order_price_matches(amount)] if amount is not None else []),
            )
        )
    stmt = scope_orders(stmt, session, user=user, mine=mine,
                        trade_date_from=trade_date_from, trade_date_to=trade_date_to)
    if allocation_status is None:
        return stmt
    latest_contract_status = (
        select(Installment.status).where(Installment.order_id == Order.id)
        .order_by(Installment.id.desc()).limit(1).correlate(Order).scalar_subquery()
    )
    candidates = stmt.where(Order.status.in_(("COMPLETED", "INSTALLMENT"))).add_columns(latest_contract_status)
    eligible = [order for order, contract in session.execute(candidates)
                if allocation_block_reason(order.status, contract) is None]
    confirmed = confirmed_allocation_ids(session, eligible)
    matched = confirmed if allocation_status == "allocated" else {order.id for order in eligible} - confirmed
    return stmt.where(Order.id.in_(matched))
