"""已保存业务、支付凭证的编辑范围与原子替换。"""
import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, PermissionDenied, Validation
from app.core.security import CurrentUser
from app.domain.attachments import Attachment
from app.domain.trade_models.cashflow import Cashflow
from . import deletion, reads, service
from .access import assert_permission, assert_visible, load_target


def proof_name(item: Attachment) -> str:
    prefix = {"order": "业务凭证", "cashflow": "支付凭证"}.get(item.entity_type)
    stem = item.file_name.rsplit(".", 1)[0]
    if not prefix or not re.fullmatch(prefix + r"-[1-9]\d*", stem):
        raise Validation("仅支持编辑支付凭证和业务凭证")
    return stem


def editable(session: Session, item: Attachment, user: CurrentUser) -> bool:
    proof_name(item)
    target = load_target(session, item.entity_type, item.entity_id)
    try:
        assert_permission(user, target, write=False)
        assert_permission(user, target, write=True)
    except PermissionDenied:
        return False
    return not (target.cashflow and target.cashflow.deleted_at)


def replace(session: Session, attachment_id: int, content: str, user: CurrentUser) -> Attachment:
    item = reads.get_attachment(session, attachment_id, user)
    stem = proof_name(item)
    if not editable(session, item, user):
        raise PermissionDenied("无权编辑该凭证")
    # 锁住原件；并发保存只能有一个新版本。文件校验或写入失败时整笔事务回滚。
    session.refresh(item, with_for_update=True)
    if item.deleted_at is not None:
        raise Conflict("凭证已变更，请重新打开")
    with session.begin_nested():
        replacement = service.create_attachment(
            session, entity_type=item.entity_type, entity_id=item.entity_id, file_name=stem,
            content_type="application/octet-stream", content_base64=content, user=user,
            validate_proof_media=True, allow_duplicate=True,
        )
        deletion.delete_attachment(session, item.id, user=user)
    return replacement


def append_payment(session: Session, number: str, content: str, user: CurrentUser) -> Attachment:
    target = load_target(session, "cashflow", number)
    assert_permission(user, target, write=False)
    assert_permission(user, target, write=True)
    assert_visible(session, user, target)
    flow = session.scalar(select(Cashflow).where(Cashflow.flow_no == number).with_for_update()
                          .execution_options(populate_existing=True))
    if flow is None or flow.deleted_at is not None:
        raise Conflict("流水已删除")
    names = session.scalars(select(Attachment.file_name).where(
        Attachment.entity_type == "cashflow", Attachment.entity_id == number, Attachment.deleted_at.is_(None),
    ))
    used = [int(match[1]) for name in names if (match := re.fullmatch(r"支付凭证-([1-9]\d*)\..+", name))]
    if len(used) >= 3:
        raise Validation("每笔流水最多保存 3 个支付凭证")
    return service.create_attachment(session, entity_type="cashflow", entity_id=number,
                                     file_name=f"支付凭证-{max(used, default=0) + 1}", user=user,
                                     content_type="application/octet-stream", content_base64=content,
                                     validate_proof_media=True, allow_duplicate=True)
