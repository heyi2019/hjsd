"""客户档案 API（CUS-01）。

联系方式按独立权限返回原值；修改联系方式/备注须 `customer.contact.write`；合并须 `customer.merge`。
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Header, Depends, Query, Response
from sqlalchemy.orm import Session

from app.customers.profiles.customer_schemas import CustomerListOut
from app.domain.parties import Customer

from app.core.actor import actor_name as _actor
from app.core.database import get_db
from app.core.errors import Validation
from app.customers.shared.access import limit_customer_access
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
from app.settings.lists.file_response import CSV_MEDIA_TYPE, file_response
from app.customers.profiles.customer_schemas import CustomerCreate, CustomerDetailOut, CustomerOptionOut, CustomerOut, CustomerPickerOptionOut, CustomerStatusUpdate, CustomerSummaryOut, CustomerUpdate, CustomerWithCandidates, MergeRequest
from app.customers.shared.party_fields import to_customer_out
from app.customers.shared.list_filters import customer_filters
from app.customers.profiles.customer_merge import merge_customers as parties_merge_customers
from app.customers.profiles.customer_ops.queries import (
    visible_customers,
    customer_page,
    get_customer as parties_get_customer,
    get_customer_wechat_uids,
    list_customers as parties_list_customers,
    summarize_customers as parties_summarize_customers,
)
from app.customers.profiles.customer_ops.status import set_customer_status
from app.customers.profiles.customer_ops.writes import update_customer as parties_update_customer
from app.customers.profiles.customer_detail import get_customer_detail as parties_get_customer_detail
from .customer_registration import register_customer
from .customer_output import customer_output, customer_list_rows
from .customer_export import export_customer_rows

router = APIRouter(tags=["CUS-01 客户与合作方"])

read_customers = require_permissions(PERM_CUSTOMER_READ)
create_customers = require_permissions(PERM_CUSTOMER_CREATE)
update_customers = require_permissions(PERM_CUSTOMER_UPDATE)
merge_customers = require_permissions(PERM_CUSTOMER_MERGE)
export_customers = require_permissions(PERM_CUSTOMER_READ, PERM_CUSTOMER_EXPORT)

@router.get("/customers", response_model=PageOut[CustomerListOut])
def list_customers(
    filters: dict = Depends(customer_filters),
    sort_desc: bool = Query(default=True),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    user: CurrentUser = read_customers,
) -> PageOut[CustomerListOut]:
    limit_customer_access(user, "read", 300)
    customers, total = customer_page(
        db, **filters, user=user, limit=limit, offset=offset, sort_desc=sort_desc
    )
    if not customers:
        return PageOut(items=[], total=total, limit=limit, offset=offset)
    customer_ids = [item.id for item in customers]
    uids = get_customer_wechat_uids(db, customer_ids, user)
    return PageOut(
        items=[
            {**row, "wechat_uids": uids.get(row["id"], [])}
            for row in customer_list_rows(db, customers, user)
        ],
        total=total,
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
    limit_customer_access(user, "options", 120)
    name = keyword.strip()
    items = parties_list_customers(db, keyword=None if exact else name or None, exact_name=name if exact else None, status="ACTIVE", user=user, limit=20, sort_desc=True)
    def hint(item):
        if user.can_read_customer_contacts():
            return next((f"{label} {value}" for label, value in (
                ("手机", item.phone), ("微信", item.wechat), ("QQ", item.qq)) if value), None)
        return None

    return [
        CustomerPickerOptionOut.model_validate(item).model_copy(
            update={"contact_hint": hint(item),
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
    limit_customer_access(user, "options", 120)
    if any(customer_id <= 0 for customer_id in ids):
        raise Validation("客户标识必须为正整数")
    statement = visible_customers(db, user).where(Customer.id.in_(ids))
    return [CustomerOptionOut.model_validate(item) for item in db.scalars(statement.order_by(Customer.id)).all()]


@router.get("/customers/export.csv")
def export_customers_csv(
    filters: dict = Depends(customer_filters),
    sort_desc: bool = Query(default=False),
    db: Session = Depends(get_db),
    user: CurrentUser = export_customers,
) -> Response:
    """客户按可见列导出 CSV：同 /customers 筛选口径。"""
    limit_customer_access(user, "export", 30)
    csv_text = export_customer_rows(db, filters, sort_desc, user)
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
    return register_customer(db, payload, user, idempotency_key)


@router.get("/customers/{customer_id}", response_model=CustomerOut)
def get_customer(
    customer_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = read_customers,
) -> CustomerOut:
    limit_customer_access(user, "read", 300)
    customer = parties_get_customer(db, customer_id, user)
    return customer_output(db, customer, user)


@router.get("/customers/{customer_id}/detail", response_model=CustomerDetailOut)
def get_customer_detail(
    customer_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = read_customers,
) -> CustomerDetailOut:
    limit_customer_access(user, "read", 300)
    customer = parties_get_customer(db, customer_id, user)
    return CustomerDetailOut(
        customer=customer_output(db, customer, user),
        **parties_get_customer_detail(db, customer_id, user),
    )


@router.patch("/customers/{customer_id}", response_model=CustomerOut)
def update_customer(
    customer_id: int,
    payload: CustomerUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = update_customers,
) -> CustomerOut:
    customer = parties_update_customer(
        db,
        customer_id,
        actor=_actor(user),
        user=user,
        expected_revision=payload.expected_revision,
        **payload.model_dump(exclude_unset=True, exclude={"expected_revision"}),
    )
    return customer_output(db, customer, user)


@router.patch("/customers/{customer_id}/status", response_model=CustomerOut)
def update_customer_status(
    customer_id: int,
    payload: CustomerStatusUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = update_customers,
) -> CustomerOut:
    customer = set_customer_status(
        db,
        customer_id,
        payload.status.value,
        expected_revision=payload.expected_revision,
        actor=_actor(user),
        user=user,
        extra_values=payload.extra_values,
    )
    return customer_output(db, customer, user)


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
    return customer_output(db, target, user)
