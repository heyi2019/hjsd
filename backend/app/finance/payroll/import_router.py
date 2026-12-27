"""历史工资 Excel 导入 API。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Validation
from app.core.security import CurrentUser, PERM_ORDER_CREATE, PERM_ORDER_IMPORT, PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_MANAGE
from app.finance.import_history import ImportDraft
from app.finance.payroll.importing import SCOPE, ImportPreview, prepare_import, references, write_import
from app.finance.import_workbook import MAX_FILE_BYTES
from app.finance.payroll.import_workbook import template
from app.settings.auth.session import require_permissions
from app.shared.idempotency import complete_idempotency, reserve_idempotency

router = APIRouter(prefix="/payroll-imports", tags=["历史工资导入"])
_access = require_permissions(PERM_ORDER_IMPORT, PERM_ORDER_CREATE, PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_MANAGE)


class ImportReceipt(BaseModel):
    count: int


async def _upload(file: UploadFile) -> bytes:
    if not (file.filename or "").lower().endswith(".xlsx"):
        raise Validation("请选择 .xlsx 文件")
    return await file.read(MAX_FILE_BYTES + 1)


@router.get("/template", response_class=Response)
def download_template(db: Session = Depends(get_db), user: CurrentUser = _access) -> Response:
    periods, employees, projects = references(db)
    return Response(template(periods=periods, employees=list(employees), projects=list(projects)), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@router.post("/preview")
def preview_import(content: Annotated[bytes, Depends(_upload)], db: Session = Depends(get_db),
                   user: CurrentUser = _access) -> ImportPreview:
    return prepare_import(db, user, content)[0]


@router.post("/execute")
def execute_import(content: Annotated[bytes, Depends(_upload)],
                   idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
                   db: Session = Depends(get_db), user: CurrentUser = _access) -> ImportReceipt:
    draft = ImportDraft.from_content(content)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=SCOPE, key=idempotency_key, payload=draft,
    )
    if replay is not None:
        return ImportReceipt.model_validate(replay)
    result = ImportReceipt(count=write_import(db, user, content))
    complete_idempotency(record, result)
    return result
