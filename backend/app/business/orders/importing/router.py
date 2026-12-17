"""订单导入模板和只读预检。"""
from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import NotFound, Validation
from app.core.schemas import PageOut
from app.core.security import CurrentUser, PERM_ORDER_CREATE
from app.domain.foundation import Pool
from app.settings.auth.session import require_permissions
from app.settings.lists.file_response import XLSX_MEDIA_TYPE, file_response

from app.business.orders.importing.parsing.parser import MAX_FILE_BYTES
from .execute import execute_order_import
from .preview.editing import apply_import_edits, preview_edited_orders, read_edited_tables, read_import_tables
from .preview.workbooks import find_workbook, remember_workbook
from .schemas import ImportHistoryOut, ImportPreviewOut, ImportResultOut
from .history.batches import list_imports
from .history.revert import revert_import
from app.business.orders.importing.templates.template import build_order_import_template
from app.business.orders.importing.templates.template_choices import active_template_options

router = APIRouter(prefix="/order-imports", tags=["订单导入"])
_create_orders = require_permissions(PERM_ORDER_CREATE)


@router.get("/history", response_model=PageOut[ImportHistoryOut] | list[ImportHistoryOut])
def order_import_history(
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int | None = Query(default=None, ge=0),
    db: Session = Depends(get_db),
    user: CurrentUser = _create_orders,
):
    """未指定分页参数时返回全部可见批次。指定任一参数时返回分页结果。"""
    if limit is None and offset is not None:
        limit = 10
    offset = offset or 0
    items, total = list_imports(db, user, limit=limit, offset=offset)
    if limit is None:
        return items
    return PageOut[ImportHistoryOut](items=items, total=total, limit=limit, offset=offset)


@router.post("/history/{batch_id}/revert", response_model=ImportHistoryOut)
def order_import_revert(batch_id: int, db: Session = Depends(get_db), user: CurrentUser = _create_orders):
    return revert_import(db, batch_id, user)


@router.get("/template.xlsx")
def order_import_template(
    sections: list[str] = Query(default=[]),
    mapping: Annotated[str, Query(max_length=4096)] = "",
    db: Session = Depends(get_db),
    _user: CurrentUser = _create_orders,
):
    pools = db.scalars(select(Pool).where(Pool.status == "ACTIVE").order_by(Pool.code)).all()
    operators, games = active_template_options(db)
    content = build_order_import_template(
        set(sections), mapping=mapping,
        pool_codes=[pool.code for pool in pools if _user.can_see_pool(pool.id)],
        operators=operators, games=games,
    )
    return file_response(content, "订单导入模板.xlsx", XLSX_MEDIA_TYPE)


@router.post("/preview", response_model=ImportPreviewOut, response_model_exclude_none=True)
async def order_import_preview(
    request: Request,
    editable: bool = Form(False),
    file: UploadFile | None = File(None),
    workbook_ref: Annotated[str | None, Form(max_length=64)] = None,
    reuse_workbook: bool = Form(False),
    pool_id: int | None = Form(None, gt=0),
    existing: Literal["skip", "update", "inventory"] = Form(...),
    sections: list[str] = Form(default=[]),
    edits: str = Form(""),
    mapping: Annotated[str, Form(max_length=4096)] = "",
    db: Session = Depends(get_db),
    user: CurrentUser = _create_orders,
):
    authorization = request.headers.get("authorization", "")
    if file is not None:
        try:
            content = await file.read(MAX_FILE_BYTES + 1)
        finally:
            await file.close()
        tables = await run_in_threadpool(read_import_tables, file.filename or "", content, mapping)
        workbook_ref = await run_in_threadpool(remember_workbook, user.id, authorization, mapping, tables) if reuse_workbook else None
    elif workbook_ref:
        tables = find_workbook(workbook_ref, user.id, authorization, mapping)
        if tables is None:
            raise NotFound("预检工作簿已失效，请重新上传", details={"workbook_expired": True})
    else:
        raise Validation("请选择订单导入文件")

    result = await run_in_threadpool(
        lambda: preview_edited_orders(
            db, apply_import_edits(tables, edits), editable=editable, edited=bool(edits),
            existing=existing, sections=set(sections), user=user, pool_id=pool_id,
        )
    )
    if workbook_ref:
        result["workbook_ref"] = workbook_ref
    return result


@router.post("/execute", response_model=ImportResultOut)
async def order_import_execute(
    numbering_token: str | None = Form(None),
    file: UploadFile = File(...),
    pool_id: int | None = Form(None, gt=0),
    existing: Literal["skip", "update", "inventory"] = Form(...),
    sections: list[str] = Form(default=[]),
    edits: str = Form(""),
    mapping: Annotated[str, Form(max_length=4096)] = "",
    db: Session = Depends(get_db),
    user: CurrentUser = _create_orders,
):
    try:
        content = await file.read(MAX_FILE_BYTES + 1)
        return await run_in_threadpool(
            lambda: execute_order_import(db, read_edited_tables(file.filename or "", content, edits, mapping), existing=existing,
                                         sections=set(sections), user=user, pool_id=pool_id, numbering_token=numbering_token, edited=bool(edits), file_name=file.filename or "订单文件")
        )
    finally:
        await file.close()
