"""资金账户余额投影：所有资金账户卡片与可用余额的唯一计算入口。"""
from __future__ import annotations

from collections.abc import Iterable
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import String, and_, any_, case, cast, func, select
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


def cashflow_totals_query(pool_ids, *, as_of: date | None = None, period_start: date | None = None):
    """按账户聚合业务流水；余额与总览共用此查询口径。"""
    def amount(direction: str, source: str | None = None, *, since: date | None = None):
        condition = Cashflow.direction == direction
        if since is not None:
            condition = condition & (Cashflow.occurred_on >= since)
        if source is not None:
            condition = condition & (Cashflow.source_type == source)
        return func.coalesce(func.sum(case((condition, Cashflow.amount), else_=0)), 0)

    period_columns = []
    if period_start is not None:
        # 同一组有效流水按发生日切出本期，划转为其中项。
        for direction, name in ((Direction.IN.value, "income"), (Direction.OUT.value, "expense")):
            for source, prefix in ((None, "period"), (CashflowSourceType.TRANSFER.value, "transfer_period")):
                period_columns.append(
                    amount(direction, source, since=period_start).label(f"{prefix}_{name}")
                )
    return (
        select(
            Cashflow.pool_id.label("pool_id"),
            *period_columns,
            amount(Direction.IN.value).label("income"),
            amount(Direction.OUT.value).label("expense"),
            amount(Direction.IN.value, CashflowSourceType.TRANSFER.value).label("transfer_in"),
            amount(Direction.OUT.value, CashflowSourceType.TRANSFER.value).label("transfer_out"),
        )
        .where(Cashflow.pool_id.in_(pool_ids), Cashflow.deleted_at.is_(None),
               Cashflow.occurred_on <= (as_of or date.today()), business_cashflow_filter())
        .group_by(Cashflow.pool_id)
    )


def _effective_adjustments(pool_ids, cutoff: date):
    """最后一次实盘余额减去其覆盖的最新有效流水净额，得到累计校准额。"""
    corrected = select(CalibrationCorrection.statement_balance).where(
        CalibrationCorrection.reconciliation_id == Reconciliation.id
    ).order_by(CalibrationCorrection.id.desc()).limit(1).correlate(Reconciliation).scalar_subquery()
    latest = (
        select(Reconciliation.pool_id, Reconciliation.reconciled_on,
               func.coalesce(corrected, Reconciliation.statement_balance).label("statement_balance"),
               Reconciliation.calibration_flow_ids)
        .where(Reconciliation.pool_id.in_(pool_ids), Reconciliation.adjust_balance.is_(True),
               Reconciliation.status == ReconciliationStatus.RESOLVED.value,
               Reconciliation.reconciled_on <= cutoff)
        .ext(distinct_on(Reconciliation.pool_id))
        .order_by(Reconciliation.pool_id, Reconciliation.reconciled_on.desc(), Reconciliation.id.desc())
        .subquery()
    )
    covered = (Cashflow.occurred_on < latest.c.reconciled_on) | (
        (Cashflow.occurred_on == latest.c.reconciled_on)
        & (latest.c.calibration_flow_ids.is_(None) | (Cashflow.id == any_(latest.c.calibration_flow_ids)))
    )
    signed = case((Cashflow.direction == Direction.IN.value, Cashflow.amount), else_=-Cashflow.amount)
    net = select(func.sum(signed)).where(
        Cashflow.pool_id == latest.c.pool_id, Cashflow.deleted_at.is_(None),
        business_cashflow_filter(), covered,
    ).correlate(latest).scalar_subquery()
    return select(
        latest.c.pool_id, (latest.c.statement_balance - func.coalesce(net, 0)).label("amount")
    ).subquery()


def account_totals_query(pool_ids, *, as_of: date, period_start: date | None = None):
    """期末和期初分别按当时最近一次校准计算，期间只计累计校准额的变化。"""
    flows = cashflow_totals_query(pool_ids, as_of=as_of, period_start=period_start).subquery()
    adjustments = _effective_adjustments(pool_ids, as_of)
    amount = func.coalesce(adjustments.c.amount, 0)
    stmt = (
        select(Pool.id.label("pool_id"), amount.label("adjustment"), *(
            func.coalesce(column, 0).label(column.key) for column in flows.c if column.key != "pool_id"
        )).select_from(Pool)
        .outerjoin(flows, flows.c.pool_id == Pool.id)
        .outerjoin(adjustments, adjustments.c.pool_id == Pool.id)
        .where(Pool.id.in_(pool_ids))
    )
    if period_start is not None:
        opening = _effective_adjustments(pool_ids, period_start - timedelta(days=1))
        prior = func.coalesce(opening.c.amount, 0)
        stmt = stmt.outerjoin(opening, opening.c.pool_id == Pool.id).add_columns(
            prior.label("opening_adjustment"), (amount - prior).label("period_adjustment")
        )
    return stmt


def deposit_totals_query(pool_ids, *, as_of: date | None = None, in_stock_order_ids=None, breakdown: bool = False):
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
        select(Deposit.pool_id, Deposit.source_order_id, outstanding.label("held"))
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
    if in_stock_order_ids is not None:
        # 在途成本含全部日期的净付款。提前登记退回时，计入成本的部分可能小于今日在押额。
        net_paid = case((Cashflow.direction == Direction.OUT.value, Cashflow.amount), else_=-Cashflow.amount)
        order_cost = func.sum(net_paid).filter(
            Cashflow.order_id == Deposit.source_order_id, business_cashflow_filter(),
        )
        per_deposit = per_deposit.add_columns(func.coalesce(order_cost, 0).label("order_cost"))
    deposits = per_deposit.subquery()
    columns = [deposits.c.pool_id, func.sum(deposits.c.held).label("held")]
    if breakdown:
        columns.extend(func.sum(deposits.c[key]).label(key) for key in ("paid", "returned", "lost"))
    if in_stock_order_ids is not None:
        overlap = func.least(deposits.c.held, func.greatest(deposits.c.order_cost, 0))
        held_in_stock = func.sum(overlap).filter(deposits.c.source_order_id.in_(in_stock_order_ids))
        columns.append(func.coalesce(held_in_stock, 0).label("held_in_stock"))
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


def pool_balances(
    session: Session, pool_ids: Iterable[int], user: CurrentUser | None = None
) -> dict[int, dict[str, Any]]:
    """批量聚合资金账户余额，避免逐池查询。"""
    ids = list(dict.fromkeys(pool_ids))
    if not ids:
        return {}
    visible_ids = [pool_id for pool_id in ids if user is None or user.can_see_pool(pool_id)]
    cutoff = date.today()
    flows = account_totals_query(visible_ids, as_of=cutoff).subquery()
    deposits = deposit_totals_query(visible_ids, as_of=cutoff).subquery()
    stmt = (
        select(Pool.id, Pool.code, Pool.name, flows.c.income, flows.c.expense,
               flows.c.transfer_in, flows.c.transfer_out, flows.c.adjustment, deposits.c.held)
        .outerjoin(flows, flows.c.pool_id == Pool.id)
        .outerjoin(deposits, deposits.c.pool_id == Pool.id)
        .where(Pool.id.in_(visible_ids))
    )
    rows = {row.id: row for row in session.execute(stmt)}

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
    pools = list(session.scalars(select(Pool).order_by(Pool.id)))
    visible = [pool for pool in pools if user is None or user.can_see_pool(pool.id)]
    balances = pool_balances(session, [pool.id for pool in visible], user=user) if visible else {}
    items = [balances[pool.id] for pool in visible]
    zero = Decimal("0.00")
    totals = {
        "pool_count": len(visible),
        "cash_balance": sum((item["cash_balance"] for item in items), zero),
        "available": sum((item["available"] for item in items), zero),
        "deposit_held": sum((item["deposit_held"] for item in items), zero),
    }
    return items, totals


__all__ = ["pool_balances", "pool_balance", "pool_balance_summary"]
