"""账户实盘取值、更正版本与流水覆盖边界。"""
from __future__ import annotations
from datetime import date

from sqlalchemy import and_, any_, func, select
from sqlalchemy.dialects.postgresql import distinct_on

from app.domain.enums import CashflowSourceType, ReconciliationStatus
from app.domain.trade_models.cashflow import CalibrationCorrection, Cashflow, Reconciliation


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
        .where(Reconciliation.adjust_balance.is_(True),
               Reconciliation.status == ReconciliationStatus.RESOLVED.value,
               Reconciliation.reconciled_on <= cutoff)
    )
    if pool_ids is not None:
        query = query.where(Reconciliation.pool_id.in_(pool_ids))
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


def covered_amount(accounts, prefix: str):
    """汇总校准覆盖的流水，同日流水按保存的 ID 范围纳入。"""
    day = accounts.c[prefix + "reconciled_on"]
    ids = accounts.c[prefix + "calibration_flow_ids"]
    return func.sum(Cashflow.amount).filter(covered_by_count(day, ids))
