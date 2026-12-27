"""订单事件的请求、详情及提交结果。"""
from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field
from app.shared.forms.payment_proof import PaymentProofInput
from app.core.schemas import DatabaseId


class EventCreate(PaymentProofInput):
    model_config = ConfigDict(extra="forbid")

    event_type: str
    finalize_sale_cancel: bool = Field(default=False, strict=True)
    sale_mode: str | None = Field(
        default=None, description="SELL 的售出方式：FULL / INSTALLMENT"
    )
    operation_type: str | None = Field(
        default=None, description="OPERATE 的运营动作：IMAGE / DESCRIPTION / CONSIGNMENT / UNLIST"
    )
    amount: Decimal = Field(default=Decimal("0"))
    occurred_on: date
    pool_id: DatabaseId | None = Field(default=None, description="买入和全款售出须指定资金账户，退款默认原交易账户，可指定实际账户")
    portion: str = "PRINCIPAL"
    delivery_direction: str | None = None
    offset_event_id: DatabaseId | None = None
    reason: str | None = None
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)
    note: str | None = None
    bound_phone: str | None = Field(default=None, max_length=64)
    bound_phone_owner: str | None = Field(default=None, max_length=128)
    # 表单字段配置体系：操作类作用域自定义字段值，落 OrderEvent.form_extra。
    form_extra: dict[str, object] | None = None

class EventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    event_no: str
    order_id: int
    event_type: str
    sale_mode: str | None = None
    operation_type: str | None = None
    rebate_type: str | None = None
    amount: Decimal
    occurred_on: date
    pool_id: int | None = None
    offset_event_id: int | None = None
    portion: str
    delivery_direction: str | None = None
    is_posted: bool
    posted_at: datetime | None = None
    reason: str | None = None
    operator_user_ids: list[int] | None = None
    note: str | None = None
    form_extra: dict[str, object] | None = None
    import_form_extra: str | None = None
    import_parent_no: str | None = None
    import_sequence: int | None = None
    import_pool_code: str | None = None
    import_offset_no: str | None = None
    import_is_posted: str | None = None
    import_source_type: str | None = None
    import_source_id: str | None = None
    created_at: datetime
    operator: str
    # 该事件还能被冲销多少：amount − Σ已冲销 CANCEL，夹底 0；CANCEL 自身恒 0。
    # 由后端下发，避免前端（订单页/库存页）各自再算一遍而口径漂移。
    cancellable_amount: Decimal = Decimal("0.00")

class EventPostResult(BaseModel):
    event: EventOut
    cashflow_no: str | None = None
