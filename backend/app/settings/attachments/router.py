"""SYS-01-03 订单详情附件接口。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from app.settings.attachments import deletion, files, ocr, proof_edits, reads, schemas, service, validation
from app.core.database import get_db
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.settings.auth.session import get_current_user

router = APIRouter(tags=["SYS-01-03 订单详情附件"])


@router.post("/attachments/ocr", response_model=schemas.ProofOcrOut)
def recognize_proof_amount(
    payload: schemas.ProofOcrIn,
    user: CurrentUser = Depends(get_current_user),
) -> schemas.ProofOcrOut:
    """本地 OCR 识别凭证图金额，供录入时辅助回填；结果由用户确认，不作为记账依据。"""
    result = ocr.recognize_amount(payload.image)
    return schemas.ProofOcrOut(
        text=result.text, amounts=list(result.amounts), requires_confirmation=result.requires_confirmation,
    )


@router.get("/attachments", response_model=schemas.AttachmentListOut)
def list_attachments(
    entity_type: str = Query(min_length=1, max_length=32),
    entity_id: str = Query(min_length=1, max_length=128),
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> schemas.AttachmentListOut:
    items = reads.list_attachments(
        db, entity_type=entity_type, entity_id=entity_id, user=user
    )
    return schemas.AttachmentListOut(
        items=[schemas.AttachmentOut.model_validate(item) for item in items],
        total=len(items),
    )


@router.get("/attachments/proofs", response_model=schemas.AttachmentListOut)
def list_proofs(
    entity_type: str,
    entity_id: list[str] = Query(min_length=1, max_length=100),
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> schemas.AttachmentListOut:
    rows = reads.list_proofs(db, entity_type, entity_id, user)
    return schemas.AttachmentListOut(items=[schemas.AttachmentOut.model_validate(row) for row in rows], total=len(rows))


@router.get(
    "/attachments/{attachment_id}/thumbnail",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {"schema": {"type": "string", "format": "binary"}}}}},
)
def proof_thumbnail(
    attachment_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> Response:
    item = reads.get_attachment(db, attachment_id, user)
    return Response(reads.proof_thumbnail(item), media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})


@router.post("/attachments", response_model=schemas.AttachmentOut, status_code=201)
def create_attachment(
    payload: schemas.AttachmentCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> schemas.AttachmentOut:
    item = service.create_attachment(
        db,
        entity_type=payload.entity_type,
        entity_id=payload.entity_id,
        file_name=payload.file_name,
        content_type=payload.content_type,
        content_base64=payload.content_base64,
        allow_duplicate=payload.allow_duplicate,
        user=user,
    )
    return schemas.AttachmentOut.model_validate(item)


@router.post("/attachments/game-catalog/{entry_id}/image", response_model=schemas.AttachmentOut, status_code=201)
async def upload_catalog_image(
    entry_id: int,
    request: Request,
    file_name: str = Query(min_length=1, max_length=255),
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> schemas.AttachmentOut:
    content = bytearray()
    async for chunk in request.stream():
        if len(content) + len(chunk) > validation.MAX_ATTACHMENT_BYTES:
            raise Validation("附件大小不能超过 20MB", details={"field": "file", "max_bytes": validation.MAX_ATTACHMENT_BYTES})
        content.extend(chunk)

    def save() -> schemas.AttachmentOut:
        item = service.create_attachment(
            db,
            entity_type="game_catalog",
            entity_id=str(entry_id),
            file_name=file_name,
            content_type=request.headers.get("content-type", "application/octet-stream"),
            content_bytes=bytes(content),
            allow_duplicate=True,
            user=user,
        )
        return schemas.AttachmentOut.model_validate(item)

    return await run_in_threadpool(save)


@router.get("/attachments/{attachment_id}/download")
def download_attachment(
    attachment_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> FileResponse:
    item = reads.get_attachment(db, attachment_id, user)
    return FileResponse(
        files.attachment_path(item),
        media_type=item.content_type,
        filename=item.file_name,
    )


@router.post("/attachments/cashflow/{number}/proof", response_model=schemas.AttachmentOut, status_code=201)
def add_payment_proof(number: str, payload: schemas.ProofReplacement,
                      db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)):
    return schemas.AttachmentOut.model_validate(proof_edits.append_payment(db, number, payload.content_base64, user))


@router.get("/attachments/{attachment_id}/proof", response_model=schemas.SavedProofOut)
def saved_proof(attachment_id: int, db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)):
    item = reads.get_attachment(db, attachment_id, user)
    return schemas.SavedProofOut(**schemas.AttachmentOut.model_validate(item).model_dump(),
                                 can_edit=proof_edits.editable(db, item, user))


@router.put("/attachments/{attachment_id}/proof", response_model=schemas.AttachmentOut)
def replace_proof(attachment_id: int, payload: schemas.ProofReplacement,
                  db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)):
    return schemas.AttachmentOut.model_validate(proof_edits.replace(db, attachment_id, payload.content_base64, user))


@router.delete("/attachments/{attachment_id}", response_model=schemas.AttachmentOut)
def delete_attachment(
    attachment_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> schemas.AttachmentOut:
    item = deletion.delete_attachment(db, attachment_id, user=user)
    return schemas.AttachmentOut.model_validate(item)


__all__ = ["router"]
