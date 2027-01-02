"""资金账户余额投影：所有资金账户卡片与可用余额的唯一计算入口。"""
from __future__ import annotations
from collections.abc import Iterable
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import String, and_, case, func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import NotFound
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, Direction
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.account_daily import AccountDailyPart
from app.shared.orders.order_amounts import business_cashflow_filter
from app.shared.scope import visible_pool_ids

from .calibrations import covered_amount, covered_by_count, latest_calibration_query
from .deposit_amounts import deposit_totals_query


def account_totals_query(pool_ids, *, as_of: date, period_start: date | None = None, include_details: bool = False,
                         exclude_flow_id: int | None = None, trend_opening: bool = False,
                         ledger_columns=(), use_daily=False):
    """期初、期末校准与收支共用有效流水，期间只计累计校准额的变化。"""
    # 先按账户合并两个时点的实盘，避免每笔流水分别联接两份校准记录。
    details = (Pool.code, Pool.name, Pool.status, Pool.is_default, Pool.note) if include_details else ()
    accounts = select(Pool.id.label("pool_id"), *details)
    if pool_ids is not None:
        accounts = accounts.where(Pool.id.in_(pool_ids))
    cutoffs = [("closing_", as_of)]
    if period_start is not None:
        cutoffs.append(("opening_", period_start - timedelta(days=1)))
    for prefix, cutoff in cutoffs:
        latest = latest_calibration_query(pool_ids, cutoff).subquery()
        accounts = accounts.outerjoin(latest, latest.c.pool_id == Pool.id).add_columns(
            *(col.label(prefix + col.key) for col in latest.c if col.key != "pool_id")
        )
    scope = accounts.cte("balance_accounts")
    # 每笔流水只累加一次收支，再用少量分组行计算本期与划转其中项。
    eligible = (
        Cashflow.deleted_at.is_(None), Cashflow.occurred_on <= as_of, business_cashflow_filter(),
        Cashflow.id != exclude_flow_id if exclude_flow_id is not None else True,
    )
    dimensions = [
        Cashflow.pool_id,
        Cashflow.direction,
        (Cashflow.source_type == CashflowSourceType.TRANSFER.value).label("is_transfer"),
    ]
    daily = include_details and period_start is not None
    # 全账户先并行汇总每日流水，再用少量日额计算实盘覆盖，避免逐笔关联校准。
    by_day = pool_ids is None and (period_start is not None or trend_opening)
    if use_daily:
        if ledger_columns or exclude_flow_id is not None:
            raise ValueError("独立流水核对与排除单笔必须读取原流水")
        by_day = True
        part = AccountDailyPart
        keys = (part.pool_id, part.direction, part.is_transfer, part.day)
        query = select(*keys, func.sum(part.amount).label("amount")).where(part.day <= as_of)
        if pool_ids is not None:
            query = query.where(part.pool_id.in_(pool_ids))
        grouped = query.group_by(*keys).having(func.sum(part.entries) > 0).subquery()
    elif by_day:
        dimensions.append(Cashflow.occurred_on.label("day"))
        grouped = select(*dimensions, func.sum(Cashflow.amount).label("amount"), *ledger_columns).where(
            *eligible,
        ).group_by(*dimensions).subquery()
    else:
        if daily:
            dimensions.append(case((Cashflow.occurred_on >= period_start, Cashflow.occurred_on)).label("day"))
        elif period_start is not None:
            dimensions.append((Cashflow.occurred_on >= period_start).label("in_period"))
        grouped = (
            select(
                *dimensions, func.sum(Cashflow.amount).label("amount"), *ledger_columns,
                *(covered_amount(scope, prefix).label(prefix + "covered") for prefix, _ in cutoffs),
            ).select_from(scope).join(Cashflow, and_(Cashflow.pool_id == scope.c.pool_id, *eligible))
            .group_by(*dimensions).subquery()
        )

    def amount(direction: str, *, transfer: bool = False, period: bool = False):
        conditions = [grouped.c.direction == direction]
        if transfer:
            conditions.append(grouped.c.is_transfer)
        if period:
            conditions.append(grouped.c.day >= period_start if daily or by_day else grouped.c.in_period)
        return func.sum(grouped.c.amount).filter(*conditions)

    columns = []
    for direction, name, transfer_name in (
        (Direction.IN.value, "income", "transfer_in"),
        (Direction.OUT.value, "expense", "transfer_out"),
    ):
        columns.extend((amount(direction).label(name), amount(direction, transfer=True).label(transfer_name)))
        if period_start is not None:
            columns.extend((
                amount(direction, period=True).label(f"period_{name}"),
                amount(direction, transfer=True, period=True).label(f"transfer_period_{name}"),
            ))
    daily_columns = []
    if daily:
        daily_columns.append(func.json_agg(func.json_build_array(
            grouped.c.day, grouped.c.direction, grouped.c.amount.cast(String),
        )).filter(grouped.c.day >= period_start, ~grouped.c.is_transfer).label("daily"))
    covered = []
    for prefix, _ in cutoffs:
        if by_day:
            day = scope.c[prefix + "reconciled_on"]
            ids = scope.c[prefix + "calibration_flow_ids"]
            value = case((or_(grouped.c.day < day, and_(grouped.c.day == day, ids.is_(None))), grouped.c.amount))
        else:
            value = grouped.c[prefix + "covered"]
        signed = case((grouped.c.direction == Direction.IN.value, value), else_=-value)
        covered.append(func.sum(signed).label(prefix + "covered"))
    # 对账在原始流水上独立计算期初净额、笔数与收支，账户层只合并分组值。
    ledger = [func.sum(grouped.c[col.key]).label(col.key) for col in ledger_columns]
    totals_query = select(grouped.c.pool_id, *columns, *daily_columns, *covered, *ledger)
    if by_day:
        totals_query = totals_query.select_from(grouped).join(scope, scope.c.pool_id == grouped.c.pool_id)
    totals = totals_query.group_by(grouped.c.pool_id).subquery()

    def adjustment(prefix: str):
        net = func.coalesce(totals.c[prefix + "covered"], 0)
        if by_day:
            # 部分覆盖仅回查实盘当天，保留同日补录及确认计入的划转修复。
            day = scope.c[prefix + "reconciled_on"]
            ids = scope.c[prefix + "calibration_flow_ids"]
            signed = case((Cashflow.direction == Direction.IN.value, Cashflow.amount), else_=-Cashflow.amount)
            partial = select(func.sum(signed)).where(
                *eligible, Cashflow.pool_id == scope.c.pool_id, Cashflow.occurred_on == day,
                covered_by_count(day, ids),
            ).correlate(scope).scalar_subquery()
            net += case((ids.is_not(None), func.coalesce(partial, 0)), else_=0)
        return func.coalesce(scope.c[prefix + "statement_balance"], 0) - net

    closing = adjustment("closing_")
    stmt = select(
        scope.c.pool_id, closing.label("adjustment"),
        *(func.coalesce(totals.c[col.key], 0).label(col.key) for col in columns),
        *(scope.c[col.key] for col in details),
        *(totals.c[col.key] for col in ledger),
    ).outerjoin(totals, scope.c.pool_id == totals.c.pool_id)
    if daily:
        stmt = stmt.add_columns(totals.c.daily)
    if period_start is not None:
        opening = adjustment("opening_")
        stmt = stmt.add_columns(opening.label("opening_adjustment"), (closing - opening).label("period_adjustment"))
    return stmt


def pool_balance_from_row(row: Any) -> dict[str, Any]:
    """账户列表与资金总览共用同一余额口径。押金占用已计支出，不再扣减。"""
    income = to_money(row.income or 0)
    expense = to_money(row.expense or 0)
    adjustment = to_money(row.adjustment or 0)
    balance = income - expense + adjustment
    return {
        "pool_id": row.id,
        "pool_code": row.code,
        "pool_name": row.name,
        "income": income,
        "expense": expense,
        "transfer_in": to_money(row.transfer_in or 0),
        "transfer_out": to_money(row.transfer_out or 0),
        "adjustment": adjustment,
        "deposit_held": to_money(row.held or 0),
        "available": balance,
    }


def _balance_rows(session: Session, visible_ids: list[int] | None, *, exclude_flow_id: int | None = None):
    # account_totals_query 从账户表出发，零流水账户也有一行。
    if visible_ids == []:
        return []
    cutoff = date.today()
    flows = account_totals_query(visible_ids, as_of=cutoff, exclude_flow_id=exclude_flow_id).subquery()
    deposits = deposit_totals_query(visible_ids, as_of=cutoff).subquery()
    stmt = (
        select(Pool.id, Pool.code, Pool.name, flows.c.income, flows.c.expense,
               flows.c.transfer_in, flows.c.transfer_out, flows.c.adjustment, deposits.c.held)
        .join(flows, flows.c.pool_id == Pool.id)
        .outerjoin(deposits, deposits.c.pool_id == Pool.id)
        .order_by(Pool.id)
    )
    return session.execute(stmt)


def withdrawal_balance(session: Session, pool_id: int, *, exclude_flow_id: int | None) -> Decimal:
    """编辑时在收支和实盘覆盖额中同时排除原流水，不能直接将原金额加回余额。"""
    row = _balance_rows(session, [pool_id], exclude_flow_id=exclude_flow_id).one()
    return pool_balance_from_row(row)["available"]


def pool_balances(
    session: Session, pool_ids: Iterable[int], user: CurrentUser | None = None
) -> dict[int, dict[str, Any]]:
    """批量聚合资金账户余额，避免逐池查询。"""
    ids = list(dict.fromkeys(pool_ids))
    if not ids:
        return {}
    visible_ids = [pool_id for pool_id in ids if user is None or user.can_see_pool(pool_id)]
    rows = {row.id: row for row in _balance_rows(session, visible_ids)}

    result: dict[int, dict[str, Any]] = {}
    for pool_id in ids:
        row = rows.get(pool_id)
        if row is None:
            raise NotFound(f"资金账户 {pool_id} 不存在", details={"pool_id": pool_id})
        result[pool_id] = pool_balance_from_row(row)
    return result


def pool_balance(
    session: Session, pool_id: int, user: CurrentUser | None = None
) -> dict[str, Any]:
    """返回单个资金账户余额投影。"""
    return pool_balances(session, [pool_id], user=user)[pool_id]


def pool_balance_summary(
    session: Session, user: CurrentUser | None = None
) -> tuple[list[dict[str, Any]], dict[str, Decimal]]:
    """返回当前用户可见资金账户及服务端汇总。"""
    items = [pool_balance_from_row(row) for row in _balance_rows(session, visible_pool_ids(user))]
    zero = Decimal("0.00")
    totals = {
        "available": sum((item["available"] for item in items), zero),
        "deposit_held": sum((item["deposit_held"] for item in items), zero),
    }
    return items, totals


__all__ = ["pool_balances", "pool_balance", "pool_balance_summary"]
