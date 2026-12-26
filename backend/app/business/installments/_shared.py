"""分期表单校验、逾期状态复核与合约读取。"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from operator import attrgetter
from typing import Any, Literal
from app.core.security import CurrentUser
from app.shared.orders.installment_overdue import period_is_overdue
from app.shared.scope import owner_scope_filter
from app.shared.orders.order_access import assert_orders_visible
from app.shared.forms.form_field_rules import validate_form_extra
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.core.state_machine import INSTALLMENT_TRANSITIONS, transition
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.domain.enums import InstallmentStatus, ScheduleStatus
from app.domain.trade_models.form_config import OrderFormField
from app.shared.forms.form_field_value import field_is_required, has_field_value

SCHEDULE_CLOSED_STATUSES = frozenset({
    InstallmentStatus.CANCELLED.value,
    InstallmentStatus.CLOSED.value,
    InstallmentStatus.DELIVERED.value,
    InstallmentStatus.SETTLED.value,
})
COMPLETED_SCHEDULE_STATUSES = frozenset({ScheduleStatus.PAID.value, ScheduleStatus.WAIVED.value})


# 延期后按到期日优先，同日按期号。
schedule_due_key = attrgetter("due_on", "period_no")


def adjustable_schedule(
    rows: list[InstallmentSchedule], period_no: int, action: Literal["延期", "减免"],
) -> InstallmentSchedule:
    """只允许调整锁定计划中未收款且未完成的期次。"""
    schedule = next((row for row in rows if row.period_no == period_no), None)
    if schedule is None:
        raise NotFound(f"期次 {period_no} 不存在", details={"period_no": period_no})
    if to_money(schedule.received_amount) > 0:
        raise Validation(f"已收期不可{action}", details={"period_no": period_no})
    if schedule.status in COMPLETED_SCHEDULE_STATUSES:
        raise Validation(f"已完成期次不可{action}", details={"period_no": period_no})
    return schedule


def configured_reason(session: Session, scope: str, reason: str | None, context: Mapping[str, Any], message: str,
                      *, form_definitions: list[OrderFormField] | None = None) -> str | None:
    if form_definitions is None:
        definition = session.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == scope, OrderFormField.field_key == "reason",
        ))
    else:
        definition = next((field for field in form_definitions if field.field_key == "reason"), None)
    required = definition is None or (definition.is_active and field_is_required(definition, context))
    if (reason is not None and not isinstance(reason, str)) or (required and not has_field_value(reason)):
        raise Validation(message, details={"field": "reason"})
    return reason.strip() if reason and reason.strip() else None


def overdue_periods(rows: list[InstallmentSchedule]) -> set[int]:
    today = date.today()
    return {row.period_no for row in rows if period_is_overdue(row, today)}


def restore_when_overdue_cleared(installment: Installment, overdue: set[int]) -> None:
    """仅消除旧逾期标记，不改变违约或已结清状态。"""
    if installment.status == InstallmentStatus.OVERDUE.value and not overdue:
        action = "RESUME_PAID" if to_money(installment.paid_amount) > 0 else "RESUME_UNPAID"
        installment.status = transition(INSTALLMENT_TRANSITIONS, installment.status, action, entity="分期合约")


def prepare_overdue_action(installment: Installment, rows: list[InstallmentSchedule]) -> None:
    overdue = overdue_periods(rows)
    restore_when_overdue_cleared(installment, overdue)
    if overdue and installment.status in {InstallmentStatus.PENDING.value, InstallmentStatus.ACTIVE.value}:
        installment.status = transition(INSTALLMENT_TRANSITIONS, installment.status, "DETECT_OVERDUE", entity="分期合约")


def _merge_form_extra(
    session: Session,
    installment: Installment,
    *,
    scope: str,
    values: Mapping[str, Any] | None,
    context: Mapping[str, Any] | None = None,
    form_definitions: list[OrderFormField] | None = None,
) -> dict[str, Any]:
    checked = validate_form_extra(
        session, order_type_code=scope, values=values, context=context, form_definitions=form_definitions,
        required_preset_keys=("bound_phone", "bound_phone_owner") if scope == "INSTDELIVER" else (),
    )
    if checked:
        installment.form_extra = {**(installment.form_extra or {}), **checked}
    return checked


class MissingInstallmentOrder(NotFound):
    """已找到合约，但关联订单缺失。"""


def get_installment(
    session: Session, installment_id: int, user: CurrentUser | None = None, *, for_update: bool = False,
) -> Installment:
    item = session.get(Installment, installment_id)
    if item is None:
        raise NotFound(
            f"分期合约 {installment_id} 不存在", details={"installment_id": installment_id}
        )
    if user is not None:
        scope = owner_scope_filter(Order.owner_id, user, session)
        visible = session.scalar(
            select(Order.id).where(Order.id == item.order_id, scope)
        ) if scope is not None else True
        if not visible:
            raise NotFound(
                f"分期合约 {installment_id} 不存在",
                details={"installment_id": installment_id},
            )
    if for_update:
        # 明细编辑、收退款与发薪都先锁订单，避免合约和流水反向等待。
        parent = session.scalar(select(Order).where(Order.id == item.order_id).with_for_update()
                                .execution_options(populate_existing=True))
        if parent is None:
            raise MissingInstallmentOrder("分期合约所属订单不存在")
        assert_orders_visible(session, [parent], user)
        item = session.execute(
            select(Installment).where(Installment.id == installment_id)
            .with_for_update().execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if item is None:
            raise NotFound(f"分期合约 {installment_id} 不存在", details={"installment_id": installment_id})
    return item
