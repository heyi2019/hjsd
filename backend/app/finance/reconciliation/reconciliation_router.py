"""资金对账 API。"""
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query
from sqlalchemy import literal_column, select
from sqlalchemy.orm import Session

from app.domain.trade_models.account_daily import READY_SQL

from app.core.database import get_db
from app.core.schemas import MAX_DATABASE_ID
from app.core.errors import NotFound, PermissionDenied
from app.core.security import (
    PERM_RECONCILIATION_CREATE,
    PERM_RECONCILIATION_RESOLVE,
    PERM_RECONCILIATION_CALIBRATE,
    PERM_RECONCILIATION_CORRECT,
    PERM_RECONCILIATION_READ,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.finance.reconciliation.internal_check import internal_check
from app.finance.reconciliation.corrections import correct_calibration, correction_history
from app.finance.reconciliation.calibrate import calibration_preview, convert_to_calibration
from app.finance.reconciliation.reconciliation_schemas import CalibrationConfirm, CalibrationCorrectionCreate, CalibrationPreview
from app.finance.reconciliation.reconciliation_schemas import ReconciliationPage, InternalCheck, BalanceSnapshotOut, ReconciliationCreate, ReconciliationOut, ReconciliationPreview, ReconciliationResolve
from app.finance.reconciliation.queries import (
    list_balance_snapshots as finance_list_balance_snapshots,
    reconciliation_page,
)
from app.finance.reconciliation.create import _system_balance_as_of, create_reconciliation as finance_create_reconciliation
from app.domain.foundation import Pool
from app.finance.reconciliation.resolve import resolve_reconciliation as finance_resolve_reconciliation
from app.shared.operation_operators import list_operation_operators_bulk
from app.shared.report_snapshot import report_snapshot
from app.shared.user_identity import actor_display_names

from app.core.actor import actor_name as _actor
from app.finance.reconciliation.output import _reconciliation_out, reason_history

router = APIRouter(tags=["资金对账与划转"])
read_access = require_permissions(PERM_RECONCILIATION_READ)
record_access = require_permissions(PERM_RECONCILIATION_CREATE, PERM_RECONCILIATION_CALIBRATE, require_all=False)
resolve_access = require_permissions(PERM_RECONCILIATION_RESOLVE)
calibration_access = require_permissions(PERM_RECONCILIATION_READ, PERM_RECONCILIATION_CALIBRATE)
correction_access = require_permissions(PERM_RECONCILIATION_CORRECT)


# 百万流水独立核对会触发高成本 JIT。仅本次报表事务关闭编译，并固定鉴权与核对快照。
@router.get("/reconciliations/internal-check", response_model=InternalCheck, dependencies=[Depends(report_snapshot)])
def check_accounts(db: Session = Depends(get_db), user: CurrentUser = read_access) -> InternalCheck:
    return internal_check(db, user)


@router.get("/reconciliations/preview", response_model=ReconciliationPreview)
def preview_reconciliation(
    pool_id: int = Query(gt=0, le=MAX_DATABASE_ID),
    reconciled_on: date = Query(),
    db: Session = Depends(get_db),
    user: CurrentUser = read_access,
) -> ReconciliationPreview:
    enabled = None
    if user.can_see_pool(pool_id):
        enabled = db.scalar(select(literal_column(READY_SQL)).select_from(Pool).where(Pool.id == pool_id))
    if enabled is None:
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    return ReconciliationPreview(system_balance=_system_balance_as_of(db, pool_id, reconciled_on, use_daily=enabled))

@router.get("/reconciliations/page", response_model=ReconciliationPage)
def page_reconciliations(
    record_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    start: date | None = None,
    end: date | None = None,
    state: Literal["matched", "open", "resolved", "calibrated"] | None = None,
    pending_as_of: date | None = None,
    age: int | None = Query(default=None, ge=0, le=3),
    pool_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    limit: int = Query(default=10, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    user: CurrentUser = read_access,
) -> ReconciliationPage:
    items, total, totals, difference, aging = reconciliation_page(
        db, start=start, end=end, state=state, age=age, pending_as_of=pending_as_of,
        pool_id=pool_id, record_id=record_id, user=user, limit=limit, offset=offset,
    )
    operators = list_operation_operators_bulk(db, entity_type="reconciliation", entity_ids=[item.id for item in items])
    creators = actor_display_names(db, [item.created_by for item in items if item.created_by])
    history = correction_history(db, items)
    reasons = reason_history(db, items)
    rows = [_reconciliation_out(
        item, db, operation_operators=operators.get(str(item.id), []),
        creator_names=creators, corrections=history.get(item.id), reasons=reasons.get(item.id, {}),
    ) for item in items]
    return ReconciliationPage(aging=aging, open_difference=difference, totals=totals, items=rows, total=total, limit=limit, offset=offset)


@router.get("/balance-snapshots", response_model=list[BalanceSnapshotOut])
def list_balance_snapshots(
    pool_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    db: Session = Depends(get_db),
    user: CurrentUser = read_access,
) -> list[BalanceSnapshotOut]:
    """FIN-01-05：查询对账时即时固化的余额快照（只读历史台账）。"""
    items = finance_list_balance_snapshots(db, pool_id=pool_id, user=user)
    return [BalanceSnapshotOut.model_validate(item) for item in items]


@router.post("/reconciliations", response_model=ReconciliationOut, status_code=201)
def create_reconciliation(
    payload: ReconciliationCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = record_access,
) -> ReconciliationOut:
    required = PERM_RECONCILIATION_CALIBRATE if payload.adjust_balance else PERM_RECONCILIATION_CREATE
    if not user.has(required):
        raise PermissionDenied("当前角色无权执行该操作", details={"required": [required]})
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    item = finance_create_reconciliation(
        db,
        pool_id=payload.pool_id,
        reconciled_on=payload.reconciled_on,
        statement_balance=payload.statement_balance,
        adjust_balance=payload.adjust_balance,
        expected_system_balance=payload.expected_system_balance,
        unmatched_flow_ids=payload.unmatched_flow_ids,
        reason=payload.reason,
        note=payload.note,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        actor=_actor(user),
        user=user,
        proof_images=payload.proof_images,
    )
    return _reconciliation_out(item, db)


@router.post(
    "/reconciliations/{reconciliation_id}/resolve",
    response_model=ReconciliationOut,
)
def resolve_reconciliation(
    reconciliation_id: int,
    payload: ReconciliationResolve,
    db: Session = Depends(get_db),
    user: CurrentUser = resolve_access,
) -> ReconciliationOut:
    item = finance_resolve_reconciliation(
        db,
        reconciliation_id,
        actor=_actor(user),
        reason=payload.reason,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    return _reconciliation_out(item, db)


@router.get("/reconciliations/{reconciliation_id}/calibration-preview", response_model=CalibrationPreview)
def preview_calibration(
    reconciliation_id: Annotated[int, Path(gt=0, le=MAX_DATABASE_ID)],
    db: Session = Depends(get_db),
    user: CurrentUser = calibration_access,
) -> CalibrationPreview:
    return calibration_preview(db, reconciliation_id, user=user)


@router.post("/reconciliations/{reconciliation_id}/calibrate", response_model=ReconciliationOut)
def calibrate_reconciliation(
    reconciliation_id: Annotated[int, Path(gt=0, le=MAX_DATABASE_ID)],
    payload: CalibrationConfirm,
    db: Session = Depends(get_db),
    user: CurrentUser = calibration_access,
) -> ReconciliationOut:
    item = convert_to_calibration(db, reconciliation_id, payload, user=user, actor=_actor(user))
    return _reconciliation_out(item, db)


@router.post("/reconciliations/{reconciliation_id}/corrections", response_model=ReconciliationOut, status_code=201)
def correct_reconciliation_balance(
    reconciliation_id: Annotated[int, Path(gt=0, le=MAX_DATABASE_ID)],
    payload: CalibrationCorrectionCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = correction_access,
) -> ReconciliationOut:
    item = correct_calibration(
        db, reconciliation_id, actor=_actor(user), user=user,
        statement_balance=payload.statement_balance, expected_correction_id=payload.expected_correction_id,
        reason=payload.reason,
    )
    return _reconciliation_out(item, db, corrections=correction_history(db, [item])[item.id])
