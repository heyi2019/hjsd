"""分期结清后的账号交付。"""
from collections.abc import Mapping
from datetime import date
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.orders.event_processing.events import post_event
from app.core.errors import Conflict, ErrorCode, PermissionDenied, Validation
from app.core.security import CurrentUser
from app.core.state_machine import INSTALLMENT_TRANSITIONS, transition
from app.domain.enums import AuditAction, EventType, InstallmentStatus
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.settings.attachments.service import create_attachment
from app.shared.audit import record_audit
from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.time import now_second
from app.shared.operation_operators import upsert_operation_operators
from app.business.shared.installments.dates import validate_delivery_date
from ..write_lock import lock_installment_for_write
from app.business.installments.form_fields import merge_form_extra
from ..reconciliation import reconcile_installment


def delivery_event_for_update(session: Session, installment: Installment) -> OrderEvent:
    """仅关联本轮售出后的卖号交付，排除同日买号交付和已退回交易。"""
    sale_id = session.scalar(select(func.max(OrderEvent.id)).where(
        OrderEvent.order_id == installment.order_id, OrderEvent.is_posted.is_(True),
        OrderEvent.event_type == EventType.SELL.value,
    ))
    events = session.scalars(select(OrderEvent).where(
        OrderEvent.order_id == installment.order_id, OrderEvent.is_posted.is_(True),
        OrderEvent.event_type == EventType.DELIVER.value, OrderEvent.id > (sale_id or 0),
        OrderEvent.form_extra["delivery_direction"].as_string() == "SELL",
    ).with_for_update().execution_options(populate_existing=True)).all()
    if (installment.status != InstallmentStatus.DELIVERED.value or len(events) != 1
            or events[0].occurred_on != installment.delivered_on):
        raise Conflict("无法确定对应的卖号交付事件，请核对交付记录")
    return events[0]


def deliver(
    session: Session,
    installment_id: int,
    *,
    delivered_on: date,
    note: str | None,
    proof_files: list[str] | None = None,
    bound_phone: str | None = None,
    bound_phone_owner: str | None = None,
    form_extra: Mapping[str, Any] | None = None,
    actor: str,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
) -> Installment:
    """换绑交付：只能从 `SETTLED` 进入，生成无金额 `DELIVER`（A04 / A05）。"""
    # 附件与交付事件共用保存点，任一凭证无效时回滚整次交付。
    with session.begin_nested():
        installment, locked_rows = lock_installment_for_write(
            session, installment_id, user, expected_revision=expected_revision,
            delivery={"bound_phone": bound_phone, "bound_phone_owner": bound_phone_owner},
        )
        note = (note or "").strip()
        checked = merge_form_extra(
            session, installment, scope="INSTDELIVER", values=form_extra,
            context={"delivered_on": delivered_on, "note": note, "bound_phone": bound_phone,
                     "bound_phone_owner": bound_phone_owner, "operator_user_ids": operator_user_ids},
        )
        if installment.status != InstallmentStatus.SETTLED.value:
            raise Validation(
                f"合约 {installment.inst_no} 未结清（{installment.status}），不可换绑交付",
                code=ErrorCode.DELIVERY_CONDITION_UNMET,
                details={"inst_no": installment.inst_no, "status": installment.status},
            )
        validate_delivery_date(session, installment, delivered_on, now_second().date())
        reconcile_installment(session, installment, locked_rows=locked_rows, require_collected=True)
        if not note and not proof_files:
            raise Validation(
                "交付必须记录换绑凭证", code=ErrorCode.DELIVERY_CONDITION_UNMET,
                details={"field": "note"},
            )

        if proof_files and user is None:
            raise PermissionDenied("无权上传换绑凭证")

        event, _ = post_event(
            session,
            installment.order_id,
            event_type=EventType.DELIVER.value,
            occurred_on=delivered_on,
            actor=actor,
            note=note or "已上传换绑凭证",
            bound_phone=bound_phone,
            bound_phone_owner=bound_phone_owner,
            form_extra=form_extra,
            operator_user_ids=operator_user_ids,
            user=user,
            allow_installment_delivery=True,
        )
        if proof_files and user is not None:
            order = session.get_one(Order, installment.order_id)
            for index, proof in enumerate(proof_files, 1):
                create_attachment(
                    session, entity_type="order", entity_id=order.order_no, user=user,
                    file_name=f"换绑凭证-{event.id}-{index}", content_type="application/octet-stream",
                    content_base64=proof, validate_proof_media=True, allow_duplicate=True,
                )
        installment.status = transition(
            INSTALLMENT_TRANSITIONS, installment.status, "DELIVER", entity="分期合约"
        )
        installment.delivered_on = delivered_on
        installment.updated_by = actor
        session.flush()
        record_audit(
            session,
            action=AuditAction.DELIVER_CREATE,
            entity_type="installment",
            entity_id=installment.inst_no,
            actor=actor,
            after={"delivered_on": delivered_on.isoformat(), **({"form_extra": checked} if checked else {})},
        )
        operation = upsert_operation_operators(
            session,
            entity_type="installment",
            entity_id=installment.inst_no,
            operation_key="DELIVER",
            occurred_at=business_timestamp(delivered_on, now_second()),
            actor=actor,
            operator_user_ids=operator_user_ids,
        )
        # 分期动作负责校验并解析默认经办人，交付事件保存同一份结果。
        event.operator_user_ids = list(operation.operator_user_ids)
        return installment
