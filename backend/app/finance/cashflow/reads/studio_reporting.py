"""经营报表的工作室收支、资本流水及按经营日归期的工资。"""
from __future__ import annotations
from datetime import date
from decimal import Decimal

from sqlalchemy import Date, and_, case, cast, null, func, text, or_, select
from sqlalchemy.orm import Session, aliased

from app.core.money import ZERO
from app.core.security import CurrentUser
from app.domain.foundation import Pool
from app.domain.payroll import PayrollItem, PayrollPayment, PayrollStatement
from app.domain.enums import CashflowSourceType, Direction
from app.domain.trade_models.cashflow import Cashflow, REPORT_SPECIAL_SQL
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow_totals import StudioDailyTotal
from app.shared.cashflow_totals import totals_ready
from app.shared.scope import visible_pool_ids
from app.domain.users import User
from app.shared.business_period import FIRST_PAYROLL_KEY, accounting_start, payroll_calendar

from app.finance.shared.cashflow_filters import _apply_cashflow_filters

from .studio_scope import capital_category_filter, effective_studio_values, studio_operating_scope, studio_scope


def _studio_capital_rows(session: Session, *, occurred_from, occurred_to, user):
    original = aliased(Cashflow)
    reversal = Cashflow.source_type == CashflowSourceType.REVERSAL.value
    direction, amount = effective_studio_values()
    stmt = select(Cashflow.id, Cashflow.pool_id, Cashflow.flow_no.label("number"), Cashflow.occurred_on.label("day"),
                  direction.label("direction"), amount.label("amount")).outerjoin(
        original, and_(reversal, original.flow_no == Cashflow.source_id),
    ).outerjoin(Order, Order.id == Cashflow.order_id).where(
        studio_scope(), or_(and_(~reversal, capital_category_filter(Cashflow)),
                             and_(reversal, capital_category_filter(original))),
    )
    return _apply_cashflow_filters(stmt, session=session, occurred_from=occurred_from,
                                   occurred_to=occurred_to, user=user).subquery()


def studio_capital_by_date(session: Session, *, occurred_from, occurred_to, user):
    rows = _studio_capital_rows(session, occurred_from=occurred_from, occurred_to=occurred_to, user=user).c
    return session.execute(select(rows.day, rows.direction, func.sum(rows.amount)).group_by(rows.day, rows.direction))


def withdrawal_totals(session: Session, pool_id: int, *, today: date, exclude_flow_id: int | None) -> tuple[Decimal, Decimal]:
    """全工作室累计已提和所选账户预登记的未来支出。未来冲销尚未释放额度。"""
    rows = _studio_capital_rows(session, occurred_from=None, occurred_to=None, user=None).c
    reserved = and_(rows.pool_id == pool_id, rows.day > today)
    stmt = select(func.sum(rows.amount), func.sum(rows.amount).filter(reserved)).where(
        rows.direction == Direction.OUT.value, or_(rows.day <= today, rows.amount > 0),
    )
    if exclude_flow_id is not None:
        stmt = stmt.where(rows.id != exclude_flow_id)
    total, future = session.execute(stmt).one()
    return total or Decimal(0), future or Decimal(0)


def studio_capital_details(session: Session, *, occurred_from, occurred_to, user, direction):
    rows = _studio_capital_rows(session, occurred_from=occurred_from, occurred_to=occurred_to, user=user).c
    stmt = (select(rows.id, rows.number, rows.day, rows.amount, rows.pool_id, Pool.name.label("pool_name"))
            .join(Pool, Pool.id == rows.pool_id).order_by(rows.day.desc(), rows.id.desc()))
    stmt = stmt.add_columns(rows.direction) if direction is None else stmt.where(rows.direction == direction)
    return session.execute(stmt).mappings().all()


def _operating_rows(session, occurred_from, occurred_to, user, detail_direction=None, *,
                    exclude_flow_id=None, payroll_only=False):
    """经营报表共用归期。按工资单关联发放和扣款，冲销沿用原笔归期。"""
    calendar = payroll_calendar(session)
    original = aliased(Cashflow)
    payment_fields = (PayrollPayment.statement_id, PayrollPayment.id.label("payment_id"), PayrollPayment.voided_at)
    payroll = select(PayrollPayment.cashflow_id.label("flow_id"), *payment_fields).union_all(
        select(PayrollPayment.deduction_cashflow_id, *payment_fields)
        .where(PayrollPayment.deduction_cashflow_id.is_not(None))
    ).subquery()
    direction, amount = effective_studio_values()
    period = PayrollStatement.month
    actual = Cashflow.occurred_on
    paid = case((period.is_not(None), func.coalesce(original.occurred_on, actual)), else_=actual)
    if payroll_only:
        # 旧凭证未关联发放单时，逐笔按实际日期展示，负数流水 ID 与发放 ID 分开。
        name = func.coalesce(func.nullif(PayrollStatement.snapshot["user_name"].as_string(), ""),
                             func.nullif(User.display_name, ""), User.username)
        # 此分支已限定工资凭证，旧发放关联即使缺少来源标记也沿用原笔分类。
        refund = func.coalesce(original.category, Cashflow.category) == "工资扣款退回"
        direction = case((refund, Direction.IN.value), else_=direction)
        amount = case((refund, -amount), else_=amount)
        stmt = select(paid.label("paid_on"), period.label("period_start"),
                      func.coalesce(payroll.c.payment_id, -Cashflow.id).label("payment_id"),
                      PayrollStatement.user_id.label("employee_id"), name.label("employee_name"),
                      direction.label("direction"), amount.label("amount")).where(
            or_(payroll.c.payment_id.is_not(None), func.coalesce(original.entry_source, Cashflow.entry_source) == "PAYROLL"),
            payroll.c.voided_at.is_(None),
        )
    elif detail_direction is None:
        stmt = select(paid, period, direction, func.sum(amount)).group_by(paid, period, direction)
    else:
        stmt = select(paid, period, Cashflow.id.label("id"), Cashflow.flow_no.label("number"),
                      Cashflow.pool_id, Pool.name.label("pool_name"), Cashflow.category.label("source"),
                      amount.label("amount")).where(direction == detail_direction)
    stmt = (stmt.select_from(Cashflow)
            .outerjoin(Order, Order.id == Cashflow.order_id)
            .outerjoin(original, and_(Cashflow.source_type == CashflowSourceType.REVERSAL.value,
                                      original.flow_no == Cashflow.source_id,
                                      original.team_id.is_not_distinct_from(Cashflow.team_id)))
            .outerjoin(payroll, payroll.c.flow_id == func.coalesce(original.id, Cashflow.id))
            .outerjoin(PayrollStatement, PayrollStatement.id == payroll.c.statement_id)
            .where(studio_operating_scope(include_payroll=payroll_only)))
    if not payroll_only:
        stmt = stmt.where(payroll.c.payment_id.is_(None))
    if exclude_flow_id is not None:
        stmt = stmt.where(Cashflow.id != exclude_flow_id)
    if detail_direction is not None:
        stmt = stmt.join(Pool, Pool.id == Cashflow.pool_id)
    if payroll_only:
        stmt = stmt.outerjoin(User, User.id == PayrollStatement.user_id)
    stmt = _apply_cashflow_filters(stmt, session=session, user=user)
    # 先按期次起点筛出可能命中的工资，再按经营日裁剪任意日区间。
    if occurred_from is not None:
        stmt = stmt.where(or_(period >= calendar(occurred_from)[0], and_(period.is_(None), actual >= occurred_from)))
    if occurred_to is not None:
        upper = func.coalesce(period, actual) <= occurred_to
        # 首期旧键可能晚于实际核算起日，保留候选后按快照区间精确裁剪。
        if payroll_only and occurred_to < FIRST_PAYROLL_KEY:
            upper = or_(upper, period == FIRST_PAYROLL_KEY)
        stmt = stmt.where(upper)
    if payroll_only and totals_ready(session, studio=True):
        # 发放关联历史无标记流水时保留原查询。冲销可能只在原笔标记工资。
        stmt = stmt.where(or_(Cashflow.entry_source == "PAYROLL",
                              Cashflow.source_type == CashflowSourceType.REVERSAL.value))
    elif (not payroll_only and detail_direction is None and exclude_flow_id is None
          and totals_ready(session, studio=True)):
        daily = StudioDailyTotal
        ordinary = (select(daily.day, cast(null(), Date), daily.direction, func.sum(daily.amount))
                    .where(daily.entries > 0).group_by(daily.day, daily.direction))
        pools = visible_pool_ids(user)
        if pools is not None:
            ordinary = ordinary.where(daily.pool_id.in_(pools))
        if occurred_from is not None:
            ordinary = ordinary.where(daily.day >= occurred_from)
        if occurred_to is not None:
            ordinary = ordinary.where(daily.day <= occurred_to)
        special = or_(Cashflow.entry_source == "PAYROLL", Cashflow.source_type == CashflowSourceType.REVERSAL.value)
        stmt = stmt.where(special, text(REPORT_SPECIAL_SQL)).union_all(ordinary)
    bounds = {}
    for row in session.execute(stmt):
        day, start = row[:2]
        if start is not None:
            if start not in bounds:
                bounds[start] = accounting_start(session, start), calendar(start)[1]
            first, last = bounds[start]
            day = min(max(day, first), last)
        if (occurred_from is None or day >= occurred_from) and (occurred_to is None or day <= occurred_to):
            yield day, bounds.get(start), row


def studio_payroll_payments(session, *, occurred_from, occurred_to, user):
    """按发放合并工资支出及扣款。与经营损益共用可见账户、有效金额及经营日。"""
    payments = {}
    for day, bounds, row in _operating_rows(session, occurred_from, occurred_to, user, payroll_only=True):
        start, end = bounds or (None, None)
        payment = payments.setdefault(row.payment_id, {
            "id": row.payment_id, "employee_id": row.employee_id,
            "employee_name": row.employee_name or ("未关联工资单" if row.employee_id is None else f"员工 {row.employee_id}"),
            "period_start": start, "period_end": end, "paid_on": row.paid_on, "recognized_on": day,
            "gross": ZERO, "deduction": ZERO,
        })
        field = "gross" if row.direction == Direction.OUT.value else "deduction"
        payment[field] += row.amount
    return [dict(payment, net=payment["gross"] - payment["deduction"]) for payment in payments.values()
            if payment["gross"] or payment["deduction"]]


def _manual_costs(session, start, end):
    """历史项目取工资期次日期，按日汇总，扣款抵减工资费用。"""
    day = func.coalesce(PayrollItem.recognized_on, PayrollStatement.month)
    amount = case((PayrollItem.kind == "BONUS", PayrollItem.amount), else_=-PayrollItem.amount)
    stmt = (select(day, func.sum(amount)).select_from(PayrollStatement)
            .join(PayrollItem, PayrollItem.statement_id == PayrollStatement.id)
            .where(PayrollItem.deleted_at.is_(None)).group_by(day))
    if start:
        stmt = stmt.where(day >= start)
    if end:
        stmt = stmt.where(day <= end)
    return dict(session.execute(stmt).all())


def studio_operating_details(session, *, occurred_from, occurred_to, user, direction):
    rows = [dict(day=day, id=row.id, number=row.number, pool_id=row.pool_id, pool_name=row.pool_name,
                 source=row.source, amount=row.amount)
            for day, _, row in _operating_rows(session, occurred_from, occurred_to, user, direction)]
    if direction == Direction.OUT.value:
        rows.extend(dict(id=-day.toordinal(), number="工资项目", day=day, source="工资项目", amount=amount)
                    for day, amount in _manual_costs(session, occurred_from, occurred_to).items() if amount)
    return sorted(rows, key=lambda row: (row["day"], row["id"]), reverse=True)


def studio_totals_by_date(
    session: Session, *, occurred_from: date | None = None,
    occurred_to: date | None = None, user: CurrentUser | None = None, exclude_flow_id: int | None = None,
) -> dict[date, tuple[Decimal, Decimal]]:
    """工资项目按核算日汇总，发放及关联流水仅进入资金账。"""
    totals: dict[date, tuple[Decimal, Decimal]] = {}
    for day, _, row in _operating_rows(session, occurred_from, occurred_to, user, exclude_flow_id=exclude_flow_id):
        kind, value = row[2:]
        income, expense = totals.get(day, (Decimal("0.00"), Decimal("0.00")))
        if kind == Direction.IN.value:
            income += value
        elif kind == Direction.OUT.value:
            expense += value
        totals[day] = (income, expense)
    for day, amount in _manual_costs(session, occurred_from, occurred_to).items():
        income, expense = totals.get(day, (ZERO, ZERO))
        totals[day] = (income, expense + amount)
    return totals
