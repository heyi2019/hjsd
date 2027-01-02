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
from app.shared.scope import order_scope_filter
from app.shared.team_scope import current_team
from app.shared.orders.installment_amounts import period_balance, receivable_amount, unpaid_balance
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES, period_is_overdue

from .filters import apply_installment_filters, due_window, due_window_end, unpaid_period


_WINDOWS = ("DUE_TODAY", "DUE_SOON", "OVERDUE")


def _balances_by_contract(today: date):
    # 每份合约只产生一行，避免多期未收时重复累计本金或已收金额。
    window = due_window(today)
    balance = period_balance(InstallmentSchedule)
    return (
        select(InstallmentSchedule.installment_id,
               *(func.sum(balance).filter(window == key).label(key) for key in _WINDOWS))
        .where(unpaid_period(), InstallmentSchedule.due_on <= due_window_end(today))
        .group_by(InstallmentSchedule.installment_id).subquery()
    )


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
    result = {key: {"count": 0, "amount": Decimal("0.00")} for key in _WINDOWS}
    for key, count, amount in session.execute(stmt):
        result[key] = {"count": count, "amount": to_money(amount)}
    return result


def _contract_counts(today: date):
    # 统计整批合约时只扫描一次逾期期次，每份合约至多计一次。
    # 一个合约可有多条逾期期次，先压缩成员集合再用于工作台和列表统计。
    overdue = select(InstallmentSchedule.installment_id).distinct().where(
        period_is_overdue(InstallmentSchedule, today),
    ).correlate(None)
    return (
        func.count(Installment.id),
        func.count(Installment.id).filter(Installment.status.in_(FOLLOWUP_STATUSES) & Installment.id.in_(overdue)),
    )


def installment_counts_query(session: Session, *, user: CurrentUser, contract_type: str, today: date):
    """工作台只读取合约笔数，沿用列表的权限与逾期条件。"""
    total, overdue = _contract_counts(today)
    counts = select(total.label("total_count"), overdue.label("overdue_count")).where(
        Installment.contract_type == contract_type,
    )
    # 合约外键非空。只有订单行参与权限或工作室过滤时才需要连接订单。
    scope = order_scope_filter(user, session)
    if scope is not None or current_team(session) is not None:
        counts = counts.join(Order, Order.id == Installment.order_id)
    if scope is not None:
        counts = counts.where(scope)
    return counts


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
    include_reminders: bool = False,
) -> dict:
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
    filters = dict(as_of=today, keyword=keyword, inst_no=inst_no, status=status, order_id=order_id,
                   contract_type=contract_type, trade_date_from=trade_date_from, trade_date_to=trade_date_to,
                   user=user)
    # 首屏合计与提醒范围相同，共用一次按合约归组的期次扫描。带状态时提醒必须忽略
    # 当前状态，精确查询也保留按命中订单查期次的路径。
    combined = include_reminders and not (status or keyword or inst_no or order_id or trade_date_from or trade_date_to)
    stmt = select(
        func.coalesce(func.sum(case((effective, receivable), else_=0)), 0),
        func.coalesce(func.sum(case((effective, Installment.paid_amount), else_=0)), 0),
        func.coalesce(func.sum(case((effective, remaining), else_=0)), 0),
    ).select_from(Installment).join(Order, Order.id == Installment.order_id)
    if combined:
        due = _balances_by_contract(today)
        stmt = stmt.outerjoin(due, (due.c.installment_id == Installment.id)
                              & Installment.status.in_(FOLLOWUP_STATUSES)).add_columns(func.count(Installment.id))
        for key in _WINDOWS:
            stmt = stmt.add_columns(func.count(due.c[key]), func.sum(due.c[key]))
    else:
        stmt = stmt.add_columns(*_contract_counts(today))
    stmt = apply_installment_filters(stmt, session=session, **filters)
    total_receivable, total_paid, total_remaining, total_count, *counts = session.execute(stmt).one()
    if combined:
        reminders = {
            key: {"count": count, "amount": to_money(amount or 0)}
            for key, count, amount in zip(_WINDOWS, counts[::2], counts[1::2], strict=True)
        }
        overdue_count = reminders["OVERDUE"]["count"]
    else:
        overdue_count = counts[0]
        if include_reminders:
            reminders = collection_reminders(session, **filters)
    return {
        **({"reminders": reminders} if include_reminders else {}),
        "total_receivable": to_money(total_receivable or 0),
        "total_paid": to_money(total_paid or 0),
        "total_remaining": to_money(total_remaining or 0),
        "total_count": int(total_count or 0),
        "overdue_count": int(overdue_count or 0),
    }
