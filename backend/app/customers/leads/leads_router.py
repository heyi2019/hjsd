"""客户需求池 API（CUS-02）。"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from app.core.write_revision import check_revision
from app.shared.idempotency import reserve_idempotency
from fastapi import APIRouter, Header, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.customers.list_profit import list_profits
from app.customers.leads.lead_schemas import LeadClaim, LeadListOut
from app.domain.parties import CustomerLead
from app.domain.trade_models.order import Order

from app.core.actor import actor_name as _actor
from app.core.database import get_db
from app.core.errors import Conflict, PermissionDenied
from app.core.schemas import PageOut
from app.core.security import (
    PERM_LEAD_CREATE, PERM_LEAD_UPDATE, PERM_LEAD_CLOSE, PERM_LEAD_CONVERT,
    CurrentUser,
)
from app.settings.auth.session import require_permissions
from app.customers.leads.lead_schemas import LeadClose, LeadConvert, LeadCreate, LeadOut, LeadSummaryOut, LeadUpdate
from app.customers.leads.leads_lifecycle import close_lead as parties_close_lead, convert_lead as parties_convert_lead
from app.customers.leads.lead_assignment import claim_lead
from app.customers.leads.leads_writes import (
    create_lead_with_customer,
    update_lead_with_customer,
)
from app.customers.leads.leads_queries import (
    TodoFilter, list_lead_order_options,
    get_lead as parties_get_lead, list_leads as parties_list_leads,
    summarize_leads as parties_summarize_leads,
)
from .followups.router import router as followup_router
from .lead_output import _lead_output, _lead_outputs
from .._filters import created_date_filter

router = APIRouter(tags=["CUS-01 客户与合作方"])

router.include_router(followup_router)

read_leads = require_permissions("lead.read")


def _check_lead_revision(db: Session, lead_id: int, user: CurrentUser, expected: str) -> None:
    current = parties_get_lead(db, lead_id, user, for_update=True)
    check_revision(expected, _lead_output(db, current).revision, "需求资料")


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
    items = parties_list_leads(
        db,
        **filters,
        user=user,
        limit=limit,
        offset=offset,
        sort_desc=sort_desc,
    )
    summary = parties_summarize_leads(db, user=user, **filters)
    links = select(CustomerLead.id, Order.id).join(
        Order, Order.id == CustomerLead.converted_order_id
    ).where(CustomerLead.id.in_([item.id for item in items]), CustomerLead.status == "CONVERTED")
    profits = list_profits(db, links, user)
    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    return PageOut(
        items=[LeadListOut(**row.model_dump(), last_followup_id=row.last_followup_id,
                           revision_order_id=row.revision_order_id, order_profit=profits.get(row.id),
                           overdue_days=max(0, (today - row.next_followup_date).days)
                           if row.status == "OPEN" and row.next_followup_date else 0) for row in _lead_outputs(db, items, user)],
        total=summary["total_count"],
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


@router.post("/leads", response_model=LeadOut, status_code=201)
def create_lead(
    payload: LeadCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_LEAD_CREATE),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> LeadOut:
    owner_id = (
        payload.owner_id
        if user.is_admin or user.owner_scope == "ALL"
        else user.id
    )
    record = replay = None
    if idempotency_key:
        record, replay = reserve_idempotency(db, user_id=user.id, scope="leads/create",
                                             key=idempotency_key, payload=payload)
    if replay is not None:
        item = parties_get_lead(db, replay["id"], user)
    else:
        item = create_lead_with_customer(
            db,
            customer_id=payload.customer_id,
            customer_input=payload.customer_input.model_dump() if payload.customer_input else None,
            request_type=payload.request_type,
            budget=payload.budget,
            target=payload.target,
            owner_id=owner_id,
            followup_user_id=payload.followup_user_id,
            next_followup_date=payload.next_followup_date,
            note=payload.note,
            actor=_actor(user),
            user=user,
            extra_values=payload.extra_values,
            operator_user_ids=payload.operator_user_ids,
        )
        if record is not None:
            record.response = {"id": item.id}
    return _lead_output(db, item, user=user)


@router.patch("/leads/{lead_id}", response_model=LeadOut)
def update_lead(
    lead_id: int,
    payload: LeadUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_LEAD_UPDATE),
) -> LeadOut:
    _check_lead_revision(db, lead_id, user, payload.expected_revision)
    changes = payload.model_dump(exclude_unset=True, exclude={"expected_revision"})
    operator_user_ids = changes.pop("operator_user_ids", None)
    customer_input = changes.pop("customer_input", None)
    conversion = changes.pop("conversion", None)
    if "owner_id" in changes and not (user.is_admin or user.owner_scope == "ALL"):
        raise PermissionDenied("只有全量范围用户可以转交需求负责人")
    item = update_lead_with_customer(
        db,
        lead_id,
        customer_input=customer_input,
        conversion=conversion,
        actor=_actor(user),
        user=user,
        operator_user_ids=operator_user_ids,
        **changes,
    )
    return _lead_output(db, item, user=user)


@router.get("/leads/{lead_id}/order-options", response_model=list[str])
def lead_order_options(
    lead_id: int,
    keyword: str = Query(default="", max_length=32),
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_LEAD_CONVERT),
) -> list[str]:
    return list_lead_order_options(db, lead_id, user, keyword)


@router.post("/leads/{lead_id}/convert", response_model=LeadOut)
def convert_lead(
    lead_id: int,
    payload: LeadConvert,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_LEAD_CONVERT),
) -> LeadOut:
    _check_lead_revision(db, lead_id, user, payload.expected_revision)
    item = parties_convert_lead(
        db,
        lead_id,
        order_no=payload.order_no,
        confirmed_order_no=payload.confirmed_order_no,
        confirmed_customer_id=payload.confirmed_customer_id,
        customer_id=payload.customer_id,
        actor=_actor(user),
        user=user,
        extra_values=payload.extra_values,
        operator_user_ids=payload.operator_user_ids,
    )
    return _lead_output(db, item, user=user)


@router.post("/leads/{lead_id}/close", response_model=LeadOut)
def close_lead(
    lead_id: int,
    payload: LeadClose,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_LEAD_CLOSE),
) -> LeadOut:
    _check_lead_revision(db, lead_id, user, payload.expected_revision)
    item = parties_close_lead(
        db,
        lead_id,
        reason=payload.reason,
        actor=_actor(user),
        user=user,
        extra_values=payload.extra_values,
        operator_user_ids=payload.operator_user_ids,
    )
    return _lead_output(db, item, user=user)


@router.post("/leads/{lead_id}/claim", response_model=LeadOut)
def claim(lead_id: int, payload: LeadClaim, db: Session = Depends(get_db),
          user: CurrentUser = require_permissions("lead.read", PERM_LEAD_UPDATE)):
    lead = parties_get_lead(db, lead_id, user, for_update=True)
    # 同人重复提交沿用已有认领，其他人抢先认领时沿用原冲突提示。
    if lead.followup_user_id is None:
        check_revision(payload.expected_revision, _lead_output(db, lead).revision, "需求资料")
    return _lead_output(db, claim_lead(db, lead_id, user), user=user)
