"""工作室运营 Excel 导入 API。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser, PERM_ORDER_CREATE, PERM_ORDER_IMPORT, PERM_STUDIO_CREATE
from app.finance.shared.importing.requests import ImportReceipt, execute_once, read_upload
from app.finance.studio_import.history import SCOPE
from app.finance.studio_import.service import ImportPreview, prepare_import, references, write_import
from app.finance.studio_import.workbook import template
from app.settings.auth.session import require_permissions

router = APIRouter(prefix="/studio-imports", tags=["工作室运营导入"])
_access = require_permissions(PERM_ORDER_IMPORT, PERM_ORDER_CREATE, PERM_STUDIO_CREATE)


@router.get("/template", response_class=Response)
def download_template(db: Session = Depends(get_db), user: CurrentUser = _access) -> Response:
    refs = references(db, user)
    return Response(template(
        accounts=[(pool.code, pool.name) for pool in refs.pools.values()],
        categories=refs.categories,
    ), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@router.post("/preview")
def preview_import(content: Annotated[bytes, Depends(read_upload)], db: Session = Depends(get_db),
                   user: CurrentUser = _access) -> ImportPreview:
    return prepare_import(db, user, content)[0]


@router.post("/execute")
def execute_import(content: Annotated[bytes, Depends(read_upload)],
                   idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
                   db: Session = Depends(get_db), user: CurrentUser = _access) -> ImportReceipt:
    return execute_once(db, user, content, scope=SCOPE, idempotency_key=idempotency_key, write_import=write_import)
