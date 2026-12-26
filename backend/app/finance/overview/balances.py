"""资金账户余额投影：所有资金账户卡片与可用余额的唯一计算入口。"""
from __future__ import annotations

from collections.abc import Iterable
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import String, and_, any_, case, cast, func, select, true
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from app.core.errors import NotFound
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, Direction, ReconciliationStatus
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import CalibrationCorrection, Cashflow, Reconciliation
from app.domain.trade_models.deposit_rebate import Deposit
from app.shared.orders.order_amounts import business_cashflow_filter
from app.shared.scope import visible_pool_ids


def _pool_filter(column, pool_ids):
    return true() if pool_ids is None else column.in_(pool_ids)


def latest_calibration_query(pool_ids, cutoff: date, *, daily_since: date | None = None):
    """每账户取截止日最后一次实盘；走势按日取末次实盘。两者均采用最新更正。"""
    corrected = select(CalibrationCorrection.statement_balance).where(
        CalibrationCorrection.reconciliation_id == Reconciliation.id
    ).order_by(CalibrationCorrection.id.desc()).limit(1).correlate(Reconciliation).scalar_subquery()
    keys = [Reconciliation.pool_id]
    query = (
        select(Reconciliation.pool_id, Reconciliation.reconciled_on,
               func.coalesce(corrected, Reconciliation.statement_balance).label("statement_balance"),
               Reconciliation.calibration_flow_ids)
        .where(_pool_filter(Reconciliation.pool_id, pool_ids), Reconciliation.adjust_balance.is_(True),
               Reconciliation.status == ReconciliationStatus.RESOLVED.value,
               Reconciliation.reconciled_on <= cutoff)
    )
    if daily_since is not None:
        keys.append(Reconciliation.reconciled_on)
        query = query.where(Reconciliation.reconciled_on >= daily_since)
    return query.ext(distinct_on(*keys)).order_by(
        Reconciliation.pool_id, Reconciliation.reconciled_on.desc(), Reconciliation.id.desc(),
    )


COUNTED_TRANSFER_REPAIR = "TRANSFER_REPAIR_COUNTED"


def covered_by_count(day, ids, *, flow=Cashflow):
    """实盘覆盖的同日补录按经办确认计入，不回写对账时保存的原始编号。"""
    counted_repair = and_(
        flow.source_type == CashflowSourceType.TRANSFER.value,
        flow.entry_source.is_not_distinct_from(COUNTED_TRANSFER_REPAIR),
    )
    return (flow.occurred_on < day) | (
        (flow.occurred_on == day)
        & (ids.is_(None) | counted_repair | (flow.id == any_(ids)))
    )


def _covered_amount(accounts, prefix: str):
    """汇总校准覆盖的流水，同日流水按保存的 ID 范围纳入。"""
    day = accounts.c[prefix + "reconciled_on"]
    ids = accounts.c[prefix + "calibration_flow_ids"]
    return func.sum(Cashflow.amount).filter(covered_by_count(day, ids))


def account_totals_query(pool_ids, *, as_of: date, period_start: date | None = None, include_details: bool = False):
    """期初、期末校准与收支共用有效流水，期间只计累计校准额的变化。"""
    # 先按账户合并两个时点的实盘，避免每笔流水分别联接两份校准记录。
    details = (Pool.code, Pool.name, Pool.status, Pool.is_default, Pool.note) if include_details else ()
    accounts = select(Pool.id.label("pool_id"), *details).where(_pool_filter(Pool.id, pool_ids))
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
    dimensions = [
        scope.c.pool_id,
        Cashflow.direction,
        (Cashflow.source_type == CashflowSourceType.TRANSFER.value).label("is_transfer"),
    ]
    if period_start is not None:
        dimensions.append((Cashflow.occurred_on >= period_start).label("in_period"))
    grouped = (
        select(
            *dimensions,
            func.sum(Cashflow.amount).label("amount"),
            *(_covered_amount(scope, prefix).label(prefix + "covered") for prefix, _ in cutoffs),
        )
        .select_from(scope)
        .join(Cashflow, and_(
            Cashflow.pool_id == scope.c.pool_id, Cashflow.deleted_at.is_(None),
            Cashflow.occurred_on <= as_of, business_cashflow_filter(),
        ))
        .group_by(*dimensions)
        .subquery()
    )

    def amount(direction: str, *, transfer: bool = False, period: bool = False):
        conditions = [grouped.c.direction == direction]
        if transfer:
            conditions.append(grouped.c.is_transfer)
        if period:
            conditions.append(grouped.c.in_period)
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
    covered = []
    for prefix, _ in cutoffs:
        value = grouped.c[prefix + "covered"]
        signed = case((grouped.c.direction == Direction.IN.value, value), else_=-value)
        covered.append(func.sum(signed).label(value.key))
    totals = select(grouped.c.pool_id, *columns, *covered).group_by(grouped.c.pool_id).subquery()

    def adjustment(prefix: str):
        return func.coalesce(scope.c[prefix + "statement_balance"], 0) - func.coalesce(
            totals.c[prefix + "covered"], 0,
        )

    closing = adjustment("closing_")
    stmt = select(
        scope.c.pool_id, closing.label("adjustment"),
        *(func.coalesce(totals.c[col.key], 0).label(col.key) for col in columns),
        *(scope.c[col.key] for col in details),
    ).outerjoin(totals, scope.c.pool_id == totals.c.pool_id)
    if period_start is not None:
        opening = adjustment("opening_")
        stmt = stmt.add_columns(opening.label("opening_adjustment"), (closing - opening).label("period_adjustment"))
    return stmt


def deposit_amounts_query(
    pool_ids, *, as_of: date | None = None, breakdown: bool = False,
    ledger_types: tuple[str, ...] | None = None,
):
    """按实缴及后续动作的业务日期，汇总截止日仍在押的金额。"""
    cutoff = as_of or date.today()
    returned = and_(Cashflow.direction == Direction.IN.value,
                    Cashflow.category.in_(("DEPOSIT_RELEASE", "DEPOSIT_CANCEL")))
    lost = and_(Cashflow.direction == Direction.OUT.value, Cashflow.category != "DEPOSIT_HOLD")
    future_amount = case((Cashflow.occurred_on > cutoff, Cashflow.amount), else_=0)

    # 主表累计额含已登记的未来动作。逐笔加回未来退回和损失，保留缺少明细的历史余额。
    # 某类动作完全没有逐笔凭证时，采用主表留存的该类业务日期。
    future_returns = func.coalesce(func.sum(future_amount).filter(returned),
                                   case((Deposit.released_on > cutoff, Deposit.returned_amount), else_=0))
    future_losses = func.coalesce(func.sum(future_amount).filter(lost),
                                  case((Deposit.lost_on > cutoff, Deposit.lost_amount), else_=0))
    outstanding = Deposit.paid_amount - Deposit.returned_amount - Deposit.lost_amount + future_returns + future_losses
    per_deposit = (
        select(Deposit.id, Deposit.pool_id, outstanding.label("held"))
        .outerjoin(Cashflow, and_(
            Cashflow.source_type == CashflowSourceType.DEPOSIT.value,
            Cashflow.source_id == cast(Deposit.id, String),
            Cashflow.pool_id == Deposit.pool_id, Cashflow.deleted_at.is_(None),
        ))
        .where(Deposit.paid_on <= cutoff)
        .group_by(Deposit.id)
    )
    if breakdown:
        per_deposit = per_deposit.add_columns(
            Deposit.paid_amount.label("paid"),
            (Deposit.returned_amount - future_returns).label("returned"),
            (Deposit.lost_amount - future_losses).label("lost"),
        )
    if pool_ids is not None:
        per_deposit = per_deposit.where(Deposit.pool_id.in_(pool_ids))
    if ledger_types is not None:
        # 在按账户汇总前过滤原始押金，外层不再引入押金表。
        per_deposit = per_deposit.where(Deposit.ledger_type.in_(ledger_types))
    return per_deposit


def deposit_totals_query(pool_ids, *, as_of: date | None = None, breakdown: bool = False, ledger_types=None):
    deposits = deposit_amounts_query(pool_ids, as_of=as_of, breakdown=breakdown, ledger_types=ledger_types).subquery()
    columns = [deposits.c.pool_id, func.sum(deposits.c.held).label("held")]
    if breakdown:
        columns.extend(func.sum(deposits.c[key]).label(key) for key in ("paid", "returned", "lost"))
    return select(*columns).group_by(deposits.c.pool_id)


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
        "cash_balance": balance,
        "deposit_held": to_money(row.held or 0),
        "available": balance,
    }


def _balance_rows(session: Session, visible_ids: list[int] | None):
    # account_totals_query 从账户表出发，零流水账户也有一行。
    if visible_ids == []:
        return []
    cutoff = date.today()
    flows = account_totals_query(visible_ids, as_of=cutoff).subquery()
    deposits = deposit_totals_query(visible_ids, as_of=cutoff).subquery()
    stmt = (
        select(Pool.id, Pool.code, Pool.name, flows.c.income, flows.c.expense,
               flows.c.transfer_in, flows.c.transfer_out, flows.c.adjustment, deposits.c.held)
        .join(flows, flows.c.pool_id == Pool.id)
        .outerjoin(deposits, deposits.c.pool_id == Pool.id)
        .order_by(Pool.id)
    )
    return session.execute(stmt)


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
        "pool_count": len(items),
        "cash_balance": sum((item["cash_balance"] for item in items), zero),
        "available": sum((item["available"] for item in items), zero),
        "deposit_held": sum((item["deposit_held"] for item in items), zero),
    }
    return items, totals


__all__ = ["pool_balances", "pool_balance", "pool_balance_summary"]
