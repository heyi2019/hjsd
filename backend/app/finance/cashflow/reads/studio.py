"""工作室收支面板：明细与已入账汇总的服务端口径单点。"""
from __future__ import annotations
from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from typing import Any
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session, aliased
from app.core.security import CurrentUser
from app.domain.foundation import Pool
from app.domain.payroll import PayrollPayment, PayrollStatement
from app.finance.payroll.periods import payroll_calendar
from app.domain.enums import (
    AccountingAttribute, CashflowLedgerType, CashflowSourceType, Direction,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.finance.attributes import (
    MANUAL_EXCLUDED_CATEGORIES, STUDIO_EXPENSE_ATTRIBUTE, STUDIO_INCOME_ATTRIBUTE,
)
from app.shared.scope import visible_pool_ids
from ._shared import _apply_cashflow_filters
from .page import cashflow_page

def _studio_scope() -> Any:
    """工作室运营账簿的顶层条件。

    纳入两类流水（净额均为「工作室运营收支」）：
    - 手工登记：direction 与核算属性必须配对（OUT+运营支出 / IN+回收收入）；
    - 工作室流水的冲销：核算属性为 REVERSAL、账簿随原流水继承为 STUDIO，
      direction 与原流水相反。汇总时按反向方向做带符号汇总，使冲销抵消原流水。
    """
    manual = and_(
        Cashflow.source_type == CashflowSourceType.MANUAL.value,
        or_(
            and_(
                Cashflow.direction == Direction.OUT.value,
                Cashflow.accounting_attribute == STUDIO_EXPENSE_ATTRIBUTE,
            ),
            and_(
                Cashflow.direction == Direction.IN.value,
                Cashflow.accounting_attribute == STUDIO_INCOME_ATTRIBUTE,
            ),
        ),
    )
    # 冲销流水：REVERSAL 属性 + REVERSAL 来源；账簿随原流水继承为 STUDIO。
    # 冲销写入已下线，本谓词保留以兼容历史 REVERSAL 流水。
    reversal = and_(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        Cashflow.accounting_attribute == AccountingAttribute.REVERSAL.value,
    )
    return and_(
        Cashflow.ledger_type == CashflowLedgerType.STUDIO.value,
        # 订单普通资金流水（挂 order_id 但无事件/押金/划转）属订单口径，不计入工作室收支。
        Cashflow.order_id.is_(None),
        or_(Cashflow.category.is_(None), Cashflow.category.notin_(MANUAL_EXCLUDED_CATEGORIES)),
        or_(manual, reversal),
    )


def _effective_studio_values():
    """Return the original direction and signed amount for a studio flow."""
    original = aliased(Cashflow)
    refund = and_(Cashflow.entry_source == "PAYROLL", Cashflow.category == "工资扣款退回",
                  Cashflow.source_type == CashflowSourceType.MANUAL.value)
    refund_reversal = and_(Cashflow.entry_source == "PAYROLL",
                           Cashflow.source_type == CashflowSourceType.REVERSAL.value,
                           select(original.id).where(original.flow_no == Cashflow.source_id,
                                                     original.category == "工资扣款退回").exists())
    direction = case(
        (or_(refund, refund_reversal), Direction.IN.value),
        (Cashflow.source_type == CashflowSourceType.REVERSAL.value,
         case((Cashflow.direction == Direction.OUT.value, Direction.IN.value), else_=Direction.OUT.value)),
        else_=Cashflow.direction,
    )
    amount = case(
        (refund, -Cashflow.amount),
        (refund_reversal, Cashflow.amount),
        (Cashflow.source_type == CashflowSourceType.REVERSAL.value, -Cashflow.amount),
        else_=Cashflow.amount,
    )
    return direction, amount


def _effective_studio_category():
    original = aliased(Cashflow)
    original_category = select(original.category).where(original.flow_no == Cashflow.source_id).scalar_subquery()
    return case((Cashflow.source_type == CashflowSourceType.REVERSAL.value,
                 func.coalesce(original_category, Cashflow.category)), else_=Cashflow.category)


def _capital_category_filter(flow):
    return or_(and_(flow.direction == Direction.IN.value, flow.category == "投资款"),
               and_(flow.direction == Direction.OUT.value, flow.category == "利润提取"))


def _studio_capital_rows(session: Session, *, occurred_from, occurred_to, user):
    original = aliased(Cashflow)
    reversal = Cashflow.source_type == CashflowSourceType.REVERSAL.value
    direction, amount = _effective_studio_values()
    stmt = select(Cashflow.id, Cashflow.pool_id, Cashflow.flow_no.label("number"), Cashflow.occurred_on.label("day"),
                  direction.label("direction"), amount.label("amount")).outerjoin(
        original, and_(reversal, original.flow_no == Cashflow.source_id),
    ).outerjoin(Order, Order.id == Cashflow.order_id).where(
        _studio_scope(), or_(and_(~reversal, _capital_category_filter(Cashflow)),
                             and_(reversal, _capital_category_filter(original))),
    )
    return _apply_cashflow_filters(stmt, session=session, occurred_from=occurred_from,
                                   occurred_to=occurred_to, user=user).subquery()


def studio_capital_by_date(session: Session, *, occurred_from, occurred_to, user):
    rows = _studio_capital_rows(session, occurred_from=occurred_from, occurred_to=occurred_to, user=user).c
    return session.execute(select(rows.day, rows.direction, func.sum(rows.amount)).group_by(rows.day, rows.direction))


def studio_capital_details(session: Session, *, occurred_from, occurred_to, user, direction):
    rows = _studio_capital_rows(session, occurred_from=occurred_from, occurred_to=occurred_to, user=user).c
    return session.execute(select(rows.id, rows.number, rows.day, rows.amount, rows.pool_id, Pool.name.label("pool_name"))
                           .join(Pool, Pool.id == rows.pool_id).where(rows.direction == direction)
                           .order_by(rows.day.desc(), rows.id.desc())).mappings().all()


def studio_capital_filter(flow):
    """工作室资本收支不参与损益，普通业务同名分类仍按原口径核算。"""
    return and_(flow.ledger_type == CashflowLedgerType.STUDIO.value, flow.order_id.is_(None),
                _capital_category_filter(flow))


def _studio_operating_scope(*, include_payroll=False):
    original = aliased(Cashflow)
    def excluded(flow):
        capital = studio_capital_filter(flow)
        return capital if include_payroll else or_(capital, flow.entry_source.is_not_distinct_from("PAYROLL"))

    distribution_reversal = and_(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        select(original.id).where(original.flow_no == Cashflow.source_id, excluded(original)).exists(),
    )
    return and_(_studio_scope(), ~excluded(Cashflow), ~distribution_reversal)


def _operating_rows(session, occurred_from, occurred_to, user, detail_direction=None):
    """经营报表共用归期。按工资单关联发放和扣款，冲销沿用原笔归期。"""
    calendar = payroll_calendar(session)
    original = aliased(Cashflow)
    payroll = select(PayrollPayment.cashflow_id.label("flow_id"), PayrollPayment.statement_id).union_all(
        select(PayrollPayment.deduction_cashflow_id, PayrollPayment.statement_id)
        .where(PayrollPayment.deduction_cashflow_id.is_not(None))
    ).subquery()
    direction, amount = _effective_studio_values()
    period = PayrollStatement.month
    actual = Cashflow.occurred_on
    paid = case((period.is_not(None), func.coalesce(original.occurred_on, actual)), else_=actual)
    if detail_direction is None:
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
            .where(_studio_operating_scope(include_payroll=True)))
    if detail_direction is not None:
        stmt = stmt.join(Pool, Pool.id == Cashflow.pool_id)
    stmt = _apply_cashflow_filters(stmt, session=session, user=user)
    # 先按期次起点筛出可能命中的工资，再按经营日裁剪任意日区间。
    if occurred_from is not None:
        stmt = stmt.where(or_(period >= calendar(occurred_from)[0], and_(period.is_(None), actual >= occurred_from)))
    if occurred_to is not None:
        stmt = stmt.where(func.coalesce(period, actual) <= occurred_to)
    bounds = {}
    for row in session.execute(stmt):
        day, start = row[:2]
        if start is not None:
            if start not in bounds:
                bounds[start] = calendar(start)[1]
            day = min(max(day, start), bounds[start])
        if (occurred_from is None or day >= occurred_from) and (occurred_to is None or day <= occurred_to):
            yield day, row


def studio_operating_details(session, *, occurred_from, occurred_to, user, direction):
    rows = [dict(day=day, id=row.id, number=row.number, pool_id=row.pool_id, pool_name=row.pool_name,
                 source=row.source, amount=row.amount)
            for day, row in _operating_rows(session, occurred_from, occurred_to, user, direction)]
    return sorted(rows, key=lambda row: (row["day"], row["id"]), reverse=True)


def studio_totals_by_date(
    session: Session, *, occurred_from: date | None = None,
    occurred_to: date | None = None, user: CurrentUser | None = None,
) -> dict[date, tuple[Decimal, Decimal]]:
    """按经营日汇总工作室收支，资金流水及核算收支仍用实付日。"""
    totals: dict[date, tuple[Decimal, Decimal]] = {}
    for day, row in _operating_rows(session, occurred_from, occurred_to, user):
        kind, value = row[2:]
        income, expense = totals.get(day, (Decimal("0.00"), Decimal("0.00")))
        if kind == Direction.IN.value:
            income += value
        elif kind == Direction.OUT.value:
            expense += value
        totals[day] = (income, expense)
    return totals


def studio_summary(
    session: Session,
    *,
    pool_ids: Iterable[int] | None = None,
    occurred_from: date | None = None,
    occurred_to: date | None = None,
    category: str | None = None,
    effective_direction: str | None = None,
    sort_desc: bool = True,
    limit: int = 200,
    offset: int = 0,
    user: CurrentUser | None = None,
) -> dict[str, Any]:
    """工作室收支面板：一次返回明细与已入账汇总。

    为什么单独一个函数：这面板原先在前端发两次 `/cashflows`（收入一次、支出一次），
    自己按 `source === "OTHER"` 过滤、再对当页 reduce 出收入/支出/净额。「哪些流水
    算工作室收支」是业务口径，散在组件里既会随属性调整而漂移，也吃 `limit` 截断。

    返回的 items 与 `list_cashflows` 同结构（含 source/form_extra），前端直接渲染。
    """
    selected_pool_ids = None
    if pool_ids is not None:
        selected_pool_ids = list(pool_ids)
        permitted_pools = visible_pool_ids(user)
        if permitted_pools is not None:
            permitted = set(permitted_pools)
            selected_pool_ids = [pool for pool in selected_pool_ids if pool in permitted]
        if not selected_pool_ids:
            # 选了池但一个都无权看：给空结果，而不是放宽成全部池。
            return {
                "items": [],
                "income": Decimal("0"),
                "expense": Decimal("0"),
                "net": Decimal("0"),
                "count": 0,
                "count_in": 0,
                "count_out": 0,
            }

    conditions = [_studio_operating_scope()]
    if category is not None:
        effective_category = _effective_studio_category() == category
        conditions.append(effective_category if effective_direction else or_(Cashflow.category == category, effective_category))
    direction, amount = _effective_studio_values()
    if effective_direction is not None:
        conditions.append(direction == effective_direction)
    return cashflow_page(
        session, sort_desc=sort_desc, limit=limit, offset=offset, conditions=conditions,
        sum_direction=direction, sum_amount=amount, pool_ids=selected_pool_ids,
        occurred_from=occurred_from, occurred_to=occurred_to, user=user,
    )
