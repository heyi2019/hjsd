from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES, installment_display_status, period_is_overdue
from app.shared.orders.installment_customers import installment_payers
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.shared.orders.installment_amounts import remaining_receivable, total_receivable


def load_installment_items(
    session: Session, order_ids: list[int], orders: list[dict[str, Any]], customer_id: int,
):
    """汇总分期应收、已收、剩余与逾期期数，并生成明细行。"""
    # 先按合约确定全部有效还款人，再按当前客户筛选，避免把买家与指定分期客户重复计入。
    payers = installment_payers(Installment.order_id.in_(order_ids)).subquery()
    contract_ids = select(payers.c.contract_id).where(payers.c.customer_id == customer_id)
    installments = session.scalars(
        select(Installment).where(Installment.id.in_(contract_ids)).order_by(Installment.id.desc())
    ).all() if order_ids else []
    collectible_ids = [item.id for item in installments if item.status in FOLLOWUP_STATUSES]
    overdue_by_installment = dict(session.execute(
        select(InstallmentSchedule.installment_id, func.count(InstallmentSchedule.id))
        .where(
            InstallmentSchedule.installment_id.in_(collectible_ids),
            period_is_overdue(InstallmentSchedule, date.today()),
        )
        .group_by(InstallmentSchedule.installment_id)
    ).all()) if collectible_ids else {}

    order_no_by_id = {item["order_id"]: item["order_no"] for item in orders}
    installment_items: list[dict[str, Any]] = []
    paid_total = Decimal("0.00")
    receivable_total = Decimal("0.00")
    remaining_total = Decimal("0.00")
    overdue_period_count = 0
    for item in installments:
        receivable = total_receivable(item)
        paid = to_money(item.paid_amount)
        cancelled = item.status == "CANCELLED"
        remaining = remaining_receivable(item)
        overdue_periods = 0 if cancelled else overdue_by_installment.get(item.id, 0)
        if not cancelled:
            paid_total += paid
            receivable_total += receivable
        remaining_total += remaining
        overdue_period_count += overdue_periods
        installment_items.append(
            {
                "id": item.id,
                "inst_no": item.inst_no,
                "order_id": item.order_id,
                "order_no": order_no_by_id.get(item.order_id),
                "contract_type": item.contract_type,
                "status": item.status,
                "display_status": installment_display_status(item, is_overdue=overdue_periods > 0),
                "principal": to_money(item.principal),
                "total_receivable": receivable,
                "paid_amount": paid,
                "remaining_amount": remaining,
                "overdue_periods": overdue_periods,
                "first_due_on": item.first_due_on,
            }
        )
    return installment_items, paid_total, receivable_total, remaining_total, overdue_period_count
