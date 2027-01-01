"""库存账号的数据可见范围，供库存和工作台查询复用。"""
from __future__ import annotations

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.shared.scope import owner_scope_ids
from app.shared.user_identity import actor_names


def account_visibility_filter(session: Session, user: CurrentUser | None):
    """按账号创建人或关联订单的负责人限制可见范围。"""
    if user is None or user.is_admin or user.owner_scope == "ALL":
        return None
    visible_owner_ids = owner_scope_ids(session, user) or {user.id}
    linked_to_visible_order = select(Order.account_id).where(
        Order.account_id.is_not(None), Order.has_any_operator(visible_owner_ids)
    )
    return or_(Account.created_by.in_(actor_names(session, [user.username])), Account.id.in_(linked_to_visible_order))
