"""需求登记、修改、转单、关闭和认领。"""
from __future__ import annotations
from app.core.write_revision import check_revision
from app.shared.idempotency import reserve_idempotency
from fastapi import APIRouter, Header, Depends, Query
from sqlalchemy.orm import Session
from app.customers.leads.lead_schemas import LeadClaim
from app.core.actor import actor_name as _actor
from app.core.database import get_db
from app.core.errors import PermissionDenied
from app.core.security import PERM_LEAD_CREATE, PERM_LEAD_UPDATE, PERM_LEAD_CLOSE, PERM_LEAD_CONVERT, CurrentUser
from app.settings.auth.session import require_permissions
from app.customers.leads.lead_schemas import LeadClose, LeadConvert, LeadCreate, LeadOut, LeadUpdate
from app.customers.leads.leads_lifecycle import close_lead as parties_close_lead, convert_lead as parties_convert_lead
from app.customers.leads.lead_assignment import claim_lead
from app.customers.leads.lead_customer_binding import create_lead_with_customer, update_lead_with_customer
from app.customers.leads.leads_queries import list_lead_order_options, get_lead as parties_get_lead
from .lead_output import _lead_output


router = APIRouter()


def _check_lead_revision(db: Session, lead_id: int, user: CurrentUser, expected: str) -> None:
    current = parties_get_lead(db, lead_id, user, for_update=True)
    check_revision(expected, _lead_output(db, current).revision, "需求资料")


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
