"""客户需求读取、筛选和统计。"""
from __future__ import annotations

from datetime import date
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.like_pattern import like_contains
from app.core.security import CurrentUser
from app.domain.enums import LeadStatus
from app.domain.parties import Customer, CustomerLead
from app.shared.scope import owner_scope_filter
from ._common import apply_created_range

def _get_lead_for_user(
    session: Session, lead_id: int, user: CurrentUser | None = None, *, for_update: bool = False
) -> CustomerLead:
    if for_update:
        stmt = select(CustomerLead).where(CustomerLead.id == lead_id)
        scope = owner_scope_filter(CustomerLead.owner_id, user, session) if user is not None else None
        if scope is not None:
            stmt = stmt.where(scope)
        lead = session.scalar(stmt.with_for_update().execution_options(populate_existing=True))
    else:
        lead = session.get(CustomerLead, lead_id)
    if lead is None:
        raise NotFound("客户需求不存在", details={"lead_id": lead_id})
    if user is not None:
        scope = owner_scope_filter(CustomerLead.owner_id, user, session)
        if scope is not None and not session.scalar(
            select(CustomerLead.id).where(CustomerLead.id == lead_id, scope)
        ):
            raise NotFound("客户需求不存在", details={"lead_id": lead_id})
    return lead


def get_lead(
    session: Session, lead_id: int, user: CurrentUser | None = None
) -> CustomerLead:
    return _get_lead_for_user(session, lead_id, user)


def _lead_list_stmt(
    session: Session,
    *,
    customer_id: int | None = None,
    status: str | None = None,
    keyword: str | None = None,
    user: CurrentUser | None = None,
    created_from: date | None = None,
    created_to: date | None = None,
):
    stmt = apply_created_range(select(CustomerLead), CustomerLead.created_at, created_from, created_to)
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


def list_leads(session: Session, *, customer_id: int | None = None, status: str | None = None,
               keyword: str | None = None, user: CurrentUser | None = None,
               limit: int | None = None, offset: int = 0, sort_desc: bool = True,
               created_from: date | None = None, created_to: date | None = None) -> list[CustomerLead]:
    stmt = _lead_list_stmt(session, customer_id=customer_id, status=status, keyword=keyword, user=user,
                           created_from=created_from, created_to=created_to)
    if limit is not None:
        stmt = stmt.limit(limit).offset(offset)
    return list(session.scalars(stmt.order_by(CustomerLead.created_at.desc() if sort_desc else CustomerLead.created_at.asc(), CustomerLead.id.desc() if sort_desc else CustomerLead.id.asc())).all())


def summarize_leads(session: Session, *, user: CurrentUser | None = None, customer_id: int | None = None,
                    status: str | None = None, keyword: str | None = None,
                    created_from: date | None = None, created_to: date | None = None) -> dict[str, int]:
    """Return total and open lead counts within the same owner scope as the list."""
    filtered = _lead_list_stmt(session, customer_id=customer_id, status=status, keyword=keyword, user=user,
                               created_from=created_from, created_to=created_to).subquery()
    stmt = select(filtered.c.status, func.count(filtered.c.id)).group_by(filtered.c.status)
    counts = dict(session.execute(stmt).all())
    return {
        "total_count": sum(counts.values()),
        "open_count": counts.get(LeadStatus.OPEN.value, 0),
    }
