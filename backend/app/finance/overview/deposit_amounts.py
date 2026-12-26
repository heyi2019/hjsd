"""按业务日期计算押金占用，供资金账户和押金明细共用。"""
from __future__ import annotations
from datetime import date

from sqlalchemy import String, and_, case, cast, func, select

from app.domain.enums import CashflowSourceType, Direction
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit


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
