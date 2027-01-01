"""库存账号、台账分页筛选与当前列表统计。"""
from __future__ import annotations
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from functools import lru_cache
from typing import Any
from sqlalchemy import Date, Integer, String, any_, bindparam, case, cast, exists, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session, defer, with_expression
from app.core.money import to_money
from app.core.like_pattern import like_contains
from app.core.security import CurrentUser
from app.shared.reminder_config import inventory_age_options_query
from app.domain.trade_models.cashflow import Cashflow
from app.shared.orders.party_search import order_party_keyword_conditions
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.amount_search import amount_keyword
from app.shared.games.game_references import matching_game_references
from app.domain.order_classification import BUSINESS_CLASSIFICATION
from .visibility import account_visibility_filter
from .stock_scope import all_in_stock_orders, in_stock_orders, open_inventory_order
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
        if inventory_status == "IN_STOCK":
            stmt = stmt.where(Account.status == "WAITING")
        elif inventory_status == "OUT_OF_STOCK":
            stmt = stmt.where(Account.status != "WAITING")
        else:
            return []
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
    types = tuple((code, item["business_type"]) for code, item in BUSINESS_CLASSIFICATION.items())
    type_expr, game_type_expr = _classification_columns(types)
    base_scope = in_stock_orders(session, user)
    search_keyword = keyword.strip() if keyword else ""
    matching_games, matching_channels = (
        matching_game_references(session, search_keyword) if search_keyword else ([], [])
    )

    if age_gt_days is not None or date_from or date_to:
        entry_day = cast(func.date(func.coalesce(Account.inventory_entry_at, Order.trade_date, Account.created_at)), Date)

    def stmt(*, include_type: bool = True, include_search_date: bool = True):
        query = base_scope
        if business_mode:
            business_mode_expr = func.coalesce(
                case({code: item["business_mode"] for code, item in BUSINESS_CLASSIFICATION.items()},
                     value=Order.order_type, else_=None),
                Order.account_snapshot["business_mode"].as_string(),
            )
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
    if matching_stock is all_in_stock_orders() and offset == 0 and limit is not None:
        page = _first_page(sort_desc, include_images)
        items = list(session.execute(page, {"page_size": limit}).all())
    else:
        page = _page_query(matching_stock, sort_desc, include_images, limit, offset)
        items = list(session.execute(page).all())
    pool_ids = cost_pool_ids(user)
    # 只复用未附加负责人、筛选和账户限制的语句。团队条件始终由当前 Session 注入。
    if matching_stock is all_in_stock_orders() and pool_ids is None:
        summary = _default_summary(types)
    else:
        facet_scope = stmt(include_type=False, include_search_date=False)
        summary = _summary_query(base_scope, matching_stock, facet_scope, pool_ids, types)
    today = date.today()
    params = {
        "page_ids": [order.id for _, order in items],
        "cutoff_7": datetime.combine(today - timedelta(days=7), time.min),
        "cutoff_30": datetime.combine(today - timedelta(days=30), time.min),
    }
    count, cost, over_7d, over_30d, amounts, counts, game_types, age_options = session.execute(summary, params).one()
    stats = {
        "account_count": count,
        "in_transit_cost": to_money(cost or Decimal("0")),
        "over_7d_count": over_7d,
        "over_30d_count": over_30d,
    }
    return {
        "items": items, "total": count, "stats": stats,
        "facet_total": sum(n for _, n in counts or []),
        "type_counts": {key: n for key, n in counts or [] if key},
        "game_types": game_types or [],
        "page_costs": {int(key): Decimal(value) for key, value in (amounts or {}).items()},
        "age_options": age_options or [],
    }


@lru_cache(maxsize=4)
def _first_page(sort_desc: bool, include_images: bool):
    return _page_query(all_in_stock_orders(), sort_desc, include_images, bindparam("page_size", type_=Integer), 0)


def _page_query(matching_stock, sort_desc, include_images, limit, offset):
    filtered = matching_stock.where(open_inventory_order())
    ordering = (Account.inventory_entry_at.desc(), Order.id.desc()) if sort_desc else (Account.inventory_entry_at.asc(), Order.id.asc())
    item_query = filtered.order_by(*ordering).limit(limit).offset(offset)
    # 首页同样先排订单编号，避免将大字段带入库存排序。全量导出沿用原路径。
    if offset or limit is not None:
        page_ids = item_query.with_only_columns(Order.id, maintain_column_froms=True).subquery()
        item_query = (select(Account, Order).join(Order, Order.account_id == Account.id)
                      .join(page_ids, page_ids.c.id == Order.id).order_by(*ordering))
    if not include_images:
        item_query = item_query.options(
            defer(Account.secondary_images), defer(Account.wallet_realname_images), defer(Account.account_images),
        )
    return item_query.options(with_expression(Account.linked_order_type, Order.order_type))


@lru_cache(maxsize=1)
def _classification_columns(types):
    return (
        case(dict(types), value=Order.order_type),
        func.coalesce(Account.game_type, Order.account_snapshot["game_type"].as_string()),
    )


@lru_cache(maxsize=1)
def _default_summary(types):
    scope = all_in_stock_orders()
    return _summary_query(scope, scope, scope, None, types)


def _summary_query(base_scope, matching_stock, facet_scope, pool_ids, types):
    open_order = open_inventory_order()
    type_expr, game_type_expr = _classification_columns(types)
    # 无附加筛选时，分面、游戏和成本使用同一批可见库存。保留非台账库存的成本。
    common = base_scope is matching_stock and base_scope is facet_scope
    fields = [Order.id.label("order_id"), Account.inventory_entry_at, open_order.label("on_ledger")]
    if common:
        fields.extend([type_expr.label("kind"), game_type_expr.label("game")])
    stocks = matching_stock.with_only_columns(*fields, maintain_column_froms=True).cte("filtered_stocks")
    if common:
        facets = select(stocks.c.kind, func.count()).where(stocks.c.on_ledger).group_by(stocks.c.kind).subquery()
        # 未筛选时直接在统计行上收集游戏，不再单独扫描一次库存 CTE。
        game_names = func.array_agg(stocks.c.game.distinct()).aggregate_order_by(stocks.c.game).filter(
            stocks.c.on_ledger, stocks.c.game.is_not(None),
        )
    else:
        facets, games = _filtered_options(base_scope, facet_scope, open_order, type_expr, game_type_expr)
        game_names = select(func.array_agg(games.c[0]).aggregate_order_by(games.c[0])).scalar_subquery()
    return _inventory_stats_query(stocks, pool_ids).add_columns(
        select(func.json_agg(func.json_build_array(facets.c[0], facets.c[1]))).scalar_subquery(),
        game_names,
        inventory_age_options_query().scalar_subquery(),
    )


def _filtered_options(base_scope, facet_scope, open_order, type_expr, game_type_expr):
    facet_query = facet_scope.where(open_order).with_only_columns(
        type_expr, func.count(Account.id), maintain_column_froms=True,
    ).group_by(type_expr)
    # 游戏选项只受可见范围限制，类型分面保留业务筛选。两者合为一次往返。
    game_type_query = base_scope.where(open_order, game_type_expr.is_not(None)).with_only_columns(
        game_type_expr, maintain_column_froms=True,
    ).distinct()
    return facet_query.subquery(), game_type_query.subquery()


def _inventory_stats_query(stocks, pool_ids):
    """按同一筛选范围汇总全部在库订单的收支、账号数与库龄。"""
    # 每个可见订单在库存集合中只出现一次，按订单连接后直接聚合，无需 IN 子查询去重。
    costs = in_transit_cost_by_order_query(pool_ids=pool_ids).join(
        stocks, stocks.c.order_id == Cashflow.order_id,
    ).subquery()
    # 全部匹配库存参与成本合计，仅台账内订单计入库龄。当前页金额以文本传递，避免 JSON 浮点误差。
    return select(
        func.count().filter(stocks.c.on_ledger),
        func.sum(costs.c.cost),
        func.count().filter(stocks.c.on_ledger, stocks.c.inventory_entry_at < bindparam("cutoff_7")),
        func.count().filter(stocks.c.on_ledger, stocks.c.inventory_entry_at < bindparam("cutoff_30")),
        func.json_object_agg(costs.c.order_id, cast(costs.c.cost, String)).filter(
            costs.c.order_id == any_(bindparam("page_ids", type_=ARRAY(Integer))),
        ),
    ).select_from(stocks.outerjoin(costs, costs.c.order_id == stocks.c.order_id))
