"""分期表单校验、逾期状态复核与合约读取。"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date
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


def adjustable_schedule(
    session: Session, installment_id: int, period_no: int, action: Literal["延期", "减免"],
) -> InstallmentSchedule:
    """在已锁定的合约内读取期次，收过款或已完成的期次不能再调整。"""
    schedule = session.scalar(
        select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == installment_id,
            InstallmentSchedule.period_no == period_no,
        ).execution_options(populate_existing=True)
    )
    if schedule is None:
        raise NotFound(f"期次 {period_no} 不存在", details={"period_no": period_no})
    if to_money(schedule.received_amount) > 0:
        raise Validation(f"已收期不可{action}", details={"period_no": period_no})
    if schedule.status in COMPLETED_SCHEDULE_STATUSES:
        raise Validation(f"已完成期次不可{action}", details={"period_no": period_no})
    return schedule


def configured_reason(session: Session, scope: str, reason: str | None, context: Mapping[str, Any], message: str) -> str | None:
    definition = session.scalar(select(OrderFormField).where(OrderFormField.order_type_code == scope, OrderFormField.field_key == "reason"))
    required = definition is None or (definition.is_active and field_is_required(definition, context))
    if (reason is not None and not isinstance(reason, str)) or (required and not has_field_value(reason)):
        raise Validation(message, details={"field": "reason"})
    return reason.strip() if reason and reason.strip() else None


def _restore_when_overdue_cleared(session: Session, installment: Installment) -> None:
    """最后一个逾期应收已消除时，按是否收款恢复正常合约状态。"""
    if installment.status != InstallmentStatus.OVERDUE.value:
        return
    session.flush()
    outstanding_overdue = session.scalar(
        select(InstallmentSchedule.id).where(
            InstallmentSchedule.installment_id == installment.id,
            period_is_overdue(InstallmentSchedule, date.today()),
        ).limit(1)
    )
    if outstanding_overdue is None:
        action = "RESUME_PAID" if to_money(installment.paid_amount) > 0 else "RESUME_UNPAID"
        installment.status = transition(INSTALLMENT_TRANSITIONS, installment.status, action, entity="分期合约")


def prepare_overdue_action(session: Session, installment: Installment) -> None:
    """逾期处置时按未收期次确认状态，不依赖手工标记。"""
    if installment.status == InstallmentStatus.OVERDUE.value:
        # 历史逾期标记可能滞后，处置前按当前期次复核。
        _restore_when_overdue_cleared(session, installment)
        return
    if installment.status not in {InstallmentStatus.PENDING.value, InstallmentStatus.ACTIVE.value}:
        return
    overdue = session.scalar(select(InstallmentSchedule.id).where(
        InstallmentSchedule.installment_id == installment.id,
        period_is_overdue(InstallmentSchedule, date.today()),
    ).limit(1))
    if overdue is not None:
        installment.status = transition(INSTALLMENT_TRANSITIONS, installment.status, "DETECT_OVERDUE", entity="分期合约")


def _merge_form_extra(
    session: Session,
    installment: Installment,
    *,
    scope: str,
    values: Mapping[str, Any] | None,
    context: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    checked = validate_form_extra(
        session, order_type_code=scope, values=values, context=context,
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
