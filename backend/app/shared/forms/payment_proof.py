"""资金操作的凭证配置只校验实际上传，不接受扩展字段代填。"""
from pydantic import BaseModel, model_serializer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import (CurrentUser, PERM_DEPOSIT_LOSS, PERM_DEPOSIT_POST, PERM_DEPOSIT_RELEASE,
                               PERM_DEPOSIT_UPDATE, PERM_PAYROLL_PAY, PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL,
                               PERM_STUDIO_CREATE, PERM_STUDIO_UPDATE, PERM_TRANSFER_POST, STUDIO_CAPITAL,
                               PERM_FINANCE_ORDER_EVENT_POST)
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


def can_edit_cashflow_proof(user: CurrentUser, source_type: str, ledger_type: str, category: str,
                           direction: str, entry_source: str | None) -> bool:
    if user.is_admin:
        return True
    if source_type == "TRANSFER":
        return user.has(PERM_TRANSFER_POST)
    if source_type == "DEPOSIT":
        suffix = ".studio" if ledger_type == "STUDIO" else ""
        if category == "DEPOSIT_HOLD":
            return user.has_any((PERM_DEPOSIT_POST + suffix, PERM_DEPOSIT_UPDATE + suffix))
        if direction == "IN":
            return user.has(PERM_DEPOSIT_RELEASE + suffix)
        return user.has(PERM_DEPOSIT_LOSS + suffix)
    if entry_source == "PAYROLL":
        return all(user.has(code) for code in (PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_PAY))
    if ledger_type == "STUDIO" and source_type == "MANUAL":
        capital = STUDIO_CAPITAL.get(category)
        if capital:
            return user.has(capital[1])
        return user.has_any((PERM_STUDIO_CREATE, PERM_STUDIO_UPDATE))
    return user.has(PERM_FINANCE_ORDER_EVENT_POST)
