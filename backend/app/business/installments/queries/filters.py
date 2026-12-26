"""分期查询的权限范围、检索条件与到期窗口。"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from sqlalchemy import Select, case, or_, select, tuple_
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.enums import InstallmentStatus
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.orders.installment_amounts import period_unpaid
from app.shared.orders.installment_customers import installment_payers
from app.shared.orders.installment_overdue import COLLECTIBLE_STATUSES, FOLLOWUP_STATUSES, overdue_contract_condition
from app.shared.orders.party_search import order_party_keyword_conditions
from app.shared.scope import owner_scope_filter


def due_window_end(today: date) -> date:
    return today + timedelta(days=3)


def due_window(today: date):
    due = InstallmentSchedule.due_on
    return case(
        (due < today, "OVERDUE"),
        (due == today, "DUE_TODAY"),
        (due <= due_window_end(today), "DUE_SOON"),
    )


def unpaid_period():
    return period_unpaid(InstallmentSchedule)


def apply_installment_filters(
    stmt: Select[Any],
    *,
    session: Session,
    as_of: date | None = None,
    keyword: str | None = None, inst_no: str | None = None,
    status: str | None = None,
    order_id: int | None = None,
    contract_type: str | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
):
    """分期合约的公共筛选条件（列表与合计必须同一份，避免口径漂移）。

    调用方需已 `join(Order)`：日期区间按**订单成交日期**筛，与前端原先的本地筛选同义。
    `contract_type` 是 Installment 自身列（非 Order），面板按类型分列时列表与合计须同条件。
    """
    if status:
        today = as_of or date.today()
        overdue = overdue_contract_condition(today, include_defaulted=True)
        if status == InstallmentStatus.OVERDUE.value:
            stmt = stmt.where(overdue)
        elif status in ("DUE_TODAY", "DUE_SOON"):
            stmt = stmt.where(Installment.status.in_(FOLLOWUP_STATUSES), select(InstallmentSchedule.id).where(
                InstallmentSchedule.installment_id == Installment.id, unpaid_period(),
                due_window(today) == status,
            ).exists())
        elif status == InstallmentStatus.ACTIVE.value:
            stmt = stmt.where(Installment.status.in_(COLLECTIBLE_STATUSES), ~overdue)
        else:
            # 内部 PENDING 查询保留“尚未收款”的存储状态，界面“还款中”使用 ACTIVE。
            stmt = stmt.where(Installment.status == status)
    if inst_no:
        stmt = stmt.where(Installment.inst_no == inst_no)
    if keyword and (term := keyword.strip()):
        payers = installment_payers().subquery()
        stmt = stmt.where(or_(
            Installment.inst_no.icontains(term, autoescape=True),
            Order.order_no.icontains(term, autoescape=True),
            *order_party_keyword_conditions(
                session, Order.id, term, user, include_source=True,
                customer_filter=tuple_(Installment.id, OrderCustomerRole.id).in_(select(payers.c.contract_id, payers.c.role_id)),
            ),
        ))
    if order_id:
        stmt = stmt.where(Installment.order_id == order_id)
    if contract_type:
        stmt = stmt.where(Installment.contract_type == contract_type)
    if trade_date_from is not None:
        stmt = stmt.where(Order.trade_date >= trade_date_from)
    if trade_date_to is not None:
        stmt = stmt.where(Order.trade_date <= trade_date_to)
    if user is not None:
        scope = owner_scope_filter(Order.owner_id, user, session)
        if scope is not None:
            stmt = stmt.where(scope)
    return stmt
