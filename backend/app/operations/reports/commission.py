"""分润对账：订单汇总与人员分润明细。"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any
from app.core.security import CurrentUser
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.users import User

from app.core.errors import PermissionDenied
from app.core.money import to_money_or_zero
from app.business.profit_allocation.rule_distribution import distribution_for_rule
from app.business.profit_allocation.terms import company_rate_for_order
from app.business.profit_allocation.rules import rules_for_orders
from app.shared.orders.order_sale import recognized_sale_date_expression, order_sale_dates
from app.shared.orders.profit_allocation import allocation_block_reasons
from app.shared.scope import team_member_ids
from .._shared import (
    ZERO,
    _apply_order_scope,
    _validate_date_range,
    cashflow_totals_by_order,
    profit_report_filters,
)


@dataclass(frozen=True)
class _CommissionResult:
    rows: list[tuple[OrderProfitAllocation, Order]]
    bases: dict[int, Decimal]
    pending: set[int]
    unconfigured: set[int]
    sale_dates: dict[int, date]


def _commission_rows_and_bases(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, mine: bool = False, all_people: bool = False, order_id: int | None = None,
) -> _CommissionResult:
    _validate_date_range(from_date, to_date)
    personal_scope = mine and user is not None
    order_scope = None if all_people or personal_scope else user
    sale_date = recognized_sale_date_expression()
    stmt = (
        select(OrderProfitAllocation, Order)
        .join(Order, Order.id == OrderProfitAllocation.order_id)
        .where(*profit_report_filters(sale_date, from_date, to_date))
    )
    if order_id is not None:
        stmt = stmt.where(Order.id == order_id)
    if personal_scope:
        # 只允许查看本人有分润的订单；先取整单分配行统一处理尾差，输出时仍仅保留本人。
        stmt = stmt.where(Order.id.in_(
            select(OrderProfitAllocation.order_id).where(OrderProfitAllocation.user_id == user.id)
        ))
    rows = session.execute(
        _apply_order_scope(stmt, order_scope, session)
    ).all()
    reasons = allocation_block_reasons(session, list({order.id: order for _, order in rows}.values()))
    rows = [(allocation, order) for allocation, order in rows if reasons[order.id] is None]
    # 利润 = 该订单所有收入 − 所有支出（2026-11-05 用户裁决）。
    # 走报表唯一取数口，与分润弹窗同源：收入含返点，支出含非现金回收成本；
    # 不再由 SELL/BUY 事件单独推导，也不按「是否生成流水」排除有资金走向的事实。
    per_order_profit: dict[int, Decimal] = defaultdict(lambda: ZERO)
    scoped_order_ids = {order.id for _, order in rows}
    if scoped_order_ids:
        for order_id, (income, expense, _buy) in cashflow_totals_by_order(
            session, order_ids=scoped_order_ids
        ).items():
            per_order_profit[order_id] = to_money_or_zero(income - expense)

    allocations_by_order: dict[int, list[OrderProfitAllocation]] = defaultdict(list)
    for allocation, order in rows:
        allocations_by_order[order.id].append(allocation)
    orders = {order.id: order for _, order in rows}
    sale_dates = order_sale_dates(session, orders)
    rules = rules_for_orders(session, orders.values(), sale_dates=sale_dates, profits=per_order_profit)
    projected_rows = []
    base_by_allocation = {}
    pending_order_ids: set[int] = set()
    unconfigured_order_ids: set[int] = set()
    for order_id, allocations in allocations_by_order.items():
        order = orders[order_id]
        profit = per_order_profit[order_id]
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
            # 独立的瞬态对象避免对持久化的历史配置造成隐式写入。
            projected_rows.append((OrderProfitAllocation(id=allocation.id, order_id=allocation.order_id, user_id=allocation.user_id, role=allocation.role, allocation_type=allocation.allocation_type, allocation_rate=rates[allocation.id], allocation_amount=amounts[allocation.id]), order))
        base_by_allocation.update(amounts)
    return _CommissionResult(projected_rows, base_by_allocation, pending_order_ids, unconfigured_order_ids, sale_dates)


def personal_commission_total(
    session: Session, *, user: CurrentUser,
    from_date: date | None = None, to_date: date | None = None,
) -> Decimal | None:
    """本人收益总额，复用整单分润与尾差口径，不装配报表明细。"""
    result = _commission_rows_and_bases(session, from_date=from_date, to_date=to_date, user=user, mine=True)
    if result.pending or result.unconfigured:
        return None
    return sum((result.bases[allocation.id] for allocation, _ in result.rows if allocation.user_id == user.id), ZERO)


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
    account_ids = {order.account_id for _, order in rows if order.account_id is not None}
    accounts = {
        account.id: account
        for account in session.scalars(select(Account).where(Account.id.in_(account_ids))).all()
    } if account_ids else {}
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
        account = accounts.get(order.account_id)
        # 分润支持「按比例」与「按金额」两种录入口径：填了金额就直接作为应付基数，
        # 否则按 利润 × 比例 计算。二者由录入校验保证不会同时出现。
        # 判据必须是 `!= 0` 而非 `> 0`：亏损单的金额本身就是负数（填 -300 表示分担 300 亏损），
        # 用 `> 0` 会把负数误判成「没填金额」而回退到比例，亏损分润就算错。
        pending = order.id in result.pending
        unconfigured = order.id in result.unconfigured
        base = None if pending or unconfigured else result.bases[allocation.id]
        detail = {
            "user_id": allocation.user_id,
            "user_name": ("公司" if allocation.allocation_type in {None, "COMPANY"} else "未配置人员")
            if allocation.user_id is None else person_names.get(allocation.user_id),
            "order_no": order.order_no,
            "order_id": order.id,
            "inventory_date": account.inventory_entry_at.date() if account else None,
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

    order_groups = [
        order_grouped[order_id]
        for order_id in sorted(order_grouped)
    ]
    total_profit_base = sum(
        (group["profit_base"] for group in order_groups if group["profit_base"] is not None),
        ZERO,
    )
    order_count = len(order_groups)
    person_totals: dict[int, dict[str, Any]] = {}
    for group in order_groups:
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
    pending_count = sum(bool(group["needs_adjustment"]) for group in order_groups)
    unconfigured_count = sum(bool(group["allocation_unconfigured"]) for group in order_groups)
    if limit is not None:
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


# --------------------------------------------------------------------- 业务损益
