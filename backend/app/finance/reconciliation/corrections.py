"""更正实盘金额，保留原校准的日期、流水范围及所有历史版本。"""
from collections.abc import Sequence
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.input_validation import non_negative_amount
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, ReconciliationStatus
from app.domain.trade_models.cashflow import CalibrationCorrection, Reconciliation
from app.finance._common import _text
from app.finance.reconciliation.reconciliation_schemas import CalibrationCorrectionOut
from app.settings.field_definitions.pools import assert_pool_usable
from app.shared.audit import record_audit
from app.shared.user_identity import actor_display_names


def correction_history(session: Session, items: Sequence[Reconciliation]) -> dict[int, list[CalibrationCorrectionOut]]:
    ids = [item.id for item in items if item.adjust_balance]
    if not ids:
        return {}
    rows = session.scalars(select(CalibrationCorrection).where(
        CalibrationCorrection.reconciliation_id.in_(ids)
    ).order_by(CalibrationCorrection.id)).all()
    names = actor_display_names(session, [row.created_by for row in rows]) if rows else {}
    history: dict[int, list[CalibrationCorrectionOut]] = {}
    for row in rows:
        history.setdefault(row.reconciliation_id, []).append(CalibrationCorrectionOut(
            id=row.id, statement_balance=row.statement_balance, reason=row.reason,
            operator=names.get(row.created_by, row.created_by), created_at=row.created_at,
        ))
    return history


def correct_calibration(
    session: Session, reconciliation_id: int, *, statement_balance: Decimal,
    expected_correction_id: int | None, reason: str, actor: str, user: CurrentUser,
) -> Reconciliation:
    # 同一对账记录串行追加。即使金额先改后又改回，旧页面仍须重新确认。
    item = session.get(Reconciliation, reconciliation_id, with_for_update=True, populate_existing=True)
    if item is None or not user.can_see_pool(item.pool_id):
        raise NotFound("对账记录不存在")
    if not item.adjust_balance or item.status != ReconciliationStatus.RESOLVED.value:
        raise Validation("只能更正已校准的对账记录")
    assert_pool_usable(session, item.pool_id)
    latest = session.scalar(select(CalibrationCorrection).where(
        CalibrationCorrection.reconciliation_id == item.id
    ).order_by(CalibrationCorrection.id.desc()).limit(1))
    if expected_correction_id != (latest.id if latest else None):
        raise Validation("该校准已被更正，请刷新对账记录后重新确认", details={"field": "expected_correction_id"})
    previous = latest.statement_balance if latest else item.statement_balance
    amount = non_negative_amount(statement_balance, field="statement_balance")
    if previous == amount:
        raise Validation("更正后的余额与原校准余额相同")
    explanation = _text(reason, field="reason", message="请填写更正原因")
    correction = CalibrationCorrection(
        reconciliation_id=item.id, statement_balance=amount, reason=explanation,
        created_by=actor, updated_by=actor,
    )
    session.add(correction)
    session.flush()
    record_audit(
        session, action=AuditAction.CALIBRATION_CORRECT, entity_type="reconciliation",
        entity_id=item.id, actor=actor, reason=explanation,
        before={"statement_balance": str(previous), "correction_id": expected_correction_id},
        after={"statement_balance": str(amount), "correction_id": correction.id,
               "pool_id": item.pool_id, "reconciled_on": item.reconciled_on.isoformat()},
    )
    return item
