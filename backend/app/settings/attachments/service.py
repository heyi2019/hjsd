"""附件上传、关联权限、去重和审计。"""
from __future__ import annotations

import hashlib

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.security import PERM_INSTALLMENT_PAY, PERM_INSTALLMENT_SETTLE, PERM_INSTALLMENT_CANCEL
from app.core.security import PERM_ORDER_CANCEL, PERM_INVENTORY_CANCEL
from app.shared.audit import record_audit
from app.shared.games.game_knowledge import CATALOG_IMAGE
from app.core.errors import Conflict, ErrorCode, NotFound, PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_ORDER_SALE, PERM_ORDER_CREATE, PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST
from app.domain.attachments import Attachment
from app.domain.trade_models.order import Order
from app.domain.enums import AuditAction
from app.settings.attachments.access import assert_permission, assert_visible, load_target
from app.settings.attachments.proof_video import proof_video_type
from .files import store_file
from .validation import _decode_content, _validate_content, _validate_file, _image_type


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
    if proof_scope == "ORDER_CASHFLOW":
        flow = target.cashflow
        if (flow is None or target.order is None or flow.deleted_at is not None
                or flow.entry_source != "ORDER_CASHFLOW" or flow.source_type != "MANUAL"
                or flow.ledger_type != "BUSINESS" or not (user.is_admin or user.has(PERM_ORDER_EVENT_POST))):
            raise PermissionDenied("无权登记订单收支凭证")
    elif proof_scope is not None:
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
    path = store_file(session, payload)
    storage_key = path.name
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
