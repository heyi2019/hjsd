"""按合约汇总应收与实收，按期次汇总到期提醒。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import InstallmentStatus
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.orders.installment_amounts import period_balance, receivable_amount, unpaid_balance
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES, overdue_contract_condition

from .filters import apply_installment_filters, due_window, due_window_end, unpaid_period


def collection_reminders(session: Session, *, status: str | None = None, as_of: date | None = None, **filters) -> dict:
    """快捷入口互相切换，保留客户、成交日期和权限范围，不叠加当前回款时间筛选。"""
    today = as_of or date.today()
    window = due_window(today)
    balance = period_balance(InstallmentSchedule)
    stmt = (
        select(window, func.count(Installment.id.distinct()), func.sum(balance))
        .select_from(Installment)
        .join(Order, Order.id == Installment.order_id)
        .join(InstallmentSchedule, InstallmentSchedule.installment_id == Installment.id)
        .where(Installment.status.in_(FOLLOWUP_STATUSES), unpaid_period(),
               InstallmentSchedule.due_on <= due_window_end(today))
        .group_by(window)
    )
    stmt = apply_installment_filters(stmt, session=session, **filters)
    result = {key: {"count": 0, "amount": Decimal("0.00")} for key in ("DUE_TODAY", "DUE_SOON", "OVERDUE")}
    for key, count, amount in session.execute(stmt):
        result[key] = {"count": count, "amount": to_money(amount)}
    return result


def _contract_counts(today: date):
    return (
        func.count(Installment.id),
        func.count(Installment.id).filter(overdue_contract_condition(today, include_defaulted=True)),
    )


def installment_counts(session: Session, *, user: CurrentUser, contract_type: str) -> dict[str, int]:
    """工作台只读取合约笔数，沿用列表的权限与逾期条件。"""
    today = date.today()
    stmt = apply_installment_filters(
        select(*_contract_counts(today)).join(Order, Order.id == Installment.order_id),
        session=session, as_of=today, contract_type=contract_type, user=user,
    )
    total, overdue = session.execute(stmt).one()
    return {"total_count": total, "overdue_count": overdue}


def installment_totals(
    session: Session,
    *,
    keyword: str | None = None, inst_no: str | None = None,
    status: str | None = None,
    order_id: int | None = None,
    contract_type: str | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
    as_of: date | None = None,
) -> dict[str, Decimal]:
    """按与列表**完全相同**的条件聚合总应收 / 已收 / 剩余（Decimal，服务端唯一口径）。

    已取消合约保留列表历史，但不计入应收、已收和剩余汇总。
    """
    today = as_of or date.today()
    receivable = receivable_amount(
        Installment.down_payment, Installment.per_period, Installment.periods,
        func.coalesce(Installment.final_period_adjustment, 0), Installment.waived_amount,
    )
    remaining = func.greatest(
        unpaid_balance(receivable, Installment.paid_amount, func.coalesce(Installment.bad_debt_amount, 0)), 0,
    )
    effective = Installment.status != InstallmentStatus.CANCELLED.value
    stmt = apply_installment_filters(
        select(
            func.coalesce(func.sum(case((effective, receivable), else_=0)), 0),
            func.coalesce(func.sum(case((effective, Installment.paid_amount), else_=0)), 0),
            func.coalesce(func.sum(case((effective, remaining), else_=0)), 0),
            *_contract_counts(today),
        ).join(Order, Order.id == Installment.order_id),
        session=session, as_of=today, keyword=keyword, inst_no=inst_no,
        status=status,
        order_id=order_id,
        contract_type=contract_type,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        user=user,
    )
    total_receivable, total_paid, total_remaining, total_count, overdue_count = session.execute(stmt).one()
    return {
        "total_receivable": to_money(total_receivable or 0),
        "total_paid": to_money(total_paid or 0),
        "total_remaining": to_money(total_remaining or 0),
        "total_count": int(total_count or 0),
        "overdue_count": int(overdue_count or 0),
    }
