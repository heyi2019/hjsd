"""订单导入回执绑定文件和预检选项，核单时重新检查批次和当前权限。"""
from hashlib import sha256

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, PermissionDenied
from app.core.security import CurrentUser
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.shared.idempotency import confirmed_response, reserve_idempotency
from app.shared.orders.order_access import assert_orders_visible
from .batches import _CREATE, _ENTITY, _REVERT


class ImportDraft(BaseModel):
    filename: str
    digest: str
    existing: str
    sections: list[str]
    pool_id: int | None
    edits: str
    mapping: str
    numbering_token: str | None
    expected_revision: str | None


def import_receipt(db: Session, user: CurrentUser, key: str, filename: str, content: bytes,
                   *, confirm: bool = False, **options):
    draft = ImportDraft(filename=filename, digest=sha256(content).hexdigest(), **options)
    args = dict(user_id=user.id, key=key, scope="order-imports/execute", payload=draft)
    if confirm:
        record, replay = None, confirmed_response(db, **args)
    else:
        record, replay = reserve_idempotency(db, **args)
    if replay is None:
        return record, None
    batch_id = replay["batch_id"]
    entry = db.scalar(select(AuditLog).where(
        AuditLog.id == batch_id, AuditLog.entity_type == _ENTITY, AuditLog.action == _CREATE,
    ))
    if not entry:
        raise NotFound("导入记录不存在")
    if db.scalar(select(AuditLog.id).where(AuditLog.entity_type == _ENTITY,
                 AuditLog.action == _REVERT, AuditLog.entity_id == str(batch_id))):
        raise Conflict("该导入批次已经撤回，请重新预检")
    numbers = set(entry.after_json["numbers"])
    orders = db.scalars(select(Order).where(Order.order_no.in_(numbers)).execution_options(populate_existing=True)).all()
    if len(orders) != len(numbers):
        raise Conflict("批次关联订单已发生变化，请核对导入历史")
    assert_orders_visible(db, orders, user)
    pools = db.scalars(select(Cashflow.pool_id).where(Cashflow.order_id.in_([o.id for o in orders])).distinct())
    if any(not user.can_see_pool(pool) for pool in pools):
        raise PermissionDenied("无权查看导入涉及的资金账户")
    return None, replay
