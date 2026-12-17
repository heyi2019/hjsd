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
from app.domain.enums import InstallmentStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.users import User

from app.core.errors import PermissionDenied
from app.core.money import to_money_or_zero
from app.business.profit_allocation.rule_distribution import distribution_for_rule
from app.business.profit_allocation.terms import AllocationCandidate, AllocationLine, company_rate_for_order
from app.business.profit_allocation.rules import rules_for_orders
from app.shared.orders.order_sale import recognized_sale_date_expression
from app.shared.orders.profit_allocation import allocation_block_reason
from app.shared.scope import team_member_ids
from .._shared import (
    ZERO,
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


def _commission_query(
    session: Session, *, from_date: date | None, to_date: date | None, order_scope: CurrentUser | None,
    person_id: int | None, order_id: int | None,
):
    line = OrderProfitAllocation
    assigned = select(line.order_id)
    if person_id is not None:
        # 本人范围只限定候选订单。尾差必须在整单分配完成后再筛人员。
        assigned = assigned.where(line.user_id == person_id)
    stmt = select(
        Order.id, Order.order_no, Order.order_type, Order.status, Order.profit_rule_id, Order.account_id,
    ).where(Order.id.in_(assigned))
    if order_id is not None:
        stmt = stmt.where(Order.id == order_id)
    orders = period_order_query(
        session, stmt, from_date=from_date, to_date=to_date, user=order_scope,
        sale_date=recognized_sale_date_expression(),
    ).subquery()
    # 有效合约每单至多一份。先按订单确定售出日，再关联人员行，避免按人数反复查询事件。
    order = orders.c
    return (
        select(
            order.id, order.order_no, order.order_type, order.status, order.profit_rule_id,
            order.sale_date, Installment.status, Account.inventory_entry_at, *AllocationLine.columns(),
        )
        .join(line, line.order_id == order.id)
        .outerjoin(Installment, and_(
            Installment.order_id == order.id, Installment.status != InstallmentStatus.CANCELLED.value,
        ))
        .outerjoin(Account, Account.id == order.account_id)
        .order_by(line.order_id, line.id)
        .execution_options(yield_per=512)
    )


def _commission_rows_and_bases(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, mine: bool = False, all_people: bool = False, order_id: int | None = None,
) -> _CommissionResult:
    _validate_date_range(from_date, to_date)
    personal_scope = mine and user is not None
    order_scope = None if all_people or personal_scope else user
    stmt = _commission_query(
        session, from_date=from_date, to_date=to_date, order_scope=order_scope,
        person_id=user.id if personal_scope else None, order_id=order_id,
    )
    orders: dict[int, AllocationCandidate] = {}
    sale_dates: dict[int, date] = {}
    entry_dates: dict[int, date] = {}
    allocations_by_order: dict[int, list[AllocationLine]] = defaultdict(list)
    for oid, number, kind, status, rule_id, sold_on, contract, entered_at, *line in session.execute(stmt):
        if oid not in orders:
            if allocation_block_reason(status, contract) is not None:
                continue
            orders[oid] = AllocationCandidate(oid, number, kind, status, rule_id)
            sale_dates[oid] = sold_on
            if entered_at is not None:
                entry_dates[oid] = entered_at.date()
        allocations_by_order[oid].append(AllocationLine(*line))

    # 订单全部收支与利润报表同源。亏损按入库日匹配规则，对账始终按售出日归期。
    per_order_profit = {
        oid: to_money_or_zero(income - expense)
        for oid, (income, expense, _) in cashflow_totals_by_order(session, order_ids=orders).items()
    } if orders else {}
    rules = rules_for_orders(
        session, orders.values(), sale_dates=sale_dates, profits=per_order_profit, entry_dates=entry_dates,
    )
    projected_rows = []
    pending_order_ids: set[int] = set()
    unconfigured_order_ids: set[int] = set()
    for order_id, allocations in allocations_by_order.items():
        order = orders[order_id]
        profit = per_order_profit.get(order_id, ZERO)
        rule = rules.get(order_id)
        company_rate = company_rate_for_order(profit, rule=rule, allocations=allocations)
        if company_rate is None:
            unconfigured_order_ids.add(order_id)
        effective_rows, amounts, rates, needs_adjustment = distribution_for_rule(
            allocations, profit, company_rate, rule,
        )
        if needs_adjustment:
            pending_order_ids.add(order_id)
        for allocation in effective_rows:
            if (allocation.user_id is None and allocation.allocation_type in {"BUY", "SELL", "OPERATION"}
                    and not amounts[allocation.id] and not rates[allocation.id]):
                continue
            projected_rows.append((AllocationLine(
                allocation.id, allocation.order_id, allocation.user_id, allocation.role,
                allocation.allocation_type, rates[allocation.id], amounts[allocation.id],
            ), order))
    return _CommissionResult(projected_rows, entry_dates, pending_order_ids, unconfigured_order_ids, sale_dates)


def personal_commission_total(
    session: Session, *, user: CurrentUser,
    from_date: date | None = None, to_date: date | None = None,
) -> Decimal | None:
    """本人收益总额，复用整单分润与尾差口径，不装配报表明细。"""
    result = _commission_rows_and_bases(session, from_date=from_date, to_date=to_date, user=user, mine=True)
    if result.pending or result.unconfigured:
        return None
    return sum((allocation.allocation_amount for allocation, _ in result.rows if allocation.user_id == user.id), ZERO)


def commission_reconciliation(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, mine: bool = False, all_people: bool = False,
    user_id: int | None = None, order_id: int | None = None, limit: int | None = None,
    offset: int = 0, sort_desc: bool = True, team_id: int | None = None,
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
    if mine and user is not None:
        rows = [row for row in rows if row[0].user_id == user.id]
    if team_id is not None:
        members = team_member_ids(session, team_id)
        rows = [row for row in rows if row[0].user_id in members]

    # 报表中的历史分润仍属于原人员，即使其账号已停用也须能显示和筛选。
    # 人员选项在 user_id 筛选前收集，使切换人员后仍可选择同一范围内的其他人。
    person_ids = {allocation.user_id for allocation, _ in rows if allocation.user_id is not None}
    people = [
        {"user_id": person.id, "user_name": person.display_name or person.username, "is_active": person.is_active}
        for person in session.scalars(select(User).where(User.id.in_(person_ids)).order_by(User.id)).all()
    ] if person_ids else []
    person_names = {person["user_id"]: person["user_name"] for person in people}
    if user_id is not None:
        rows = [row for row in rows if row[0].user_id == user_id]

    order_grouped: dict[int, dict[str, Any]] = {}
    for allocation, order in rows:
        # 金额已按整单计算并分配尾差，待调整或未配置的行不纳入已确认合计。
        pending = order.id in result.pending
        unconfigured = order.id in result.unconfigured
        base = None if pending or unconfigured else allocation.allocation_amount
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

    order_groups = list(order_grouped.values())
    order_count = len(order_groups)
    total_profit_base = ZERO
    pending_count = unconfigured_count = 0
    person_totals: dict[int, dict[str, Any]] = {}
    for group in order_groups:
        if group["profit_base"] is not None:
            total_profit_base += group["profit_base"]
        pending_count += bool(group["needs_adjustment"])
        unconfigured_count += bool(group["allocation_unconfigured"])
        for detail in group["orders"]:
            person_id = detail["user_id"]
            if person_id is None or detail["profit_base"] is None:
                continue
            person = person_totals.setdefault(person_id, {
                "user_id": person_id,
                "user_name": detail["user_name"] or f"人员{person_id}",
                "profit_base": ZERO,
                "order_ids": set(),
            })
            person["profit_base"] += detail["profit_base"]
            person["order_ids"].add(group["order_id"])
    people_summary = [
        {"user_id": person["user_id"], "user_name": person["user_name"],
         "profit_base": person["profit_base"], "order_count": len(person["order_ids"])}
        for _, person in sorted(person_totals.items(), key=lambda entry: (-entry[1]["profit_base"], entry[0]))
    ]
    if limit is None:
        order_groups.sort(key=lambda group: group["order_id"])
    else:
        order_groups.sort(
            key=lambda group: (str(group["outbound_date"] or group["inventory_date"] or ""), group["order_id"]),
            reverse=sort_desc,
        )
        order_groups = order_groups[offset:offset + limit]
    return {
        "order_groups": order_groups,
        "people": people,
        "people_summary": people_summary,
        "pending_order_count": pending_count,
        "unconfigured_order_count": unconfigured_count,
        "total": {
            "order_count": order_count,
            "profit_base": total_profit_base,
        },
    }
