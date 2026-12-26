"""库存中心查询与库存成本汇总。"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import Date, case, cast, exists, func, literal, or_, select
from sqlalchemy.orm import Session, aliased, defer

from app.core.money import to_money
from app.core.like_pattern import like_contains
from app.core.security import PERM_FINANCE_READ, CurrentUser
from app.shared.orders.party_search import order_party_keyword_conditions
from app.shared.orders.amount_scope import complete_amount_scope
from app.shared.scope import visible_pool_ids
from app.domain.enums import AccountingAttribute, CashflowSourceType
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.amount_search import amount_keyword
from app.shared.games.game_references import matching_game_references
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from ._common import (
    AGE_WARNING_MAX_DAYS,
    INVENTORY_STATUSES,
)
from .visibility import account_visibility_filter


def list_accounts(
    session: Session, *, status: str | None = None, user: CurrentUser | None = None,
    inventory_status: str | None = None, limit: int | None = None, offset: int = 0,
) -> list[Account]:
    # 账号台账包含所有业务类型的库存实体；在库台账与成本统计使用同一口径。
    stmt = select(Account)
    if status:
        stmt = stmt.where(Account.status == status)
    if inventory_status:
        stmt = stmt.where(Account.inventory_status == inventory_status)
    scope = account_visibility_filter(session, user)
    if scope is not None:
        stmt = stmt.where(scope)
    stmt = stmt.order_by(Account.id)
    if limit is not None:
        stmt = stmt.limit(limit).offset(offset)
    return list(session.scalars(stmt).all())


def _all_in_stock_orders():
    return select(Account, Order).join(Order, Order.account_id == Account.id).where(
        Account.inventory_status.in_(INVENTORY_STATUSES),
    )


def _in_stock_orders(session: Session, user: CurrentUser | None):
    stmt = _all_in_stock_orders()
    scope = account_visibility_filter(session, user)
    return stmt.where(scope) if scope is not None else stmt


def _open_inventory_order():
    return (Account.status == "WAITING") & Order.status.in_(("ACTIVE", "INSTALLMENT"))


def inventory_ledger_query(session: Session, user: CurrentUser | None):
    """可见在库账号及其进行中订单，供台账与库存提醒共用。"""
    return _in_stock_orders(session, user).where(_open_inventory_order())


def inventory_ledger(
    session: Session, *, business_mode: str | None = None,
    inventory_type: str | None = None, game_type: str | None = None,
    keyword: str | None = None, date_from: date | None = None,
    date_to: date | None = None, sort_desc: bool = True,
    inventory_operator_ids: list[int] | None = None,
    age_gt_days: int | None = None,
    nonzero_transit_cost: bool = False,
    limit: int | None = 10, offset: int = 0, user: CurrentUser | None = None,
    include_images: bool = True,
) -> dict[str, Any]:
    """服务端筛选、排序、分页库存台账，并返回分页所需统计。"""
    type_expr = func.coalesce(
        Account.inventory_type,
        case({code: item["business_type"] for code, item in BUSINESS_CLASSIFICATION.items()},
             value=Order.order_type, else_=None),
    )
    game_type_expr = func.coalesce(Account.game_type, Order.account_snapshot["game_type"].as_string())
    business_mode_expr = func.coalesce(
        case({code: item["business_mode"] for code, item in BUSINESS_CLASSIFICATION.items()},
             value=Order.order_type, else_=None),
        Account.business_mode,
        Order.account_snapshot["business_mode"].as_string(),
    )
    entry_day = cast(
        func.date(func.coalesce(Account.inventory_entry_at, Order.trade_date, Account.created_at)),
        Date,
    )
    base_scope = _in_stock_orders(session, user)
    open_order = _open_inventory_order()
    search_keyword = keyword.strip() if keyword else ""
    matching_games, matching_channels = (
        matching_game_references(session, search_keyword) if search_keyword else ([], [])
    )

    def stmt(*, include_type: bool = True, include_search_date: bool = True):
        query = base_scope
        if business_mode:
            query = query.where(business_mode_expr == business_mode)
        if game_type:
            query = query.where(game_type_expr == game_type)
        if include_type and inventory_type:
            query = query.where(type_expr == inventory_type)
        if inventory_operator_ids:
            query = query.where(or_(*(
                Order.form_extra.contains({"business_responsible_ids": [operator_id]})
                for operator_id in inventory_operator_ids
            )))
        if age_gt_days is not None:
            query = query.where(entry_day < date.today() - timedelta(days=age_gt_days))
        if nonzero_transit_cost:
            costs = in_transit_cost_by_order_query(pool_ids=_cost_pools(user)).subquery()
            query = query.where(Order.id.in_(select(costs.c.order_id).where(costs.c.cost != 0)))
        if include_search_date:
            if search_keyword:
                pattern, escape = like_contains(search_keyword)
                amount = amount_keyword(search_keyword)
                conditions = [
                    Account.stock_no.ilike(pattern, escape=escape),
                    Order.order_no.ilike(pattern, escape=escape),
                    # 拆 coalesce 为两个 OR 分支：Account.game_account 走 stocks trgm GIN、
                    # 快照 game_account 走 account_snapshot 表达式 trgm GIN。台账范围内
                    # Account.game_account 恒非空且与快照一致（0 mismatch），OR 语义与原
                    # coalesce 等价；快照兜底能力保留（Account 改名后旧值仍可命中）。
                    Account.game_account.ilike(pattern, escape=escape),
                    Order.account_snapshot["game_account"].as_string().ilike(pattern, escape=escape),
                    game_type_expr.ilike(pattern, escape=escape),
                    func.coalesce(Account.channel_region, Order.account_snapshot["channel_region"].as_string()).ilike(pattern, escape=escape),
                    Order.account_snapshot["game_type_label"].as_string().ilike(pattern, escape=escape),
                    Order.account_snapshot["channel_region_label"].as_string().ilike(pattern, escape=escape),
                    *order_party_keyword_conditions(session, Order.id, search_keyword, user, include_source=True),
                    game_type_expr.in_(matching_games),
                    func.coalesce(Account.channel_region, Order.account_snapshot["channel_region"].as_string()).in_(matching_channels),
                ]
                if amount is not None:
                    costs = in_transit_cost_by_order_query(pool_ids=_cost_pools(user)).subquery()
                    conditions.append(Order.id.in_(select(costs.c.order_id).where(costs.c.cost == amount)))
                    conditions.append(Account.cost_amount == amount)
                    conditions.append(exists(select(OrderEvent.id).where(
                        OrderEvent.order_id == Order.id, OrderEvent.event_type == "BUY",
                        OrderEvent.is_posted.is_(True), OrderEvent.amount == amount,
                    )))
                query = query.where(or_(*conditions))
            if date_from:
                query = query.where(entry_day >= date_from)
            if date_to:
                query = query.where(entry_day <= date_to)
        return query

    matching_stock = stmt()
    filtered = matching_stock.where(open_order)
    ordering = (Account.inventory_entry_at.desc(), Order.id.desc()) if sort_desc else (Account.inventory_entry_at.asc(), Order.id.asc())
    item_query = filtered.order_by(*ordering).limit(limit).offset(offset)
    if offset:
        page_ids = item_query.with_only_columns(Order.id, maintain_column_froms=True).subquery()
        item_query = (select(Account, Order).join(Order, Order.account_id == Account.id)
                      .join(page_ids, page_ids.c.id == Order.id).order_by(*ordering))
    if not include_images:
        item_query = item_query.options(
            defer(Account.secondary_images), defer(Account.wallet_realname_images), defer(Account.account_images),
        )
    items = list(session.execute(item_query).all())
    facet_query = stmt(include_type=False, include_search_date=False).where(open_order).with_only_columns(
        type_expr, func.count(Account.id), maintain_column_froms=True,
    ).group_by(type_expr)
    # 游戏选项只受可见范围限制，类型分面保留业务筛选。两者合为一次往返。
    game_type_query = base_scope.where(open_order, game_type_expr.is_not(None)).with_only_columns(
        game_type_expr, maintain_column_froms=True,
    ).distinct()
    facets = facet_query.subquery()
    games = game_type_query.subquery()
    options = select(literal(0).label("kind"), facets.c[0].label("value"), facets.c[1]).union_all(
        select(literal(1), games.c[0], literal(0))
    ).order_by("kind", "value")
    type_counts = {}
    game_types = []
    facet_total = 0
    for is_game, value, count in session.execute(options):
        if is_game:
            game_types.append(value)
        else:
            facet_total += count
            if value:
                type_counts[value] = count
    stats = _inventory_stats_for_filter(session, matching_stock, user)
    result = {"items": items, "total": stats["account_count"], "facet_total": facet_total, "type_counts": type_counts,
              "game_types": game_types, "stats": stats}
    return result


def all_in_stock_order_ids_query():
    """供已确认拥有全量库存权限的查询使用。"""
    return _all_in_stock_orders().with_only_columns(Order.id, maintain_column_froms=True)


def in_stock_order_ids_query(
    session: Session,
    *,
    date_from: date | None = None,
    date_to: date | None = None,
    user: CurrentUser | None = None,
):
    """按库存可见范围和入库日期选出当前在库订单。"""
    stmt = _in_stock_orders(session, user).with_only_columns(Order.id, maintain_column_froms=True)
    if date_from is not None:
        stmt = stmt.where(
            Account.inventory_entry_at >= datetime.combine(date_from, time.min)
        )
    if date_to is not None:
        stmt = stmt.where(
            Account.inventory_entry_at < datetime.combine(date_to + timedelta(days=1), time.min)
        )
    return stmt


def _cost_pools(user: CurrentUser | None):
    return [] if user and not user.is_admin and not user.has(PERM_FINANCE_READ) else visible_pool_ids(user)


def _is_deposit_flow(flow):
    return or_(
        flow.source_type.is_not_distinct_from(CashflowSourceType.DEPOSIT.value),
        flow.accounting_attribute.is_not_distinct_from(AccountingAttribute.DEPOSIT.value),
    )


def _transit_cost_query(pool_ids):
    """在库订单全部日期的有效支出减收入。押金独立统计，交付、退回、取消和损失均不进入在途成本。"""
    # 历史冲销的来源和属性均为 REVERSAL。只在冲销分支按唯一流水号查原属性，缺原凭证时仍计入。
    original = aliased(Cashflow)
    reversed_deposit = case((
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        select(_is_deposit_flow(original)).where(original.flow_no == Cashflow.source_id).scalar_subquery(),
    ), else_=False)
    signed_amount = case((Cashflow.direction == "OUT", Cashflow.amount), else_=-Cashflow.amount)
    query = select(func.coalesce(func.sum(signed_amount), 0).label("cost")).where(
        Cashflow.order_id.is_not(None),
        Cashflow.deleted_at.is_(None),
        ~_is_deposit_flow(Cashflow),
        reversed_deposit.is_not(True),
    )
    return query.where(Cashflow.pool_id.in_(pool_ids)) if pool_ids is not None else query


def in_transit_cost_query(order_ids, *, pool_ids=None):
    return _transit_cost_query(pool_ids).where(Cashflow.order_id.in_(order_ids))


def in_transit_cost_by_order_query(*, pool_ids=None):
    """供在途明细和每日经营按各自的可见订单范围取数。"""
    return _transit_cost_query(pool_ids).add_columns(Cashflow.order_id).group_by(Cashflow.order_id)


def report_stock_order_ids(session, *, date_from, date_to, user):
    ids = in_stock_order_ids_query(session, date_from=date_from, date_to=date_to, user=user)
    return ids.where(complete_amount_scope(user)) if user is not None else ids


def in_transit_cost_by_entry_date(
    session: Session,
    *,
    date_from: date | None = None,
    date_to: date | None = None,
    user: CurrentUser | None = None,
) -> Decimal:
    """按入库日期汇总仍在库账号成本，不加载库存明细。"""
    order_ids = report_stock_order_ids(session, date_from=date_from, date_to=date_to, user=user)
    return to_money(session.scalar(in_transit_cost_query(order_ids, pool_ids=_cost_pools(user))) or 0)


def _inventory_stats_for_filter(
    session: Session,
    filtered_orders: Any,
    user: CurrentUser | None = None,
) -> dict[str, Any]:
    """按同一筛选范围汇总全部在库订单的收支、账号数与库龄。"""
    reference = date.today()
    cutoff_7 = datetime.combine(reference - timedelta(days=7), time.min)
    cutoff_30 = datetime.combine(reference - timedelta(days=30), time.min)
    stocks = filtered_orders.with_only_columns(
        Order.id.label("order_id"), Account.inventory_entry_at,
        _open_inventory_order().label("on_ledger"), maintain_column_froms=True,
    ).cte("filtered_stocks")
    cost = in_transit_cost_query(select(stocks.c.order_id), pool_ids=_cost_pools(user)).scalar_subquery()
    stmt = select(
        func.count(), cost,
        func.count().filter(stocks.c.inventory_entry_at < cutoff_7),
        func.count().filter(stocks.c.inventory_entry_at < cutoff_30),
    ).select_from(stocks).where(stocks.c.on_ledger)
    account_count, in_transit_cost, over_7d, over_30d = session.execute(stmt).one()
    return {
        "account_count": int(account_count or 0),
        "in_transit_cost": to_money(in_transit_cost or Decimal("0")),
        "over_7d_count": int(over_7d or 0),
        "over_30d_count": int(over_30d or 0),
    }


def inventory_aging_filter(reference: date, default_days: int | None, days_by_type: dict[str, int] | None):
    """台账库存按订单业务类型匹配提醒天数，超过指定自然日才触发。"""
    def expired(days: int):
        return Account.inventory_entry_at < datetime.combine(reference - timedelta(days=days), time.min)

    fallback = expired(default_days) if default_days is not None else literal(False)
    if not days_by_type:
        return fallback
    return case({code: expired(days) for code, days in days_by_type.items()},
                value=Order.order_type, else_=fallback)


def dashboard_inventory_summary(
    session: Session,
    *,
    reminder_days: int | None,
    days_by_type: dict[str, int] | None = None,
    today: date | None = None,
    user: CurrentUser | None = None,
    cost_limit: Decimal | None = None,
) -> dict[str, Any]:
    """工作台库存卡片和提醒与库存台账使用同一账号及订单范围。"""
    reference = today or date.today()
    aging = inventory_aging_filter(reference, reminder_days, days_by_type)
    overdue_cutoff = datetime.combine(
        reference - timedelta(days=AGE_WARNING_MAX_DAYS), time.min
    )
    # 成本涵盖全部在库记录，提醒仅统计仍在台账的订单。
    stocks = _in_stock_orders(session, user).with_only_columns(
        Order.id, _open_inventory_order().label("on_ledger"), aging.label("aging"),
        Account.inventory_entry_at, maintain_column_froms=True,
    ).cte("dashboard_stocks")
    stmt = select(
        func.count(), func.count().filter(stocks.c.aging),
        func.count().filter(stocks.c.inventory_entry_at < overdue_cutoff),
    ).select_from(stocks).where(stocks.c.on_ledger)
    if cost_limit is not None:
        stmt = stmt.add_columns(in_transit_cost_query(select(stocks.c.id), pool_ids=_cost_pools(user)).scalar_subquery())
    row = session.execute(stmt).one()
    summary = {"account_count": row[0], "aging_count": row[1], "overdue_count": row[2]}
    if cost_limit is not None and row[3] > cost_limit:
        summary["cost_alert"] = {"cost": to_money(row[3]), "limit": cost_limit}
    return summary


__all__ = [
    "dashboard_inventory_summary",
    "inventory_aging_filter",
    "in_transit_cost_by_entry_date",
    "in_transit_cost_by_order_query",
    "in_stock_order_ids_query",
    "in_transit_cost_query",
    "inventory_ledger",
    "list_accounts",
]
