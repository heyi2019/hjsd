"""将未核销差异按原登记时点转为实盘校准，保留后续收支。"""
from datetime import date

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.enums import AuditAction, Direction, ReconciliationStatus
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.finance.overview.balances import account_totals_query
from app.finance.reconciliation.reconciliation_schemas import CalibrationConfirm, CalibrationPreview
from app.settings.field_definitions.pools import assert_pool_usable
from app.shared.audit import record_audit
from app.shared.operation_operators import upsert_operation_operators
from app.shared.orders.order_amounts import business_cashflow_filter

from .create import _system_balance_as_of


def _registration_ids(session: Session, item: Reconciliation) -> list[int] | None:
    if item.calibration_flow_ids is not None or item.created_at.date() > item.reconciled_on:
        return item.calibration_flow_ids
    # 旧版当日普通对账未保存流水范围。仅在时序明确且能复原原余额时采用。
    rows = session.execute(select(
        Cashflow.id, Cashflow.created_at, Cashflow.direction, Cashflow.amount,
    ).where(
        Cashflow.pool_id == item.pool_id, Cashflow.occurred_on == item.reconciled_on,
        Cashflow.deleted_at.is_(None), business_cashflow_filter(),
    )).all()
    balance = _system_balance_as_of(session, item.pool_id, item.reconciled_on)
    ids = []
    for row in rows:
        if row.created_at == item.created_at:
            raise Validation("旧记录含同秒流水，无法确认登记先后，请核查后按最新实盘重新对账")
        if row.created_at < item.created_at:
            ids.append(row.id)
        else:
            balance -= row.amount if row.direction == Direction.IN.value else -row.amount
    if balance != item.system_balance:
        raise Validation("无法还原原对账时点的余额，请核查后按最新实盘重新对账")
    return ids


def _prepare(session: Session, record_id: int, user: CurrentUser, *, lock: bool):
    item = session.get(Reconciliation, record_id, with_for_update=True if lock else None, populate_existing=True)
    if item is None or not user.can_see_pool(item.pool_id):
        raise NotFound("对账记录不存在")
    if item.status != ReconciliationStatus.OPEN.value or item.adjust_balance or not item.difference:
        raise Validation("只能将未核销的非零差异转为校准")
    today = date.today()
    if item.unmatched_flow_ids or item.reconciled_on > today or item.reconciled_on > item.created_at.date():
        raise Validation("有未达流水或登记时对账日尚未到达，无法转为校准")
    assert_pool_usable(session, item.pool_id)
    if lock:
        session.execute(select(Pool.id).where(Pool.id == item.pool_id).with_for_update())
    if session.scalar(select(Reconciliation.id).where(
        Reconciliation.pool_id == item.pool_id, Reconciliation.adjust_balance.is_(True),
        Reconciliation.reconciled_on >= item.reconciled_on,
    ).limit(1)):
        raise Validation("该日或之后已有实盘校准，请核查原差异后核销")
    ids = _registration_ids(session, item)
    later = Cashflow.occurred_on > item.reconciled_on
    if ids is not None:
        later = later | ((Cashflow.occurred_on == item.reconciled_on) & Cashflow.id.not_in(ids))
    signed = case((Cashflow.direction == Direction.IN.value, Cashflow.amount), else_=-Cashflow.amount)
    subsequent = select(func.coalesce(func.sum(signed), 0)).where(
        Cashflow.pool_id == item.pool_id, Cashflow.deleted_at.is_(None), business_cashflow_filter(),
        Cashflow.occurred_on <= today, later,
    ).scalar_subquery()
    totals = account_totals_query([item.pool_id], as_of=today).subquery()
    current, net = session.execute(select(
        totals.c.income - totals.c.expense + totals.c.adjustment, subsequent,
    )).one()
    preview = CalibrationPreview(
        current_balance=to_money(current), projected_balance=to_money(item.statement_balance + net),
        statement_balance=item.statement_balance,
    )
    return item, ids, preview


def calibration_preview(session: Session, record_id: int, *, user: CurrentUser) -> CalibrationPreview:
    return _prepare(session, record_id, user, lock=False)[2]


def convert_to_calibration(
    session: Session, record_id: int, expected: CalibrationConfirm, *, user: CurrentUser, actor: str,
) -> Reconciliation:
    item, ids, preview = _prepare(session, record_id, user, lock=True)
    if preview.model_dump() != expected.model_dump():
        raise Validation("余额已变化，请重新预览后确认", details={"field": "calibration_preview"})
    if preview.current_balance == preview.projected_balance:
        raise Validation("差异已消除，无需校准，请核查后核销")
    item.adjust_balance = True
    item.calibration_flow_ids = ids
    item.status = ReconciliationStatus.RESOLVED.value
    item.resolved_at = now_second()
    item.resolved_by = item.updated_by = actor
    session.flush()
    record_audit(
        session, action=AuditAction.RECONCILIATION_RESOLVE, entity_type="reconciliation",
        entity_id=item.id, actor=actor, reason=item.reason,
        before={"status": "OPEN", "adjust_balance": False, "balance": str(preview.current_balance)},
        after={"status": item.status, "adjust_balance": True, "balance": str(preview.projected_balance),
               "pool_id": item.pool_id, "statement_balance": str(item.statement_balance),
               "reconciled_on": item.reconciled_on.isoformat(), "operation": "CALIBRATE"},
    )
    upsert_operation_operators(session, entity_type="reconciliation", entity_id=item.id,
                               operation_key="CALIBRATE", actor=actor, operator_user_ids=None,
                               occurred_at=item.resolved_at)
    return item
