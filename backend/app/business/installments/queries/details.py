"""按合约批量读取期次、处置记录和最近的实收账户。"""
from __future__ import annotations

from collections import defaultdict

from sqlalchemy import Integer, any_, cast, select
from sqlalchemy.dialects.postgresql import ARRAY, distinct_on
from sqlalchemy.orm import Session

from app.business.shared.installment_payments import valid_payment_condition
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import InstallmentDisposition, InstallmentSchedule


def last_payment_pools(session: Session, contract_numbers: list[str]) -> dict[str, int]:
    """按登记顺序取各合约最近一笔实际分期收款账户，包含首付款。"""
    if not contract_numbers:
        return {}
    rows = session.execute(select(Cashflow.source_id, Cashflow.pool_id).where(
        valid_payment_condition(), Cashflow.source_id.in_(contract_numbers),
    ).ext(distinct_on(Cashflow.source_id)).order_by(Cashflow.source_id, Cashflow.id.desc()))
    return {number: pool_id for number, pool_id in rows}


def list_installment_details(
    session: Session,
    installment_ids: list[int],
) -> tuple[
    dict[int, list[InstallmentSchedule]],
    dict[int, list[InstallmentDisposition]],
]:
    """批量读取导出所需的期次和处置明细，避免按合约逐条查询。"""
    if not installment_ids:
        return {}, {}

    schedules_by_installment: dict[int, list[InstallmentSchedule]] = defaultdict(list)
    schedules = session.scalars(
        select(InstallmentSchedule)
        .where(InstallmentSchedule.installment_id == any_(cast(installment_ids, ARRAY(Integer))))
        .order_by(InstallmentSchedule.installment_id, InstallmentSchedule.period_no)
    ).all()
    for schedule in schedules:
        schedules_by_installment[schedule.installment_id].append(schedule)

    dispositions_by_installment: dict[int, list[InstallmentDisposition]] = defaultdict(list)
    dispositions = session.scalars(
        select(InstallmentDisposition)
        .where(InstallmentDisposition.installment_id == any_(cast(installment_ids, ARRAY(Integer))))
        .order_by(
            InstallmentDisposition.installment_id,
            InstallmentDisposition.occurred_on,
            InstallmentDisposition.id,
        )
    ).all()
    for disposition in dispositions:
        dispositions_by_installment[disposition.installment_id].append(disposition)

    return dict(schedules_by_installment), dict(dispositions_by_installment)
