"""团队游戏图标。只存重新编码的小尺寸缩略图，审计仅记录摘要。"""
import base64
import hashlib
from io import BytesIO

from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, Validation
from app.domain.enums import AuditAction
from app.domain.options import OptionSet
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import GAME_ICONS_CODE
from app.shared.options.option_store import ensure_locked, lock_existing


def icons(db: Session) -> dict[int, str]:
    rows = db.scalar(select(OptionSet.options).where(OptionSet.code == GAME_ICONS_CODE))
    return {row["id"]: row["image"] for row in rows or []}


def thumbnail(source: str) -> str:
    try:
        prefix, encoded = source.split(",", 1)
        with Image.open(BytesIO(base64.b64decode(encoded, validate=True)), formats=["PNG", "JPEG", "WEBP"]) as image:
            if prefix != f"data:{image.get_format_mimetype()};base64" or image.width != image.height or image.width > 512:
                raise ValueError
            output = BytesIO()
            image.convert("RGBA").resize((144, 144), Image.Resampling.LANCZOS).save(output, "WEBP", quality=88)
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise Validation("请上传有效的方形游戏图标") from exc
    return "data:image/webp;base64," + base64.b64encode(output.getvalue()).decode()


def change_icon(db: Session, game_id: int, change: dict, actor: str, *, deleting: bool = False) -> None:
    store = lock_existing(db, GAME_ICONS_CODE) if deleting else ensure_locked(db, GAME_ICONS_CODE, "游戏图标", actor)
    if not store:
        return
    images = {row["id"]: row["image"] for row in store.options or []}
    old = images.pop(game_id, None)
    if not deleting and old != change["expected"]:
        raise Conflict("图标已更新，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    new = thumbnail(change["image"]) if change.get("image") is not None else None
    if new == old:
        return
    if new:
        images[game_id] = new
    store.options = [{"id": key, "image": value} for key, value in images.items()]
    store.updated_by = actor
    db.flush()
    record_audit(db, action=AuditAction.GAME_TYPE_UPDATE, entity_type="GameTypeOption", entity_id=game_id,
                 actor=actor, before={"icon": hashlib.sha256(old.encode()).hexdigest() if old else None},
                 after={"icon": hashlib.sha256(new.encode()).hexdigest() if new else None})
