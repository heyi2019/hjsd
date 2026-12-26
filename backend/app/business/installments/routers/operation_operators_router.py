"""分期操作人更正入口。"""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.business.installments.schemas.operations import OperationOperatorsUpdateIn
from app.business.installments.schemas.outputs import InstallmentOut
from app.core.database import get_db
from app.core.security import CurrentUser, PERM_ORDER_UPDATE, PERM_INSTALLMENT_READ
from app.settings.auth.session import require_permissions

from ..operation_operators import change_operation_operators
from .responses import installment_output


router = APIRouter(tags=["HS-01 分期合约"])


@router.put(
    "/installments/{installment_id}/operation-operators/{operation_key}",
    response_model=InstallmentOut,
)
def update_installment_operation_operators(
    installment_id: int,
    operation_key: str,
    payload: OperationOperatorsUpdateIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_ORDER_UPDATE, PERM_INSTALLMENT_READ),
) -> InstallmentOut:
    """详情页只更新动作操作人，不改建单人和动作发生时间。"""
    item, audits = change_operation_operators(db, installment_id, operation_key, payload, user)
    return installment_output(db, item, user, audits=audits)
