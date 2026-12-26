"""资金操作的凭证配置只校验实际上传，不接受扩展字段代填。"""
from pydantic import BaseModel, model_serializer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.trade_models.form_config import OrderFormField


class PaymentProofInput(BaseModel):
    proof_images: list[str] | None = None

    @model_serializer(mode="wrap")
    def serialize_payment(self, handler):
        data = handler(self)
        if not self.proof_images:
            data.pop("proof_images", None)  # 保留旧请求的幂等指纹
        return data


def validate_payment_proof(session: Session, scope: str, images: list[str] | None, *,
                           key: str = "proof_images") -> None:
    field = session.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == scope, OrderFormField.field_key == key,
    ))
    validate_payment_proof_field(field, images, key=key)


def validate_payment_proof_field(field: OrderFormField | None, images: list[str] | None, *,
                                 key: str = "proof_images") -> None:
    if field is None:
        return  # 兼容预置配置引入前可选上传的入口
    if field.is_custom or not field.is_active:
        if images:
            raise Validation("当前表单未启用该凭证", details={"field_key": key})
    elif field.required and not images:
        raise Validation(f"请上传{field.label}", details={"field_key": key})
