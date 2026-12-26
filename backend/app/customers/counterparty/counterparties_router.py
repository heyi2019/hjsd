"""合作方档案 API（BAS-04）。"""
from __future__ import annotations

from datetime import date

from app.customers.shared.party_fields import party_contact_hint
from app.core.write_revision import check_revision
from app.shared.idempotency import reserve_idempotency
from fastapi import APIRouter, Body, Header, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.customers.shared.list_profit import list_profits
from app.customers.counterparty.counterparty_schemas import CounterpartyListOut, CounterpartyMergeRequest, CounterpartyPageOut
from app.customers.counterparty.counterparty_merge import merge_counterparties
from app.domain.parties import Counterparty, OrderCounterpartyRole
from app.domain.trade_models.order import Order

from app.core.actor import actor_name as _actor
from app.core.database import get_db
from app.core.errors import NotFound
from app.core.security import (
    PERM_COUNTERPARTY_MANAGE, PERM_COUNTERPARTY_CREATE, PERM_COUNTERPARTY_UPDATE, PERM_COUNTERPARTY_MERGE,
    PERM_COUNTERPARTY_READ,
    CurrentUser,
)
from app.settings.auth.session import require_permissions
from app.customers.counterparty.counterparty_schemas import CounterpartyCreate, CounterpartyOut, CounterpartyPickerOptionOut, CounterpartyUpdate
from app.customers.counterparty.counterparties import (
    create_counterparty as parties_create_counterparty,
    get_counterparty as parties_get_counterparty,
    set_counterparty_status,
    update_counterparty as parties_update_counterparty,
)
from app.customers.counterparty.counterparty_queries import (
    counterparty_counts,
    list_counterparty_options as parties_list_counterparty_options,
    list_counterparties as parties_list_counterparties,
)
from app.customers.counterparty.counterparty_detail import get_counterparty_detail as parties_get_counterparty_detail
from .counterparty_output import _counterparty_output, to_counterparty_out
from app.shared.user_identity import actor_display_names
from ..shared.list_filters import created_date_filter

router = APIRouter(tags=["CUS-01 客户与合作方"])

read_counterparties = require_permissions(PERM_COUNTERPARTY_READ)
manage_counterparties = require_permissions(PERM_COUNTERPARTY_MANAGE)


@router.get("/counterparties/page", response_model=CounterpartyPageOut)
def list_counterparties_page(
    type: str | None = Query(default=None),
    status: str | None = Query(default=None),
    created_by: list[str] | None = Query(default=None),
    keyword: str | None = Query(default=None, max_length=128),
    sort_desc: bool = Query(default=True),
    limit: int = Query(default=10, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    today_date: date | None = Query(default=None),
    created_filter: dict = Depends(created_date_filter),
    db: Session = Depends(get_db),
    user: CurrentUser = read_counterparties,
) -> CounterpartyPageOut:
    filters = {"type": type, "status": status, "created_by": created_by, "keyword": keyword, **created_filter}
    items = parties_list_counterparties(
        db, **filters, limit=limit, offset=offset, sort_desc=sort_desc
    )
    names = actor_display_names(db, [item.created_by for item in items if item.created_by])
    links = select(OrderCounterpartyRole.counterparty_id, Order.id).join(
        Order, Order.id == OrderCounterpartyRole.order_id
    ).where(OrderCounterpartyRole.counterparty_id.in_([item.id for item in items]))
    profits = list_profits(db, links, user)
    counts = counterparty_counts(db, today_date=today_date or date.today(), **filters)
    return CounterpartyPageOut(
        items=[CounterpartyListOut(**_counterparty_output(db, item, names).model_dump(), cumulative_profit=profits.get(item.id, 0)) for item in items],
        **counts,
        limit=limit,
        offset=offset,
    )


@router.get("/counterparties/options", response_model=list[CounterpartyPickerOptionOut], response_model_exclude_unset=True)
def counterparty_options(
    type: str | None = Query(default=None),
    keyword: str = Query(default="", max_length=128),
    exact: bool = Query(default=False),
    include_contact_hint: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: CurrentUser = read_counterparties,
) -> list[CounterpartyPickerOptionOut]:
    items = parties_list_counterparty_options(
        db, type=type, keyword=keyword, exact=exact, include_contact_hint=include_contact_hint,
    )
    return [
        CounterpartyPickerOptionOut.model_validate(item).model_copy(
            update={"contact_hint": party_contact_hint(item.phone, item.wechat, item.qq),
                    "revision": CounterpartyOut.model_validate(to_counterparty_out(item)).revision}
        ) if include_contact_hint else CounterpartyPickerOptionOut.model_validate(item)
        for item in items
    ]


@router.get("/counterparties/by-number/{counterparty_no}", response_model=CounterpartyOut)
def get_counterparty_by_number(
    counterparty_no: str,
    db: Session = Depends(get_db),
    user: CurrentUser = read_counterparties,
) -> CounterpartyOut:
    item_id = db.scalar(select(Counterparty.id).where(Counterparty.counterparty_no == counterparty_no))
    if item_id is None:
        raise NotFound("合作方不存在", details={"counterparty_no": counterparty_no})
    return get_counterparty(item_id, db, user)


@router.get("/counterparties/{counterparty_id}", response_model=CounterpartyOut)
def get_counterparty(
    counterparty_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = read_counterparties,
) -> CounterpartyOut:
    item = parties_get_counterparty(db, counterparty_id)
    detail = parties_get_counterparty_detail(db, counterparty_id, user=user)
    return CounterpartyOut.model_validate({
        **_counterparty_output(db, item).model_dump(),
        "merged_into_no": parties_get_counterparty(db, item.merged_into_id).counterparty_no if item.merged_into_id else None,
        "overview": detail["overview"],
        "orders": detail["orders"],
    })


@router.post("/counterparties", response_model=CounterpartyOut, status_code=201)
def create_counterparty(
    payload: CounterpartyCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_COUNTERPARTY_CREATE),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> CounterpartyOut:
    record = replay = None
    if idempotency_key:
        record, replay = reserve_idempotency(db, user_id=user.id, scope="counterparties/create",
                                             key=idempotency_key, payload=payload)
    if replay is not None:
        item = parties_get_counterparty(db, replay["id"])
    else:
        item = parties_create_counterparty(
            db,
            display_name=payload.display_name,
            type=payload.type,
            actor=_actor(user),
            contact_name=payload.contact_name,
            phone=payload.phone,
            wechat=payload.wechat,
            qq=payload.qq,
            source=payload.source,
            note=payload.note,
            extra_values=payload.extra_values,
        )
        if record is not None:
            record.response = {"id": item.id}
    return _counterparty_output(db, item)


@router.patch("/counterparties/{counterparty_id}", response_model=CounterpartyOut)
def update_counterparty(
    counterparty_id: int,
    payload: CounterpartyUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_COUNTERPARTY_UPDATE),
) -> CounterpartyOut:
    current = parties_get_counterparty(db, counterparty_id, for_update=True)
    check_revision(payload.expected_revision, _counterparty_output(db, current).revision, "合作方资料")
    item = parties_update_counterparty(
        db, counterparty_id, actor=_actor(user), **payload.model_dump(exclude_unset=True, exclude={"expected_revision"})
    )
    return _counterparty_output(db, item)


@router.post("/counterparties/{counterparty_id}/merge", response_model=CounterpartyOut)
def merge_counterparty(
    counterparty_id: int,
    payload: CounterpartyMergeRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_COUNTERPARTY_MERGE),
) -> CounterpartyOut:
    target = merge_counterparties(
        db, counterparty_id, payload.target_counterparty_id, reason=payload.reason, actor=_actor(user),
        expected_revisions=(payload.expected_source_revision, payload.expected_target_revision),
    )
    return _counterparty_output(db, target)


@router.patch(
    "/counterparties/{counterparty_id}/status", response_model=CounterpartyOut
)
def update_counterparty_status(
    counterparty_id: int,
    active: bool = Query(...),
    expected_revision: str = Body(..., embed=True, min_length=1, max_length=64),
    db: Session = Depends(get_db),
    user: CurrentUser = manage_counterparties,
) -> CounterpartyOut:
    current = parties_get_counterparty(db, counterparty_id, for_update=True)
    check_revision(expected_revision, _counterparty_output(db, current).revision, "合作方资料")
    item = set_counterparty_status(
        db, counterparty_id, active, actor=_actor(user)
    )
    return _counterparty_output(db, item)
