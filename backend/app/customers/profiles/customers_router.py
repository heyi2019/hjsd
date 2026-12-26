"""客户档案 API（CUS-01）。

联系方式直接返回档案原值；修改联系方式/备注须 `customer.contact.write`；合并须 `customer.merge`。
"""
from __future__ import annotations

from datetime import date

from app.core.write_revision import check_revision
from app.shared.idempotency import reserve_idempotency
from fastapi import APIRouter, Header, Depends, Query, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.customers.list_profit import list_profits
from app.customers.profiles.customer_schemas import CustomerListOut
from app.domain.parties import Customer, OrderCustomerRole
from app.domain.trade_models.order import Order

from app.core.actor import actor_name as _actor
from app.shared.audit import record_audit
from app.core.database import get_db
from app.core.errors import RateLimited, Validation
from app.core.ratelimit import CustomerRateLimiter
from app.core.schemas import PageOut
from app.core.security import (
    PERM_CUSTOMER_CREATE,
    PERM_CUSTOMER_EXPORT,
    PERM_CUSTOMER_MERGE,
    PERM_CUSTOMER_READ,
    PERM_CUSTOMER_UPDATE,
    CurrentUser,
)
from app.settings.auth.session import require_permissions
from app.domain.enums import AuditAction
from app.settings.lists.export import build_list_csv
from app.settings.lists.file_response import CSV_MEDIA_TYPE, file_response
from app.customers.profiles.customer_schemas import CustomerCreate, CustomerDetailOut, CustomerOptionOut, CustomerOut, CustomerPickerOptionOut, CustomerStatusUpdate, CustomerSummaryOut, CustomerUpdate, CustomerWithCandidates, MergeRequest
from app.customers._common import party_contact_hint, to_customer_out
from app.shared.user_identity import actor_display_names
from app.shared.scope import owner_scope_filter
from app.customers._filters import customer_filters
from app.customers.profiles.customer_detail import get_customer_activity_summary
from app.customers.profiles.customer_merge import (
    duplicate_candidates,
    merge_customers as parties_merge_customers,
)
from app.customers.profiles.customer_ops.queries import (
    count_customers,
    get_customer as parties_get_customer,
    get_customer_wechat_uids,
    list_customers as parties_list_customers,
    summarize_customers as parties_summarize_customers,
)
from app.customers.profiles.customer_ops.writes import create_customer as parties_create_customer, set_customer_status, update_customer as parties_update_customer
from app.customers.profiles.customer_detail import get_customer_detail as parties_get_customer_detail

router = APIRouter(tags=["CUS-01 客户与合作方"])

read_customers = require_permissions(PERM_CUSTOMER_READ)
create_customers = require_permissions(PERM_CUSTOMER_CREATE)
update_customers = require_permissions(PERM_CUSTOMER_UPDATE)
merge_customers = require_permissions(PERM_CUSTOMER_MERGE)
export_customers = require_permissions(PERM_CUSTOMER_READ, PERM_CUSTOMER_EXPORT)
customer_access_limiter = CustomerRateLimiter()


def _limit_customer_access(user: CurrentUser, action: str, limit: int) -> None:
    if not customer_access_limiter.is_allowed(f"{action}:{user.id}", limit, 60):
        raise RateLimited("请求过于频繁，请稍后重试")


def _customer_output(db: Session, customer: Customer, user: CurrentUser) -> dict:
    row = _customer_rows(db, [customer], user)[0]
    uids = get_customer_wechat_uids(db, [customer.id], user)
    return {**row, "wechat_uids": uids.get(customer.id, [])}


def _customer_rows(db: Session, customers, user: CurrentUser) -> list[dict]:
    activity = get_customer_activity_summary(db, [item.id for item in customers], user=user) if user.has(PERM_CUSTOMER_READ) else {}
    names = actor_display_names(db, [item.created_by for item in customers if item.created_by])
    return [to_customer_out(item, activity_summary=activity.get(item.id), creator_names=names) for item in customers]


def _customer_list_rows(db: Session, customers, user: CurrentUser) -> list[dict]:
    """列表与导出共用同一可见订单范围和金额权限，受限金额保留为空。"""
    links = select(OrderCustomerRole.customer_id, Order.id).join(
        Order, Order.id == OrderCustomerRole.order_id
    ).where(OrderCustomerRole.customer_id.in_([item.id for item in customers]))
    profits = list_profits(db, links, user)
    return [{**row, "cumulative_profit": profits.get(row["id"], 0)}
            for row in _customer_rows(db, customers, user)]


@router.get("/customers", response_model=PageOut[CustomerListOut])
def list_customers(
    filters: dict = Depends(customer_filters),
    sort_desc: bool = Query(default=True),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    user: CurrentUser = read_customers,
) -> PageOut[CustomerListOut]:
    _limit_customer_access(user, "read", 300)
    customers = parties_list_customers(
        db, **filters, user=user, limit=limit, offset=offset, sort_desc=sort_desc
    )
    customer_ids = [item.id for item in customers]
    uids = get_customer_wechat_uids(db, customer_ids, user)
    return PageOut(
        items=[
            {**row, "wechat_uids": uids.get(row["id"], [])}
            for row in _customer_list_rows(db, customers, user)
        ],
        total=count_customers(db, **filters, user=user),
        limit=limit,
        offset=offset,
    )


@router.get("/customers/summary", response_model=CustomerSummaryOut)
def customer_summary(
    today_date: date = Query(...),
    filters: dict = Depends(customer_filters),
    db: Session = Depends(get_db),
    user: CurrentUser = read_customers,
) -> CustomerSummaryOut:
    return CustomerSummaryOut(**parties_summarize_customers(
        db, **filters, today_date=today_date, user=user
    ))


@router.get("/customers/options", response_model=list[CustomerPickerOptionOut], response_model_exclude_unset=True)
def customer_options(
    keyword: str = Query(default="", max_length=128),
    exact: bool = Query(default=False),
    include_contact_hint: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: CurrentUser = read_customers,
) -> list[CustomerPickerOptionOut]:
    _limit_customer_access(user, "options", 120)
    name = keyword.strip()
    items = parties_list_customers(db, keyword=None if exact else name or None, exact_name=name if exact else None, status="ACTIVE", user=user, limit=20, sort_desc=True)
    return [
        CustomerPickerOptionOut.model_validate(item).model_copy(
            update={"contact_hint": party_contact_hint(item.phone, item.wechat, item.qq),
                    "revision": CustomerOut.model_validate(to_customer_out(item)).revision}
        ) if include_contact_hint else CustomerPickerOptionOut.model_validate(item)
        for item in items
    ]


@router.get("/customers/options/by-ids", response_model=list[CustomerOptionOut])
def customer_options_by_ids(
    ids: list[int] = Query(min_length=1, max_length=100),
    db: Session = Depends(get_db),
    user: CurrentUser = read_customers,
) -> list[CustomerOptionOut]:
    _limit_customer_access(user, "options", 120)
    if any(customer_id <= 0 for customer_id in ids):
        raise Validation("客户标识必须为正整数")
    statement = select(Customer).where(Customer.id.in_(ids))
    scope = owner_scope_filter(Customer.owner_id, user, db)
    if scope is not None:
        statement = statement.where(scope)
    return [CustomerOptionOut.model_validate(item) for item in db.scalars(statement.order_by(Customer.id)).all()]


@router.get("/customers/export.csv")
def export_customers_csv(
    filters: dict = Depends(customer_filters),
    sort_desc: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: CurrentUser = export_customers,
) -> Response:
    """客户按可见列导出 CSV：同 /customers 筛选口径。"""
    _limit_customer_access(user, "export", 30)
    customers = parties_list_customers(
        db, **filters, user=user, limit=None, offset=0, sort_desc=sort_desc
    )
    rows = _customer_list_rows(db, customers, user)
    csv_text, meta = build_list_csv(db, "CUSTOMER", rows, readable_values=True)
    record_audit(
        db,
        action=AuditAction.LIST_EXPORT,
        entity_type="list_export",
        entity_id="CUSTOMER",
        actor=user.username,
        after={
            "rows": meta["row_count"],
            "column_count": meta["column_count"],
            "truncated": meta["truncated"],
        },
    )
    return file_response(csv_text, f"客户-{date.today().isoformat()}.csv", CSV_MEDIA_TYPE)


@router.post(
    "/customers", response_model=CustomerWithCandidates, status_code=201
)
def create_customer(
    payload: CustomerCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = create_customers,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> CustomerWithCandidates:
    record = replay = None
    if idempotency_key:
        record, replay = reserve_idempotency(db, user_id=user.id, scope="customers/create",
                                             key=idempotency_key, payload=payload)
    if replay is not None:
        customer = parties_get_customer(db, replay["id"], user)
    else:
        customer = parties_create_customer(
            db,
            display_name=payload.display_name,
            actor=_actor(user),
            contact_name=payload.contact_name,
            phone=payload.phone,
            wechat=payload.wechat,
            qq=payload.qq,
            source=payload.source,
            owner_id=(
                user.id
                if not user.is_admin and user.owner_scope != "ALL"
                else payload.owner_id
            ),
            tags=payload.tags,
            note=payload.note,
            extra_values=payload.extra_values,
        )
        if record is not None:
            record.response = {"id": customer.id}
    candidates = duplicate_candidates(
        db,
        phone=payload.phone,
        wechat=payload.wechat,
        qq=payload.qq,
        exclude_customer_id=customer.id,
        user=user,
    )
    return CustomerWithCandidates(
        customer=_customer_output(db, customer, user),
        duplicate_candidates=candidates,
    )


@router.get("/customers/{customer_id}", response_model=CustomerOut)
def get_customer(
    customer_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = read_customers,
) -> CustomerOut:
    _limit_customer_access(user, "read", 300)
    customer = parties_get_customer(db, customer_id, user)
    return _customer_output(db, customer, user)


@router.get("/customers/{customer_id}/detail", response_model=CustomerDetailOut)
def get_customer_detail(
    customer_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = read_customers,
) -> CustomerDetailOut:
    _limit_customer_access(user, "read", 300)
    customer = parties_get_customer(db, customer_id, user)
    return CustomerDetailOut(
        customer=_customer_output(db, customer, user),
        **parties_get_customer_detail(db, customer_id, user),
    )


@router.patch("/customers/{customer_id}", response_model=CustomerOut)
def update_customer(
    customer_id: int,
    payload: CustomerUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = update_customers,
) -> CustomerOut:
    if payload.expected_revision is not None:
        current = parties_get_customer(db, customer_id, user, for_update=True)
        check_revision(payload.expected_revision, CustomerOut.model_validate(_customer_output(db, current, user)).revision, "客户资料")
    customer = parties_update_customer(
        db,
        customer_id,
        actor=_actor(user),
        user=user,
        **payload.model_dump(exclude_unset=True, exclude={"expected_revision"}),
    )
    return _customer_output(db, customer, user)


@router.patch("/customers/{customer_id}/status", response_model=CustomerOut)
def update_customer_status(
    customer_id: int,
    payload: CustomerStatusUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = update_customers,
) -> CustomerOut:
    current = parties_get_customer(db, customer_id, user, for_update=True)
    check_revision(payload.expected_revision, CustomerOut.model_validate(to_customer_out(current)).revision, "客户资料")
    customer = set_customer_status(
        db,
        customer_id,
        payload.status.value,
        actor=_actor(user),
        user=user,
        extra_values=payload.extra_values,
    )
    return _customer_output(db, customer, user)


@router.post("/customers/{customer_id}/merge", response_model=CustomerOut)
def merge_customer(
    customer_id: int,
    payload: MergeRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = merge_customers,
) -> CustomerOut:
    target = parties_merge_customers(
        db,
        source_customer_id=customer_id,
        target_customer_id=payload.target_customer_id,
        expected_revisions=(payload.expected_source_revision, payload.expected_target_revision),
        reason=payload.reason,
        actor=_actor(user),
        user=user,
    )
    return _customer_output(db, target, user)
