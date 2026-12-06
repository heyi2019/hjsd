"""已下线冲销写入；保留明确错误供旧的内部调用方处理。"""
from collections.abc import Mapping
from datetime import date
from typing import Any

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow


def reverse_cashflow(
    session: Session,
    cashflow_id: int,
    *,
    reversed_on: date,
    actor: str,
    reason: str,
    form_extra: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    allow_installment_payment: bool = False,
    allow_rebate_correction: bool = False,
) -> Cashflow:
    raise Validation("冲销已下线；实际退回请登记退款")
