"""需求查询与子路由注册。"""
from __future__ import annotations
from datetime import datetime
from zoneinfo import ZoneInfo
from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.customers.shared.list_profit import list_profits
from app.customers.leads.lead_schemas import LeadListOut
from app.domain.parties import CustomerLead
from app.domain.trade_models.order import Order
from app.core.database import get_db
from app.core.errors import Conflict
from app.core.schemas import PageOut
from app.core.security import CurrentUser
from app.settings.auth.session import require_permissions
from app.customers.leads.lead_schemas import LeadOut, LeadSummaryOut
from app.customers.leads.leads_queries import TodoFilter, get_lead as parties_get_lead, lead_page, summarize_leads as parties_summarize_leads
from .followups.router import router as followup_router
from .lead_output import _lead_output, _lead_outputs
from ..shared.list_filters import created_date_filter
from .lead_actions_router import router as actions_router


router = APIRouter(tags=["CUS-01 客户与合作方"])

router.include_router(followup_router)

read_leads = require_permissions("lead.read")


@router.get("/leads/page", response_model=PageOut[LeadListOut])
def list_leads_page(
    customer_id: int | None = Query(default=None, gt=0),
    status: str | None = Query(default=None),
    keyword: str | None = Query(default=None, max_length=128),
    sort_desc: bool = Query(default=True),
    limit: int = Query(default=10, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    todo: TodoFilter | None = Query(default=None),
    created_filter: dict = Depends(created_date_filter),
    db: Session = Depends(get_db),
    user: CurrentUser = read_leads,
) -> PageOut[LeadListOut]:
    filters = {"todo": todo, "customer_id": customer_id, "status": status, "keyword": keyword, **created_filter}
    rows, total = lead_page(
        db,
        **filters,
        user=user,
        limit=limit,
        offset=offset,
        sort_desc=sort_desc,
    )
    converted = [item.id for item, *_ in rows if item.status == "CONVERTED" and item.converted_order_id is not None]
    profits = {}
    if converted:
        links = select(CustomerLead.id, Order.id).join(
            Order, Order.id == CustomerLead.converted_order_id
        ).where(CustomerLead.id.in_(converted), CustomerLead.status == "CONVERTED")
        profits = list_profits(db, links, user)
    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    return PageOut(
        items=[LeadListOut(**row.model_dump(), last_followup_id=row.last_followup_id,
                           revision_order_id=row.revision_order_id, order_profit=profits.get(row.id),
                           overdue_days=max(0, (today - row.next_followup_date).days)
                           if row.status == "OPEN" and row.next_followup_date else 0) for row in _lead_outputs(db, rows, user)],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/leads/summary", response_model=LeadSummaryOut, response_model_exclude_none=True)
def lead_summary(
    keyword: str | None = Query(default=None, max_length=128),
    todo: TodoFilter | None = Query(default=None),
    created_filter: dict = Depends(created_date_filter),
    db: Session = Depends(get_db),
    user: CurrentUser = read_leads,
) -> LeadSummaryOut:
    return LeadSummaryOut(**parties_summarize_leads(db, user=user, keyword=keyword, todo=todo, include_due_counts=todo == "ALL", **created_filter))


@router.get("/leads/by-number/{lead_no}", response_model=LeadOut)
def get_lead_by_number(
    lead_no: str,
    db: Session = Depends(get_db),
    user: CurrentUser = read_leads,
) -> LeadOut:
    return _lead_output(db, parties_get_lead(db, lead_no, user), user=user)


@router.get("/leads/{lead_id}", response_model=LeadOut)
def get_lead(
    lead_id: int,
    customer_id: int | None = Query(default=None, gt=0),
    db: Session = Depends(get_db),
    user: CurrentUser = read_leads,
) -> LeadOut:
    lead = parties_get_lead(db, lead_id, user)
    if customer_id is not None and lead.customer_id != customer_id:
        raise Conflict("需求已换绑，仅显示本客户的历史跟进")
    return _lead_output(db, lead, user=user)


router.include_router(actions_router)
