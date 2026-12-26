"""需求登记与编辑时解析客户草稿并绑定档案。"""
from __future__ import annotations
from collections.abc import Mapping
from hashlib import sha256
from typing import Any
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.core.errors import Conflict, PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_CUSTOMER_CREATE, PERM_LEAD_CONVERT
from app.domain.parties import Customer, CustomerLead
from app.shared.scope import owner_scope_filter
from ..profiles.customer_ops.writes import create_customer
from .leads_queries import require_lead_customer_access
from .leads_writes import create_lead, update_lead


def resolve_lead_customer(session: Session, draft: Mapping[str, str], user: CurrentUser, *, allow_reuse: bool = True) -> int:
    require_lead_customer_access(user)
    if not user.has(PERM_CUSTOMER_CREATE):
        raise PermissionDenied("当前角色无权新建客户")
    name = draft["display_name"].strip()
    if not name:
        raise Validation("客户名称必填")
    lock_key = int.from_bytes(sha256(f"order-customer:{name}".encode()).digest()[:8], "big", signed=True)
    session.execute(select(func.pg_advisory_xact_lock(lock_key)))
    query = select(Customer).where(Customer.display_name == name)
    scope = owner_scope_filter(Customer.owner_id, user, session)
    if scope is not None:
        query = query.where(scope)
    matches = session.scalars(query.order_by(Customer.id).with_for_update()).all()
    if matches:
        if len(matches) != 1 or matches[0].status != "ACTIVE":
            raise Conflict("存在同名客户，请搜索并选择已有客户")
        if not allow_reuse:
            # 草稿只确认新建。两次提交之间出现同名档案时不能将确认移到另一位客户。
            raise Conflict(f"同名客户 {matches[0].customer_no} 已存在，请搜索并选择已有客户后重新核对订单")
        return matches[0].id
    customer = create_customer(session, display_name=name, source=draft["source"],
        owner_id=None if user.is_admin or user.owner_scope == "ALL" else user.id, actor=user.username)
    return customer.id


def create_lead_with_customer(session: Session, *, customer_input: Mapping[str, str] | None, user: CurrentUser, **values: Any) -> CustomerLead:
    if customer_input is not None and values.get("customer_id") is not None:
        raise Validation("请选择已有客户或新建客户")
    with session.begin_nested():
        if customer_input is not None:
            values["customer_id"] = resolve_lead_customer(session, customer_input, user)
        return create_lead(session, user=user, **values)


def update_lead_with_customer(session: Session, lead_id: int, *, customer_input: Mapping[str, str] | None,
                              conversion: Mapping[str, Any] | None, user: CurrentUser, **values: Any) -> CustomerLead:
    if customer_input is not None and values.get("customer_id") is not None:
        raise Validation("请选择已有客户或新建客户")
    if conversion is not None and not user.has(PERM_LEAD_CONVERT):
        raise PermissionDenied("修改关联订单需要需求转单权限")
    with session.begin_nested():
        if customer_input is not None:
            values["customer_id"] = resolve_lead_customer(session, customer_input, user, allow_reuse=conversion is None)
        if conversion is not None:
            conversion = dict(conversion)
            confirmed_input = conversion.pop("confirmed_customer_input", None)
            if customer_input is not None:
                # 首次询问后新建档案会回滚，重试将分配新 ID。只将同一份已核对的草稿绑定到本次客户。
                conversion["confirmed_customer_id"] = values["customer_id"] if confirmed_input == customer_input else None
        return update_lead(session, lead_id, user=user, conversion=conversion, **values)
