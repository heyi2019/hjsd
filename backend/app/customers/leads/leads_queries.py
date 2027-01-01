"""客户需求读取、筛选和统计。"""
from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from zoneinfo import ZoneInfo
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.like_pattern import like_contains
from app.core.security import CurrentUser, PERM_CUSTOMER_READ
from app.domain.enums import LeadStatus, OrderStatus
from app.domain.parties import Customer, CustomerLead, OrderCustomerRole
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.shared.scope import order_scope_filter, owner_scope_filter
from ..shared.party_fields import apply_created_range

TodoFilter = Literal["ALL", "TODAY", "OVERDUE", "UNASSIGNED", "UNDATED"]


def require_lead_customer_access(user: CurrentUser | None) -> None:
    if user is not None and not user.has(PERM_CUSTOMER_READ):
        raise PermissionDenied("选择客户需要客户档案查看权限")


def get_lead(
    session: Session, lead_id: int | str, user: CurrentUser | None = None, *, for_update: bool = False
) -> CustomerLead:
    identity = CustomerLead.lead_no if isinstance(lead_id, str) else CustomerLead.id
    stmt = select(CustomerLead).where(identity == lead_id)
    scope = owner_scope_filter(CustomerLead.owner_id, user, session) if user is not None else None
    if scope is not None:
        stmt = stmt.where(scope)
    if for_update:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    lead = session.scalar(stmt)
    if lead is None:
        raise NotFound("客户需求不存在", details={"lead_no" if isinstance(lead_id, str) else "lead_id": lead_id})
    return lead


def list_lead_order_options(session: Session, lead_id: int, user: CurrentUser, keyword: str) -> list[str]:
    lead = get_lead(session, lead_id, user)
    stmt = select(Order.order_no).where(Order.status != OrderStatus.CANCELLED.value)
    if not keyword.strip():
        stmt = stmt.where(Order.id.in_(
            select(OrderCustomerRole.order_id).where(OrderCustomerRole.customer_id == lead.customer_id)
        ))
    scope = order_scope_filter(user, session)
    if scope is not None:
        stmt = stmt.where(scope)
    if keyword.strip():
        stmt = stmt.where(Order.order_no.startswith(keyword.strip().upper(), autoescape=True))
    return list(session.scalars(stmt.order_by(Order.trade_date.desc(), Order.id.desc()).limit(50)))


def _lead_list_stmt(
    session: Session,
    *,
    customer_id: int | None = None,
    status: str | None = None,
    keyword: str | None = None,
    user: CurrentUser | None = None,
    todo: TodoFilter | None = None,
    created_from: date | None = None,
    created_to: date | None = None,
):
    stmt = apply_created_range(select(CustomerLead), CustomerLead.created_at, created_from, created_to)
    if todo:
        if user is None:
            raise Validation("我的待办需要登录员工")
        assigned = CustomerLead.followup_user_id.is_(None) if todo == "UNASSIGNED" else CustomerLead.followup_user_id == user.id
        stmt = stmt.where(assigned, CustomerLead.status == LeadStatus.OPEN.value)
        today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
        if todo == "TODAY":
            stmt = stmt.where(CustomerLead.next_followup_date == today)
        elif todo == "UNDATED":
            stmt = stmt.where(CustomerLead.next_followup_date.is_(None))
        elif todo == "OVERDUE":
            stmt = stmt.where(CustomerLead.next_followup_date < today)
    if customer_id is not None:
        stmt = stmt.where(CustomerLead.customer_id == customer_id)
    if status is not None:
        try:
            LeadStatus(status)
        except ValueError as exc:
            raise Validation(
                f"需求状态必须为 {LeadStatus.values()}",
                details={"field": "status", "value": status},
            ) from exc
        stmt = stmt.where(CustomerLead.status == status)
    if keyword:
        pattern, escape = like_contains(keyword)
        stmt = stmt.where(
            or_(
                CustomerLead.lead_no.ilike(pattern, escape=escape),
                CustomerLead.target.ilike(pattern, escape=escape),
                CustomerLead.customer_id.in_(select(Customer.id).where(or_(
                    Customer.customer_no.ilike(pattern, escape=escape),
                    Customer.display_name.ilike(pattern, escape=escape),
                ))),
            )
        )
    if user is not None:
        scope = owner_scope_filter(CustomerLead.owner_id, user, session)
        if scope is not None:
            stmt = stmt.where(scope)
    return stmt


def _page_stmt(session: Session, *, limit: int, offset: int, sort_desc: bool, **filters):
    stmt = _lead_list_stmt(session, **filters)
    return stmt.order_by(*_lead_order(sort_desc, filters.get("todo"))).limit(limit).offset(offset)


def _lead_order(sort_desc, todo):
    ordering = [CustomerLead.next_followup_date.asc().nulls_last()] if todo else []
    ordering.extend(col.desc() if sort_desc else col.asc() for col in (CustomerLead.created_at, CustomerLead.id))
    return ordering


def list_leads(session: Session, *, customer_id: int | None = None, status: str | None = None,
               keyword: str | None = None, user: CurrentUser | None = None,
               limit: int, offset: int = 0, sort_desc: bool = True,
               created_from: date | None = None, created_to: date | None = None, todo: TodoFilter | None = None) -> list[CustomerLead]:
    stmt = _page_stmt(session, customer_id=customer_id, status=status, keyword=keyword, user=user, todo=todo,
                      created_from=created_from, created_to=created_to, limit=limit, offset=offset, sort_desc=sort_desc)
    return list(session.scalars(stmt))


def lead_page(session: Session, *, limit: int, offset: int, sort_desc: bool, **filters):
    """两侧均按主键关联，无客户或跟进人时仍保留原需求及其分页位置。"""
    stmt = _page_stmt(session, limit=limit, offset=offset, sort_desc=sort_desc, **filters)
    # 计数和排序只传递需求主键，客户和员工信息限制到当前页。
    # 普通页独立计数，让有序扫描拿够一页即可停止。复杂检索只执行一次。
    total = func.count().over()
    if not filters.get("keyword") and not filters.get("todo"):
        filtered = stmt.order_by(None).limit(None).offset(None)
        total = filtered.with_only_columns(func.count(CustomerLead.id)).correlate(None).scalar_subquery()
    page = stmt.with_only_columns(CustomerLead.id, total.label("total")).subquery()
    stmt = (select(CustomerLead, Customer.display_name, Customer.status, User.display_name, page.c.total)
            .join(page, page.c.id == CustomerLead.id)
            .outerjoin(Customer, Customer.id == CustomerLead.customer_id)
            .outerjoin(User, User.id == CustomerLead.followup_user_id)
            .order_by(*_lead_order(sort_desc, filters.get("todo"))))
    rows = session.execute(stmt).all()
    # 请求的页码已越界时窗口没有行，仍要返回总数供列表纠正页码。
    total = rows[0][-1] if rows else (summarize_leads(session, **filters)["total_count"] if offset else 0)
    return rows, total


def summarize_leads(session: Session, *, user: CurrentUser | None = None, customer_id: int | None = None,
                    status: str | None = None, keyword: str | None = None,
                    created_from: date | None = None, created_to: date | None = None, todo: TodoFilter | None = None,
                    include_due_counts: bool = False) -> dict[str, int]:
    """Return total and open lead counts within the same owner scope as the list."""
    filtered = _lead_list_stmt(session, customer_id=customer_id, status=status, keyword=keyword, user=user, todo=todo,
                               created_from=created_from, created_to=created_to).subquery()
    if include_due_counts:
        today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
        due = filtered.c.next_followup_date
        counts = session.execute(select(func.count().label("total_count"),
            func.count().filter(filtered.c.status == LeadStatus.OPEN.value).label("open_count"),
            func.count().filter(due == today).label("today_count"),
            func.count().filter(due < today).label("overdue_count")).select_from(filtered)).mappings().one()
        return dict(counts)
    stmt = select(filtered.c.status, func.count(filtered.c.id)).group_by(filtered.c.status)
    counts = dict(session.execute(stmt).all())
    return {
        "total_count": sum(counts.values()),
        "open_count": counts.get(LeadStatus.OPEN.value, 0),
    }
