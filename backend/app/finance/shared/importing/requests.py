"""工作室收支与历史工资导入的文件上传和幂等回执。"""
from collections.abc import Callable

from fastapi import UploadFile
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import CurrentUser
from app.finance.shared.importing.history import ImportDraft
from app.finance.shared.importing.workbook import MAX_FILE_BYTES
from app.shared.idempotency import complete_idempotency, reserve_idempotency


class ImportReceipt(BaseModel):
    count: int


async def read_upload(file: UploadFile) -> bytes:
    if not (file.filename or "").lower().endswith(".xlsx"):
        raise Validation("请选择 .xlsx 文件")
    return await file.read(MAX_FILE_BYTES + 1)


def execute_once(
    db: Session, user: CurrentUser, content: bytes, *,
    scope: str, idempotency_key: str, write_import: Callable[[Session, CurrentUser, bytes], int],
) -> ImportReceipt:
    draft = ImportDraft.from_content(content)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=scope, key=idempotency_key, payload=draft,
    )
    if replay is not None:
        return ImportReceipt.model_validate(replay)
    result = ImportReceipt(count=write_import(db, user, content))
    complete_idempotency(record, result)
    return result
