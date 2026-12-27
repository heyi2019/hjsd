"""库存账号、台账分页筛选与当前列表统计。"""
from __future__ import annotations
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any
from sqlalchemy import Date, String, case, cast, exists, func, literal, or_, select
from sqlalchemy.orm import Session, defer
from app.core.money import to_money
from app.core.like_pattern import like_contains
from app.core.security import CurrentUser
from app.shared.orders.order_filters import order_id_in
from app.domain.trade_models.cashflow import Cashflow
from app.shared.orders.party_search import order_party_keyword_conditions
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.amount_search import amount_keyword
from app.shared.games.game_references import matching_game_references
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from .visibility import account_visibility_filter
from .stock_scope import in_stock_orders, open_inventory_order
from .transit_cost import cost_pool_ids, in_transit_cost_by_order_query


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
    base_scope = in_stock_orders(session, user)
    open_order = open_inventory_order()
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
            costs = in_transit_cost_by_order_query(pool_ids=cost_pool_ids(user)).subquery()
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
                    costs = in_transit_cost_by_order_query(pool_ids=cost_pool_ids(user)).subquery()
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
    stats, page_costs = _inventory_stats_for_filter(session, matching_stock, [order.id for _, order in items], user)
    result = {"items": items, "total": stats["account_count"], "facet_total": facet_total, "type_counts": type_counts,
              "game_types": game_types, "stats": stats, "page_costs": page_costs}
    return result


def _inventory_stats_for_filter(
    session: Session,
    filtered_orders: Any,
    page_ids: list[int],
    user: CurrentUser | None = None,
) -> tuple[dict[str, Any], dict[int, Decimal]]:
    """按同一筛选范围汇总全部在库订单的收支、账号数与库龄。"""
    reference = date.today()
    cutoff_7 = datetime.combine(reference - timedelta(days=7), time.min)
    cutoff_30 = datetime.combine(reference - timedelta(days=30), time.min)
    stocks = filtered_orders.with_only_columns(
        Order.id.label("order_id"), Account.inventory_entry_at,
        open_inventory_order().label("on_ledger"), maintain_column_froms=True,
    ).cte("filtered_stocks")
    costs = in_transit_cost_by_order_query(pool_ids=cost_pool_ids(user)).where(
        Cashflow.order_id.in_(select(stocks.c.order_id)),
    ).subquery()
    # 全部匹配库存参与成本合计，仅台账内订单计入库龄。当前页金额以文本传递，避免 JSON 浮点误差。
    stmt = select(
        func.count().filter(stocks.c.on_ledger),
        func.sum(costs.c.cost),
        func.count().filter(stocks.c.on_ledger, stocks.c.inventory_entry_at < cutoff_7),
        func.count().filter(stocks.c.on_ledger, stocks.c.inventory_entry_at < cutoff_30),
        func.json_object_agg(costs.c.order_id, cast(costs.c.cost, String)).filter(
            order_id_in(costs.c.order_id, page_ids),
        ),
    ).select_from(stocks.outerjoin(costs, costs.c.order_id == stocks.c.order_id))
    account_count, in_transit_cost, over_7d, over_30d, amounts = session.execute(stmt).one()
    page_costs = {int(key): Decimal(value) for key, value in (amounts or {}).items()}
    return {
        "account_count": int(account_count or 0),
        "in_transit_cost": to_money(in_transit_cost or Decimal("0")),
        "over_7d_count": int(over_7d or 0),
        "over_30d_count": int(over_30d or 0),
    }, page_costs
