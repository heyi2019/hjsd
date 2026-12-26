"""按合约批量读取期次和处置记录。"""
from __future__ import annotations

from collections import defaultdict

from sqlalchemy import Integer, any_, cast, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.domain.trade_models.installment import InstallmentDisposition, InstallmentSchedule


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
