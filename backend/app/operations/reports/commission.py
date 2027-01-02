"""分润对账：订单汇总与人员分润明细。"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any
from app.core.security import CurrentUser
from sqlalchemy import and_, select
from sqlalchemy.orm import Session
from app.domain.enums import EventType, InstallmentStatus, OrderStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.users import User

from app.core.errors import PermissionDenied
from app.core.money import to_money_or_zero
from app.business.profit_allocation.rules.distribution import distribution_for_rule
from app.business.profit_allocation.terms import AllocationCandidate, AllocationLine, company_rate_for_order
from app.business.profit_allocation.rules.matching import rules_for_orders
from app.shared.orders.profit_allocation import allocation_block_reason, allocation_date_expression
from app.shared.orders.amount_scope import complete_amount_scope
from app.shared.orders.order_sale import sale_period_candidates, with_latest_posted_sale
from app.shared.scope import order_scope_filter, team_member_ids
from .order_dates import indexed_period
from .._shared import (
    ZERO,
    _month_key,
    _validate_date_range,
    cashflow_totals_by_order,
    period_order_query,
)


@dataclass(frozen=True)
class _CommissionResult:
    rows: list[tuple[AllocationLine, AllocationCandidate]]
    entry_dates: dict[int, date]
    pending: set[int]
    unconfigured: set[int]
    sale_dates: dict[int, date]
    trade_dates: dict[int, date]
    cashflows: dict[int, tuple[Decimal, Decimal, Decimal]]
    personal_total: Decimal | None


def _commission_query(
    session: Session, *, from_date: date | None, to_date: date | None, order_scope: CurrentUser | None,
    person_id: int | None, order_id: int | None, require_complete_amounts: bool, dates_ready: bool | None = None,
):
    line = OrderProfitAllocation
    stmt = select(
        Order.id, Order.order_no, Order.order_type, Order.status, Order.profit_rule_id, Order.account_id, Order.trade_date,
    )
    # 归期查询会物化候选订单。提前排除无分配的订单，尾差仍按整单计算。
    if person_id is not None:
        stmt = stmt.where(Order.id.in_(select(line.order_id).where(line.user_id == person_id)))
    elif require_complete_amounts:
        stmt = stmt.where(select(line.id).where(line.order_id == Order.id).exists())
    if order_id is not None:
        stmt = stmt.where(Order.id == order_id)
    # 分润按人员及订单归属授权，独立于整单资金报表。本人通知也沿用此范围。
    if order_scope is not None:
        if require_complete_amounts:
            stmt = stmt.where(complete_amount_scope(order_scope))
        scope = order_scope_filter(order_scope, session)
        if scope is not None:
            stmt = stmt.where(scope)
    # 在候选订单内选定最终售出，避免全员对账再次关联订单表。单笔仍走点查。
    indexed = (indexed_period(session, stmt, from_date=from_date, to_date=to_date, user=None, allocation=True, dates_ready=dates_ready)
               if require_complete_amounts and order_id is None else None)
    if indexed is not None:
        orders = indexed.subquery()
    else:
        sale_date = None
        if order_id is None:
            if person_id is None:
                stmt = sale_period_candidates(stmt, from_date, to_date)
            stmt = with_latest_posted_sale(stmt)
            sale_date = OrderEvent.occurred_on
        orders = period_order_query(
            session, stmt, from_date=from_date, to_date=to_date, user=None,
            sale_date=allocation_date_expression(sale_date=sale_date),
        ).subquery()
    # 有效合约每单至多一份。先按订单确定售出日，再关联人员行，避免按人数反复查询事件。
    order = orders.c
    return (
        select(
            order.id, order.order_no, order.order_type, order.status, order.profit_rule_id,
            order.sale_date, order.trade_date, Installment.status, Account.inventory_entry_at, *AllocationLine.columns(),
        )
        .join(line, line.order_id == order.id)
        .outerjoin(Installment, and_(
            Installment.order_id == order.id, Installment.status != InstallmentStatus.CANCELLED.value,
        ))
        .outerjoin(Account, Account.id == order.account_id)
        .order_by(line.order_id, line.id)
        .execution_options(yield_per=256)
    )


def _commission_rows_and_bases(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, mine: bool = False, all_people: bool = False, order_id: int | None = None,
    require_complete_amounts: bool = False, total_only: bool = False, dates_ready: bool | None = None,
    performance_weights: dict[AllocationCandidate, dict[int, Decimal]] | None = None,
) -> _CommissionResult:
    _validate_date_range(from_date, to_date)
    personal_scope = mine and user is not None
    order_scope = None if all_people or personal_scope else user
    stmt = _commission_query(
        session, from_date=from_date, to_date=to_date, order_scope=order_scope,
        person_id=user.id if personal_scope else None, order_id=order_id, require_complete_amounts=require_complete_amounts,
        dates_ready=dates_ready,
    )
    orders: dict[int, AllocationCandidate] = {}
    sale_dates: dict[int, date] = {}
    trade_dates: dict[int, date] = {}
    entry_dates: dict[int, date] = {}
    allocations_by_order: dict[int, list[AllocationLine]] = defaultdict(list)
    for oid, number, kind, status, rule_id, sold_on, trade_date, contract, entered_at, *line in session.execute(stmt):
        if oid not in orders:
            if allocation_block_reason(status, contract, final_with_profit=sold_on is not None) is not None:
                continue
            orders[oid] = AllocationCandidate(oid, number, kind, status, rule_id)
            sale_dates[oid] = sold_on
            trade_dates[oid] = trade_date
            if entered_at is not None:
                entry_dates[oid] = entered_at.date()
        allocations_by_order[oid].append(AllocationLine(*line))

    # 订单全部收支与利润报表同源。亏损按入库日匹配规则，对账按售出日或最终取消日归期。
    cashflows = cashflow_totals_by_order(session, order_ids=orders) if orders else {}
    per_order_profit = {
        oid: to_money_or_zero(income - expense)
        for oid, (income, expense, _) in cashflows.items()
    } if orders else {}
    rules = rules_for_orders(
        session, orders.values(), sale_dates=sale_dates, profits=per_order_profit, entry_dates=entry_dates,
    )
    projected_rows = []
    personal_total = ZERO if personal_scope and total_only else None
    pending_order_ids: set[int] = set()
    unconfigured_order_ids: set[int] = set()
    for order_id, order in orders.items():
        allocations = allocations_by_order.pop(order_id)
        profit = per_order_profit.get(order_id, ZERO)
        if order.status == "CANCELLED" and not profit:
            continue
        rule = rules.get(order_id)
        company_rate = company_rate_for_order(profit, rule=rule, allocations=allocations)
        if company_rate is None:
            unconfigured_order_ids.add(order_id)
        effective_rows, amounts, rates, needs_adjustment = distribution_for_rule(
            allocations, profit, company_rate, rule,
        )
        if needs_adjustment:
            pending_order_ids.add(order_id)
        elif performance_weights is not None and company_rate is not None:
            # 业绩只需确认后的人员权重。异常单仍保留明细，供团队覆盖率筛选。
            staff = {}
            for allocation in effective_rows:
                uid = allocation.user_id
                rate = rates[allocation.id]
                if uid is not None and rate:
                    staff[uid] = staff.get(uid, ZERO) + rate
            if staff:
                performance_weights[order] = staff
            continue
        for allocation in effective_rows:
            # 尾差按全单完成后，本人收益只保留本人行。
            if personal_scope and allocation.user_id != user.id:
                continue
            if personal_total is not None:
                personal_total += amounts[allocation.id]
                continue
            if (allocation.user_id is None and allocation.allocation_type in {"BUY", "SELL", "OPERATION"}
                    and not amounts[allocation.id] and not rates[allocation.id]):
                continue
            projected_rows.append((AllocationLine(
                allocation.id, allocation.order_id, allocation.user_id, allocation.role,
                allocation.allocation_type, rates[allocation.id], amounts[allocation.id],
            ), order))
    return _CommissionResult(projected_rows, entry_dates, pending_order_ids, unconfigured_order_ids, sale_dates, trade_dates, cashflows, personal_total)


def personal_commission_candidates(user_id: int, from_date: date, to_date: date):
    """只判断本人有无可能归期的分配，保留所有取消单供正式核算。"""
    line = OrderProfitAllocation
    candidates = select(Order.id).join(line, line.order_id == Order.id).where(line.user_id == user_id)
    # 只需命中一笔。按本人分配的订单查已入账售出，避免反复遍历期间全部售出和取消单。
    sale = select(OrderEvent.id).where(
        OrderEvent.order_id == Order.id, OrderEvent.event_type == EventType.SELL.value,
        OrderEvent.is_posted.is_(True), OrderEvent.occurred_on.between(from_date, to_date),
    ).correlate(Order).exists()
    return candidates.where((Order.status == OrderStatus.CANCELLED.value) | sale).exists()


def personal_commission_total(
    session: Session, *, user: CurrentUser,
    from_date: date | None = None, to_date: date | None = None,
    has_candidates: bool = True,
) -> Decimal | None:
    """本人收益总额，复用整单分润与尾差口径，不装配报表明细。"""
    if not has_candidates:
        return ZERO
    result = _commission_rows_and_bases(session, from_date=from_date, to_date=to_date, user=user, mine=True, total_only=True)
    if result.pending or result.unconfigured:
        return None
    return result.personal_total


def commission_reconciliation(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, mine: bool = False, all_people: bool = False,
    user_id: int | None = None, order_id: int | None = None, limit: int | None = None,
    allocation_status: str | None = None, offset: int = 0, sort_desc: bool = True, team_id: int | None = None,
) -> dict[str, Any]:
    """分润对账：按订单汇总，展开订单查看人员明细。"""
    # 全员分润（含薪酬）是敏感数据：解除 owner_scope 的 all_people 开关须有全量数据范围。
    # 放在 service 入口统一守，覆盖 /reports/commission 列表与 /export.csv 导出两条路径，
    # 避免只在一个路由加校验而被另一条绕过。判据与 finance_overview/_shared 的「全员可见」一致。
    if all_people and user is not None and not (user.is_admin or user.owner_scope == "ALL"):
        raise PermissionDenied("当前数据范围无权查看全员分润")
    result = _commission_rows_and_bases(
        session, from_date=from_date, to_date=to_date, user=user, mine=mine, all_people=all_people, order_id=order_id,
    )
    rows = result.rows
    if team_id is not None:
        members = team_member_ids(session, team_id)
        rows = [row for row in rows if row[0].user_id in members]

    # 报表中的历史分润仍属于原人员，即使其账号已停用也须能显示和筛选。
    # 人员选项在 user_id 筛选前收集，使切换人员后仍可选择同一范围内的其他人。
    person_ids = {allocation.user_id for allocation, _ in rows if allocation.user_id is not None}
    people = [
        {"user_id": person.id, "user_name": person.display_name or person.username, "is_active": person.is_active}
        for person in session.execute(
            select(User.id, User.display_name, User.username, User.is_active).where(User.id.in_(person_ids)).order_by(User.id)
        )
    ] if person_ids else []
    # 人员调离后仍须保留本工作室的金额，禁止跨工作室补查姓名或加入人员选项。
    person_names = dict.fromkeys(person_ids, "人员不可见")
    person_names.update({person["user_id"]: person["user_name"] for person in people})
    if user_id is not None:
        rows = [row for row in rows if row[0].user_id == user_id]

    if allocation_status:
        def status(order_id):
            if order_id in result.unconfigured:
                return "unconfigured"
            return "pending" if order_id in result.pending else "confirmed"
        rows = [row for row in rows if status(row[1].id) == allocation_status]

    # 全期统计只保留编号和金额，明细字典仅为当前页构造。
    ids = {order.id for _, order in rows}
    page_ids = sorted(
        ids, key=lambda oid: (str(result.sale_dates.get(oid) or result.entry_dates.get(oid) or ""), oid),
        reverse=sort_desc,
    )[offset:None if limit is None else offset + limit]
    visible = set(page_ids)
    person_totals: dict[int, dict[str, Any]] = {}
    total_profit_base = ZERO
    order_grouped: dict[int, dict[str, Any]] = {}
    for allocation, order in rows:
        # 金额已按整单计算并分配尾差，待调整或未配置的行不纳入已确认合计。
        pending = order.id in result.pending
        unconfigured = order.id in result.unconfigured
        base = None if pending or unconfigured else allocation.allocation_amount
        if base is not None:
            total_profit_base += base
            if allocation.user_id is not None:
                person = person_totals.setdefault(allocation.user_id, {
                    "user_id": allocation.user_id, "user_name": person_names.get(allocation.user_id),
                    "profit_base": ZERO, "order_ids": set(), "months": {},
                })
                person["profit_base"] += base
                if all_people and user_id is None:
                    month = _month_key(result.sale_dates[order.id])
                    point = person["months"].setdefault(month, {"month": month, "amount": ZERO, "count": 0})
                    point["amount"] += base
                    point["count"] += int(order.id not in person["order_ids"])
                person["order_ids"].add(order.id)
        if order.id not in visible:
            continue
        detail = {
            "user_id": allocation.user_id,
            "user_name": ("公司" if allocation.allocation_type in {None, "COMPANY"} else "未配置人员")
            if allocation.user_id is None else person_names.get(allocation.user_id),
            "order_no": order.order_no,
            "order_id": order.id,
            "inventory_date": result.entry_dates.get(order.id),
            "outbound_date": result.sale_dates.get(order.id),
            "allocation_type": allocation.allocation_type,
            "profit_base": base,
            "needs_adjustment": pending,
            "allocation_unconfigured": unconfigured,
            "rate": allocation.allocation_rate,
        }
        group = order_grouped.setdefault(
            order.id,
            {
                "order_id": order.id,
                "order_no": order.order_no,
                "inventory_date": detail["inventory_date"],
                "outbound_date": detail["outbound_date"],
                "profit_base": None if pending or unconfigured else ZERO,
                "personnel_profit_base": None if pending or unconfigured else ZERO,
                "needs_adjustment": pending,
                "allocation_unconfigured": unconfigured,
                "orders": [],
            },
        )
        if base is not None:
            group["profit_base"] += base
        if allocation.user_id is not None and base is not None:
            group["personnel_profit_base"] += base
        group["orders"].append(detail)

    people_summary = [
        {"user_id": person["user_id"], "user_name": person["user_name"],
         "profit_base": person["profit_base"], "order_count": len(person["order_ids"]),
         "months": [person["months"][month] for month in sorted(person["months"])]}
        for _, person in sorted(person_totals.items(), key=lambda entry: (-entry[1]["profit_base"], entry[0]))
    ]
    return {
        "order_groups": [order_grouped[oid] for oid in page_ids],
        "people": people,
        "people_summary": people_summary,
        "pending_order_count": len(ids & result.pending),
        "unconfigured_order_count": len(ids & result.unconfigured),
        "total": {
            "order_count": len(ids),
            "profit_base": total_profit_base,
        },
    }
