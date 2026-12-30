"""客户档案查询：列表语句、分页、计数与统计。"""
from __future__ import annotations
from datetime import date
from collections.abc import Sequence
from sqlalchemy import Integer, any_, cast, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session
from app.core.like_pattern import like_contains
from app.core.security import CurrentUser, PERM_WECHAT_READ
from app.shared.scope import owner_scope_filter, owner_scope_ids, wechat_owner_ids
from app.core.errors import NotFound
from app.domain.parties import Customer
from app.domain.wechat import WechatConversation, WechatConversationCustomer
from app.shared.orders.order_filters import order_customer_ids
from app.shared.user_identity import actor_names
from app.customers.shared.party_fields import apply_created_range, creation_counts
from app.customers.shared.wechat_contact_identity import is_contact_uid


def get_customer_wechat_uids(
    session: Session, customer_ids: Sequence[int], user: CurrentUser,
) -> dict[int, list[str]]:
    """按当前可见的客户和私信关联批量取 UID，不使用手填微信号或聊天正文。"""
    if not customer_ids or not user.can_read_customer_contacts() or not user.has(PERM_WECHAT_READ):
        return {}
    links = WechatConversationCustomer
    chat = WechatConversation
    stmt = (
        select(links.customer_id, chat.account, chat.source_id)
        .join(chat, chat.id == links.conversation_id)
        .where(links.customer_id == any_(cast(list(customer_ids), ARRAY(Integer))), chat.kind == "PRIVATE")
    )
    owners = wechat_owner_ids(session, user)
    if owners is not None:
        stmt = stmt.where(chat.owner_id.in_(owners))
    scope = owner_scope_filter(Customer.owner_id, user, session)
    if scope is not None:
        stmt = stmt.join(Customer, Customer.id == links.customer_id).where(scope)
    grouped: dict[int, set[str]] = {}
    for customer_id, account, source_id in session.execute(stmt):
        if is_contact_uid(account, source_id):
            grouped.setdefault(customer_id, set()).add(source_id)
    return {customer_id: sorted(uids) for customer_id, uids in grouped.items()}


def visible_customers(session: Session, user: CurrentUser | None):
    stmt = select(Customer)
    if user is not None:
        scope = owner_scope_filter(Customer.owner_id, user, session)
        if scope is not None:
            stmt = stmt.where(scope)
    return stmt


def _customer_list_stmt(
    *, keyword: str | None, status: str | None, created_by: Sequence[str] | None,
    user: CurrentUser | None, session: Session, mine_orders: bool = False,
    trade_date_from: date | None = None, trade_date_to: date | None = None,
    created_from: date | None = None, created_to: date | None = None,
):
    stmt = apply_created_range(visible_customers(session, user), Customer.created_at, created_from, created_to)
    if mine_orders:
        if user is None:
            raise ValueError("我的订单筛选需要当前用户")
        stmt = stmt.where(Customer.id.in_(order_customer_ids(
            session, trade_date_from=trade_date_from, trade_date_to=trade_date_to, user=user, mine=True,
        )))
    if status:
        stmt = stmt.where(Customer.status == status)
    if created_by:
        stmt = stmt.where(Customer.created_by.in_(actor_names(session, created_by)))
    if keyword:
        pattern, escape = like_contains(keyword)
        columns = [Customer.display_name, Customer.customer_no]
        if user is None or user.can_read_customer_contacts():
            columns.extend((Customer.phone, Customer.wechat, Customer.qq))
        stmt = stmt.where(or_(*(column.like(pattern, escape=escape) for column in columns)))
    return stmt


def _customer_order(descending: bool):
    return (Customer.created_at.desc(), Customer.id.desc()) if descending else (Customer.created_at.asc(), Customer.id.asc())


def list_customers(
    session: Session, *, keyword: str | None = None, status: str | None = None,
    exact_name: str | None = None,
    created_by: Sequence[str] | None = None, user: CurrentUser | None = None,
    limit: int | None = None, offset: int = 0, mine_orders: bool = False, sort_desc: bool = False,
    trade_date_from: date | None = None, trade_date_to: date | None = None,
    created_from: date | None = None, created_to: date | None = None,
) -> list[Customer]:
    stmt = _customer_list_stmt(
        keyword=keyword, status=status, created_by=created_by, user=user, session=session,
        mine_orders=mine_orders, trade_date_from=trade_date_from, trade_date_to=trade_date_to,
        created_from=created_from, created_to=created_to,
    )
    if exact_name is not None:
        stmt = stmt.where(Customer.display_name == exact_name)
    if limit is not None:
        stmt = stmt.limit(limit).offset(offset)
    return list(session.scalars(stmt.order_by(*_customer_order(sort_desc))).all())


def customer_page(
    session: Session, *, limit: int, offset: int = 0, sort_desc: bool = True,
    keyword: str | None = None, status: str | None = None,
    created_by: Sequence[str] | None = None, user: CurrentUser | None = None, mine_orders: bool = False,
    trade_date_from: date | None = None, trade_date_to: date | None = None,
    created_from: date | None = None, created_to: date | None = None,
) -> tuple[list[Customer], int]:
    stmt = _customer_list_stmt(
        keyword=keyword, status=status, created_by=created_by, user=user, session=session,
        mine_orders=mine_orders, trade_date_from=trade_date_from, trade_date_to=trade_date_to,
        created_from=created_from, created_to=created_to,
    )
    # 本人订单和模糊搜索只执行一次筛选。普通列表保留分页索引和独立计数路径。
    count = select(func.count()).select_from(stmt.subquery())
    total = func.count().over() if mine_orders or keyword else count.scalar_subquery()
    page = stmt.add_columns(total).order_by(*_customer_order(sort_desc))
    rows = session.execute(page.limit(limit).offset(offset)).all()
    if not rows:
        return [], int(session.scalar(count) or 0) if offset else 0
    return [customer for customer, _ in rows], rows[0][1]


def summarize_customers(
    session: Session,
    *,
    today_date: date,
    keyword: str | None = None,
    status: str | None = None,
    created_by: Sequence[str] | None = None,
    user: CurrentUser | None = None,
    mine_orders: bool = False,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    created_from: date | None = None,
    created_to: date | None = None,
) -> dict[str, int]:
    """Summarize the same customer scope as the list, using the caller's local date."""
    scope = _customer_list_stmt(
        keyword=keyword, status=status, created_by=created_by, user=user, session=session,
        mine_orders=mine_orders, trade_date_from=trade_date_from, trade_date_to=trade_date_to,
        created_from=created_from, created_to=created_to,
    ).subquery()
    counts = select(*creation_counts(scope.c.created_at, today_date)).select_from(scope)
    return dict(session.execute(counts).mappings().one())


def get_customer(session: Session, customer_id: int, user: CurrentUser | None = None, *, for_update: bool = False, key_share: bool = False) -> Customer:
    if for_update or key_share:
        stmt = visible_customers(session, user).where(Customer.id == customer_id)
        customer = session.scalar(
            stmt.with_for_update(read=key_share, key_share=key_share).execution_options(populate_existing=True)
        )
    else:
        customer = session.get(Customer, customer_id)
    if customer is None:
        raise NotFound(f"客户 {customer_id} 不存在", details={"customer_id": customer_id})
    if not (for_update or key_share) and user is not None and user.owner_scope != "ALL" and not user.is_admin:
        visible_ids = owner_scope_ids(session, user)
        if customer.owner_id not in (visible_ids or set()):
            raise NotFound(f"客户 {customer_id} 不存在", details={"customer_id": customer_id})
    return customer
