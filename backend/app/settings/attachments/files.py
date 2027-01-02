"""附件文件落盘与安全路径解析。"""
from __future__ import annotations

import logging
import tempfile
from pathlib import Path

from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.settings import get_settings
from app.domain.attachments import Attachment
from app.settings.attachments.storage import track_file


def _storage_root() -> Path:
    root = get_settings().attachment_storage_path
    root.mkdir(parents=True, exist_ok=True)
    return root


def attachment_path(item: Attachment) -> Path:
    root = _storage_root().resolve()
    path = (root / item.storage_key).resolve()
    if root not in path.parents:
        raise Validation("附件存储路径无效")
    if not path.is_file():
        raise NotFound("附件文件不存在", details={"attachment_id": item.id})
    return path


def store_file(session: Session, payload: bytes) -> Path:
    output = tempfile.NamedTemporaryFile(prefix="attachment-", dir=_storage_root(), delete=False)
    path = Path(output.name)
    try:
        # 缓冲区可能在关闭时才报错，关闭成功后才能交给事务管理。
        with output:
            output.write(payload)
        track_file(session, path)
    except BaseException:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            logging.getLogger(__name__).exception("未能清理写入失败的附件 %s", path.name)
        raise
    return path
