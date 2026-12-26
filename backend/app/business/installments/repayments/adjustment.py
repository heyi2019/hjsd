"""延期与减免共用的合约、表单及目标期次校验。"""
from collections.abc import Mapping
from datetime import date
from typing import Any, Literal

from sqlalchemy.orm import Session

from app.business.shared.installment_dates import validate_sale_date
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.trade_models.installment import Installment, InstallmentSchedule

from .._shared import SCHEDULE_CLOSED_STATUSES, _merge_form_extra, adjustable_schedule, configured_reason
from ..write_lock import lock_installment_for_write


def prepare_adjustment(
    session: Session, installment_id: int, user: CurrentUser | None, *, actor: str,
    expected_revision: str | None, period_no: int, reason: str | None, operator_user_ids: list[int] | None,
    form_extra: Mapping[str, Any] | None, action: Literal["延期", "减免"], fields: dict[str, Any],
) -> tuple[Installment, list[InstallmentSchedule], InstallmentSchedule, str | None, dict[str, Any]]:
    item, rows = lock_installment_for_write(
        session, installment_id, user, expected_revision=expected_revision, reopen_actor=actor, require_plan=True,
    )
    assert rows is not None
    scope = "INSTWAIVE" if action == "减免" else "INSTEXTEND"
    context = {**fields, "reason": reason, "period_no": period_no, "operator_user_ids": operator_user_ids}
    text = configured_reason(session, scope, reason, {**(form_extra or {}), **context}, f"{action}必须填写原因")
    if item.status in SCHEDULE_CLOSED_STATUSES:
        raise Validation(f"已结束的分期合约不能{action}")
    if action == "减免":
        waived_on: date = fields["waived_on"]
        if waived_on > now_second().date():
            raise Validation("减免日期不能晚于今天", details={"field": "waived_on"})
        validate_sale_date(session, item, waived_on, "waived_on", "减免日期")
    checked = _merge_form_extra(session, item, scope=scope, values=form_extra, context=context)
    return item, rows, adjustable_schedule(rows, period_no, action), text, checked
