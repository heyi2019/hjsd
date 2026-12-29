"""附件、业务凭证及缩略图读取。"""
from __future__ import annotations

from io import BytesIO

from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.security import CurrentUser
from app.domain.attachments import Attachment
from app.shared.user_identity import own_actor_names
from app.settings.attachments.access import assert_permission, assert_visible, can_review_own_proof, load_target, visible_proof_keys
from .files import attachment_path


def list_proofs(session: Session, entity_type: str, identifiers: list[str], user: CurrentUser) -> list[Attachment]:
    """先按页查有效附件，仅对有附件的实体核验与下载一致的权限。"""
    if entity_type not in {"cashflow", "reconciliation"}:
        raise Validation("仅支持流水和对账凭证")
    rows = session.scalars(select(Attachment).where(
        Attachment.entity_type == entity_type, Attachment.entity_id.in_(identifiers),
        Attachment.deleted_at.is_(None),
    ).order_by(Attachment.created_at, Attachment.id)).all()
    visible, own_only = visible_proof_keys(session, user, entity_type, {row.entity_id for row in rows})
    uploaders = own_actor_names(session, user) if own_only else set()
    return [row for row in rows if row.entity_id in visible
            or (row.entity_id in own_only and row.created_by in uploaders)]


def proof_thumbnail(item: Attachment) -> bytes:
    if item.entity_type not in {"cashflow", "reconciliation"}:
        raise Validation("仅支持流水和对账凭证")
    try:
        with Image.open(attachment_path(item), formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > 40_000_000:
                raise Validation("图片过大")
            image.thumbnail((196, 196))
            output = BytesIO()
            ImageOps.exif_transpose(image).convert("RGB").save(output, "JPEG", quality=84)
            return output.getvalue()
    except (Image.DecompressionBombError, OSError, ValueError) as exc:
        raise Validation("无法生成凭证缩略图") from exc


def list_attachments(
    session: Session,
    *,
    entity_type: str,
    entity_id: str,
    user: CurrentUser,
) -> list[Attachment]:
    target = load_target(session, entity_type, entity_id)
    try:
        assert_permission(user, target, write=False)
    except PermissionDenied:
        if not can_review_own_proof(user, target):
            raise
        assert_visible(session, user, target)
        return list_proofs(session, target.entity_type, [target.entity_id], user)
    assert_visible(session, user, target)
    return list(
        session.scalars(
            select(Attachment)
            .where(
                Attachment.entity_type == target.entity_type,
                Attachment.entity_id == target.entity_id,
                Attachment.deleted_at.is_(None),
            )
            .order_by(Attachment.created_at, Attachment.id)
        ).all()
    )


def get_attachment(session: Session, attachment_id: int, user: CurrentUser) -> Attachment:
    item = session.get(Attachment, attachment_id)
    if item is None or item.deleted_at is not None:
        raise NotFound("附件不存在", details={"attachment_id": attachment_id})
    target = load_target(session, item.entity_type, item.entity_id)
    try:
        assert_permission(user, target, write=False)
    except PermissionDenied:
        if not can_review_own_proof(user, target) or item.created_by not in own_actor_names(session, user):
            raise
    assert_visible(session, user, target)
    return item
