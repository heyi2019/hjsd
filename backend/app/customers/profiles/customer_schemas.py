from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from app.core.write_revision import write_revision
from app.customers.shared.party_fields import CUSTOMER_CONTACT_FIELDS
from pydantic import model_serializer, computed_field, BaseModel, ConfigDict, Field
from app.core.schemas import DatabaseId, RequestModel
from app.domain.enums import CustomerStatus


class CustomerCreate(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    display_name: str = Field(min_length=1, max_length=128, description="称呼/昵称，必填")
    contact_name: str | None = Field(default=None, max_length=128)
    phone: str | None = Field(default=None, max_length=64)
    wechat: str | None = Field(default=None, max_length=128)
    qq: str | None = Field(default=None, max_length=64)
    source: str | None = Field(default=None, max_length=64)
    owner_id: DatabaseId | None = None
    tags: list[str] | None = None
    note: str | None = None
    extra_values: dict[str, Any] | None = Field(
        default=None, description="表单扩展字段值：field_key → 值，仅接受已启用的字段配置（BAS-04-04）"
    )


class CustomerUpdate(RequestModel):
    expected_revision: str = Field(min_length=1, max_length=64)
    model_config = ConfigDict(str_strip_whitespace=True)

    display_name: str | None = Field(default=None, min_length=1, max_length=128)
    contact_name: str | None = None
    phone: str | None = None
    wechat: str | None = None
    qq: str | None = None
    source: str | None = None
    owner_id: DatabaseId | None = None
    tags: list[str] | None = None
    note: str | None = None
    extra_values: dict[str, Any] | None = None


class CustomerStatusUpdate(RequestModel):
    expected_revision: str = Field(min_length=1, max_length=64)
    status: CustomerStatus
    # 状态变更同时可写扩展字段值（只校验本次提交的字段，不做全量必填校验）。
    extra_values: dict[str, Any] | None = None


class DuplicateCandidate(BaseModel):
    """重复候选：只提示，不拦截建档（CUS-01-05）。"""

    customer_id: int
    customer_no: str
    display_name: str
    matched_on: list[str]


class CustomerOptionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    customer_no: str
    display_name: str


class CustomerPickerOptionOut(CustomerOptionOut):
    contact_hint: str | None = None
    revision: str | None = None


class CustomerOut(BaseModel):
    # 受限响应保留完整档案版本，允许修改非联系方式字段。
    restricted_revision: str | None = Field(default=None, exclude=True)

    @model_serializer(mode="wrap")
    def serialize_customer(self, handler):
        values = handler(self)
        if self.restricted_revision is not None:
            for key in (*CUSTOMER_CONTACT_FIELDS, "wechat_uids"):
                values.pop(key, None)
        return values

    updated_at: datetime | None = Field(default=None, exclude=True)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def revision(self) -> str:
        if self.restricted_revision is not None:
            return self.restricted_revision
        return write_revision(self.id, self.display_name, self.contact_name, self.phone, self.wechat, self.qq, self.source,
                              self.owner_id, self.status, self.tags, self.note,
                              self.merged_into_id, self.extra_values, self.updated_at.isoformat() if self.updated_at else None)

    model_config = ConfigDict(from_attributes=True)

    id: int
    customer_no: str
    display_name: str
    contact_name: str | None = None
    phone: str | None = None
    wechat: str | None = None
    wechat_uids: list[str] = Field(default_factory=list, json_schema_extra={"readOnly": True})
    qq: str | None = None
    source: str | None = None
    owner_id: int | None = None
    status: str
    created_at: datetime
    created_by: str | None = None
    creator_display_name: str | None = None
    tags: list[str] | None = None
    note: str | None = None
    merged_into_id: int | None = None
    extra_values: dict[str, Any] = Field(default_factory=dict)
    order_roles: list[str] = Field(default_factory=list)
    active_order_count: int = 0
    last_interaction_at: datetime | None = None


class CustomerSummaryOut(BaseModel):
    total_count: int
    month_count: int
    today_count: int


class CustomerWithCandidates(BaseModel):
    customer: CustomerOut
    duplicate_candidates: list[DuplicateCandidate] = Field(default_factory=list)


class CustomerOverviewOut(BaseModel):
    order_count: int
    active_order_count: int
    completed_order_count: int
    cancelled_order_count: int
    last_trade_date: date | None = None
    cumulative_profit: Decimal | None
    installment_paid_total: Decimal | None
    installment_receivable_total: Decimal | None
    installment_remaining_total: Decimal | None
    overdue_period_count: int | None


class CustomerBusinessOut(BaseModel):
    order_id: int
    order_no: str
    order_type: str
    status: str
    trade_date: date
    owner_id: int | None = None
    roles: list[str]
    profit: Decimal | None = None


class CustomerInstallmentOut(BaseModel):
    id: int
    inst_no: str
    order_id: int
    order_no: str | None = None
    contract_type: str
    status: str
    display_status: str
    principal: Decimal
    total_receivable: Decimal
    paid_amount: Decimal
    remaining_amount: Decimal
    overdue_periods: int
    first_due_on: date | None = None


class CustomerAuditOut(BaseModel):
    id: int
    action: str
    entity_type: str
    entity_id: str
    actor: str
    before: dict[str, Any] | None = None
    after: dict[str, Any] | None = None
    reason: str | None = None
    request_id: str | None = None
    occurred_at: datetime


class CustomerDetailOut(BaseModel):
    customer: CustomerOut
    overview: CustomerOverviewOut
    business: list[CustomerBusinessOut]
    installments: list[CustomerInstallmentOut]
    audit: list[CustomerAuditOut]


class MergeRequest(RequestModel):
    expected_source_revision: str = Field(min_length=1, max_length=64)
    expected_target_revision: str = Field(min_length=1, max_length=64)
    target_customer_id: DatabaseId
    reason: str = Field(min_length=1, max_length=500)


class CustomerListOut(CustomerOut):
    cumulative_profit: Decimal | None
