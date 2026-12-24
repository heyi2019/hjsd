"""业务附件服务：统一文件索引、权限、软删除与审计。"""
from __future__ import annotations

import base64
import binascii
import hashlib
import re
import tempfile
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.security import PERM_INSTALLMENT_PAY, PERM_INSTALLMENT_SETTLE, PERM_INSTALLMENT_CANCEL
from app.core.security import PERM_ORDER_CANCEL, PERM_INVENTORY_CANCEL
from app.shared.audit import record_audit
from app.shared.games.game_knowledge import CATALOG_IMAGE
from app.core.errors import Conflict, ErrorCode, NotFound, PermissionDenied, Validation
from app.core.time import now_second
from app.core.security import CurrentUser, PERM_ORDER_SALE, PERM_ORDER_CREATE, PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST
from app.core.settings import get_settings
from app.domain.attachments import Attachment
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.domain.enums import AuditAction
from app.settings.attachments.access import assert_permission, assert_visible, load_target, visible_proof_keys
from app.settings.attachments.storage import track_file
from app.settings.attachments.proof_video import proof_video_type


MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
_SAFE_FILENAME = re.compile(r"^[^/\\]+$")


def _storage_root() -> Path:
    root = get_settings().attachment_storage_path
    root.mkdir(parents=True, exist_ok=True)
    return root


def _decode_content(raw: str) -> bytes:
    value = raw.strip()
    if "," in value and value.lower().startswith("data:"):
        value = value.split(",", 1)[1]
    try:
        content = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise Validation("附件内容必须是有效的 Base64", details={"field": "content_base64"}) from exc
    return _validate_content(content, "content_base64")


def _validate_content(content: bytes, field: str) -> bytes:
    if not content:
        raise Validation("附件内容不能为空", details={"field": field})
    if len(content) > MAX_ATTACHMENT_BYTES:
        raise Validation(
            "附件大小不能超过 20MB",
            details={"field": field, "max_bytes": MAX_ATTACHMENT_BYTES},
        )
    return content


def _validate_file(file_name: str, content_type: str) -> tuple[str, str]:
    name = file_name.strip()
    content = content_type.strip().lower()
    if not _SAFE_FILENAME.fullmatch(name):
        raise Validation("附件文件名不能包含路径", details={"field": "file_name"})
    if not content:
        raise Validation("附件类型不能为空", details={"field": "content_type"})
    return name, content


def _image_type(payload: bytes, label: str) -> str:
    try:
        with Image.open(BytesIO(payload), formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > 40_000_000 or getattr(image, "is_animated", False):
                raise Validation(f"仅支持不超过 4000 万像素的静态{label}")
            image.load()
            return Image.MIME[image.format]
    except (Image.DecompressionBombError, OSError, SyntaxError, ValueError) as exc:
        raise Validation(f"请选择有效的 JPG、PNG 或 WebP {label}") from exc


def list_proofs(session: Session, entity_type: str, identifiers: list[str], user: CurrentUser) -> list[Attachment]:
    """先按页查有效附件，仅对有附件的实体核验与下载一致的权限。"""
    if entity_type not in {"cashflow", "reconciliation"}:
        raise Validation("仅支持流水和对账凭证")
    rows = session.scalars(select(Attachment).where(
        Attachment.entity_type == entity_type, Attachment.entity_id.in_(identifiers),
        Attachment.deleted_at.is_(None),
    ).order_by(Attachment.created_at, Attachment.id)).all()
    visible = visible_proof_keys(session, user, entity_type, {row.entity_id for row in rows})
    return [row for row in rows if row.entity_id in visible]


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
    assert_permission(user, target, write=False)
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


def _has_visible_duplicate(session: Session, digest: str, user: CurrentUser) -> bool:
    """Only disclose a duplicate when its existing attachment is readable by this user."""
    for existing in session.scalars(select(Attachment).where(
        Attachment.sha256 == digest, Attachment.deleted_at.is_(None),
    )):
        try:
            target = load_target(session, existing.entity_type, existing.entity_id)
            assert_permission(user, target, write=False)
            assert_visible(session, user, target)
        except (NotFound, PermissionDenied, Validation):
            continue
        return True
    return False


def attach_order_payment(session: Session, flow: Cashflow | None, images: list[str] | None, user: CurrentUser) -> None:
    if not images:
        return
    if flow is None:
        raise Validation("支付凭证必须关联本次流水")
    for index, image in enumerate(images, 1):
        create_attachment(session, entity_type="cashflow", entity_id=flow.flow_no, user=user,
                          file_name=f"支付凭证-{index}", content_type="application/octet-stream",
                          content_base64=image, order_payment=True, validate_proof_media=True, allow_duplicate=True)


def attach_sale_business_proofs(session: Session, order_id: int, proofs: list[str] | None, user: CurrentUser) -> None:
    if not proofs:
        return
    order = session.get(Order, order_id)
    if order is None:
        raise NotFound("售出订单不存在")
    for index, proof in enumerate(proofs, 1):
        create_attachment(session, entity_type="order", entity_id=order.order_no, user=user,
                          file_name=f"业务凭证-{index}", content_type="application/octet-stream",
                          content_base64=proof, sale_proof=True, validate_proof_media=True, allow_duplicate=True)


def attach_sale_proofs(session: Session, flow: Cashflow | None, proofs: list[str] | None, user: CurrentUser | None) -> None:
    if not proofs:
        return
    if flow is None or user is None:
        raise Validation("支付凭证必须关联售出收款流水")
    for index, proof in enumerate(proofs, 1):
        create_attachment(session, entity_type="cashflow", entity_id=flow.flow_no, user=user,
                          file_name=f"支付凭证-{index}", content_type="application/octet-stream",
                          content_base64=proof, sale_proof=True, validate_proof_media=True, allow_duplicate=True)


def create_attachment(
    session: Session,
    *,
    entity_type: str,
    entity_id: str,
    file_name: str,
    content_type: str,
    content_base64: str | None = None,
    content_bytes: bytes | None = None,
    user: CurrentUser,
    allow_duplicate: bool = False,
    creation_proof: bool = False,
    sale_proof: bool = False,
    order_payment: bool = False,
    proof_scope: str | None = None,
    validate_proof_media: bool = False,
) -> Attachment:
    target = load_target(session, entity_type, entity_id)
    if target.order is not None:
        # 导入撤回先锁订单再检查凭证。上传方持共享锁直至附件和审计提交。
        locked = session.scalar(select(Order).where(Order.id == target.order.id)
                                .with_for_update(read=True).execution_options(populate_existing=True))
        if locked is None:
            raise NotFound("附件关联的订单不存在")
        if target.entity_type != "order":
            target = load_target(session, entity_type, entity_id)
            if target.order is None or target.order.id != locked.id:
                raise Conflict("附件关联对象已变化，请刷新后重试")
    if proof_scope is not None:
        # 仅供本次业务事务的新流水使用，通用附件接口不接受这个参数。
        flow = target.cashflow
        required = {
            "INSTPAY": ("INSTALLMENT", "INSTALLMENT_PAYMENT", PERM_INSTALLMENT_PAY),
            "INSTSETTLE": ("INSTALLMENT", "INSTALLMENT_PAYMENT", PERM_INSTALLMENT_SETTLE),
            "INSTCANCEL": ("INSTALLMENT", "REFUND", PERM_INSTALLMENT_CANCEL),
            "INVCANCEL": ("INSTALLMENT", "REFUND", PERM_INSTALLMENT_CANCEL),
            "INVREBATE": ("ORDER_EVENT", "REBATE", PERM_ORDER_EVENT_POST),
        }.get(proof_scope)
        if (not required or flow is None or target.order is None or flow.deleted_at is not None
                or (flow.source_type, flow.category) != required[:2] or not (user.is_admin or user.has(required[2]))):
            raise PermissionDenied("无权登记该操作的凭证")
    elif order_payment:
        flow = target.cashflow
        if flow is None or target.order is None or flow.deleted_at is not None:
            raise PermissionDenied("无权登记此流水凭证")
        cost = flow.source_type == "ORDER" and flow.direction == "OUT" and user.has(PERM_ORDER_CREATE)
        refund = (flow.source_type == "ORDER_EVENT" and flow.category == "CANCEL"
                  and user.has(PERM_ORDER_EVENT_POST) and user.has_any((PERM_ORDER_CANCEL, PERM_INVENTORY_CANCEL)))
        if not (user.is_admin or cost or refund):
            raise PermissionDenied("无权登记此流水凭证")
    elif sale_proof:
        flow = target.cashflow
        sale_flow = (flow is not None and flow.direction == "IN" and flow.deleted_at is None
                     and (flow.source_type, flow.category) in {("ORDER_EVENT", "SELL"), ("INSTALLMENT", "INSTALLMENT_PAYMENT")})
        allowed = user.is_admin or (user.has(PERM_ORDER_SALE)
                                    and user.has_any((PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST)))
        if not allowed or target.order is None or (target.entity_type != "order" and not sale_flow):
            raise PermissionDenied("无权登记售出凭证")
    elif creation_proof:
        flow = target.cashflow
        buy_proof = (
            target.entity_type == "cashflow" and target.order is not None and flow is not None
            and flow.source_type == "ORDER_EVENT" and flow.category == "BUY" and flow.direction == "OUT"
            and flow.deleted_at is None and (user.is_admin or user.has_any((PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST)))
        )
        if (target.entity_type != "order" and not buy_proof) or not (user.is_admin or user.has(PERM_ORDER_CREATE)):
            raise PermissionDenied("无权登记建单凭证")
    else:
        assert_permission(user, target, write=True)
    assert_visible(session, user, target)
    name, content = _validate_file(file_name, content_type)
    payload = (_validate_content(content_bytes, "file") if content_bytes is not None
               else _decode_content(content_base64 or ""))
    if creation_proof or validate_proof_media:
        video = proof_video_type(payload)
        if video:
            content, extension = video
        else:
            content = _image_type(payload, "业务凭证图片或 MP4、MOV、WebM 视频")
            extension = content.split("/")[1]
        name += "." + extension
    elif target.entity_type == CATALOG_IMAGE:
        content = _image_type(payload, "参考图")
    digest = hashlib.sha256(payload).hexdigest()
    # Serialize identical uploads so two simultaneous requests cannot both skip the warning.
    lock_key = int.from_bytes(bytes.fromhex(digest[:16]), "big", signed=True)
    session.execute(select(func.pg_advisory_xact_lock(lock_key)))
    if target.entity_type == CATALOG_IMAGE:
        existing = session.scalar(select(Attachment).where(
            Attachment.entity_type == target.entity_type, Attachment.entity_id == target.entity_id,
            Attachment.deleted_at.is_(None), Attachment.sha256 == digest,
        ))
        if existing:
            return existing
    if not allow_duplicate and _has_visible_duplicate(session, digest, user):
        raise Conflict("已存在相同内容的附件，是否继续上传？", code=ErrorCode.DUPLICATE_ATTACHMENT)
    with tempfile.NamedTemporaryFile(prefix="attachment-", dir=_storage_root(), delete=False) as output:
        path = Path(output.name)
        try:
            output.write(payload)
        except Exception:
            path.unlink(missing_ok=True)
            raise
    storage_key = path.name
    try:
        track_file(session, path)
    except Exception:
        path.unlink(missing_ok=True)
        raise
    item = Attachment(
        entity_type=target.entity_type,
        entity_id=target.entity_id,
        file_name=name,
        storage_key=storage_key,
        content_type=content,
        size_bytes=len(payload),
        sha256=digest,
        created_by=user.username,
        updated_by=user.username,
    )
    try:
        session.add(item)
        session.flush()
        record_audit(
            session,
            action=AuditAction.ATTACHMENT_UPLOAD,
            entity_type=item.entity_type,
            entity_id=item.entity_id,
            actor=user.username,
            after={
                "attachment_id": item.id,
                "entity_type": item.entity_type,
                "entity_id": item.entity_id,
                "file_name": item.file_name,
                "size_bytes": item.size_bytes,
                "sha256": item.sha256,
            },
        )
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return item


def get_attachment(session: Session, attachment_id: int, user: CurrentUser) -> Attachment:
    item = session.get(Attachment, attachment_id)
    if item is None or item.deleted_at is not None:
        raise NotFound("附件不存在", details={"attachment_id": attachment_id})
    target = load_target(session, item.entity_type, item.entity_id)
    assert_permission(user, target, write=False)
    assert_visible(session, user, target)
    return item


def attachment_path(item: Attachment) -> Path:
    root = _storage_root().resolve()
    path = (root / item.storage_key).resolve()
    if root not in path.parents:
        raise Validation("附件存储路径无效")
    if not path.is_file():
        raise NotFound("附件文件不存在", details={"attachment_id": item.id})
    return path


def delete_attachment(
    session: Session, attachment_id: int, *, user: CurrentUser
) -> Attachment:
    item = session.get(Attachment, attachment_id, with_for_update=True, populate_existing=True)
    if item is None:
        raise NotFound("附件不存在", details={"attachment_id": attachment_id})
    target = load_target(session, item.entity_type, item.entity_id)
    assert_permission(user, target, write=False)
    assert_visible(session, user, target)
    assert_permission(user, target, write=True)
    if item.deleted_at is not None:
        return item
    item.deleted_at = now_second()
    item.updated_by = user.username
    session.flush()
    record_audit(
        session,
        action=AuditAction.ATTACHMENT_DELETE,
        entity_type=item.entity_type,
        entity_id=item.entity_id,
        actor=user.username,
        after={"attachment_id": item.id, "file_name": item.file_name, "deleted_at": item.deleted_at.isoformat()},
        reason="附件软删除，保留审计与文件追溯",
    )
    return item


__all__ = [
    "MAX_ATTACHMENT_BYTES",
    "attachment_path",
    "create_attachment",
    "delete_attachment",
    "get_attachment",
    "list_attachments",
]
