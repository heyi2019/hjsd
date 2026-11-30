"""订单事件的资金账户与冲销计算。"""
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import ErrorCode, NotFound, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.cashflow_attributes import accounting_attribute_for_order_event
from app.domain.enums import Direction, EventType, Portion
from app.domain.trade_models.order import Order, OrderEvent
from app.settings.field_definitions.order_types import get_order_type_by_code
from app.settings.field_definitions.pools import require_default_pool

from ..shared.cancellation_model import (
    get_cancellation_offset as _get_offset_event,
    opposite_cancellation_direction as _opposite_direction,
)
from .events_rules import _assert_pool_active


def _resolve_event_funding_context(
    session: Session,
    order: Order,
    *,
    event_type: str,
    offset_event_id: int | None,
    pool_id: int | None,
    money: Any,
    has_cashflow: bool,
    portion: str,
    user: CurrentUser | None,
) -> tuple[Any | None, bool, str | None, int | None, str]:
    """冲销解析 + 资金池/会计属性路由 + 冲销方向：只读校验与派生，口径与原内联版本一致。

    返回 (offset, cancel_fully_consumed, accounting_attribute,
    resolved_pool_id, cancel_direction)，供后续事件落库与现金流派生复用。
    """
    offset = None
    cancel_fully_consumed = False
    if event_type == EventType.CANCEL.value and offset_event_id is not None:
        offset = _get_offset_event(session, offset_event_id, order_id=order.id)
        if pool_id is not None and pool_id != offset.pool_id:
            raise Validation(
                "冲销必须沿用被冲销事件的资金账户",
                details={
                    "offset_event_id": offset_event_id,
                    "offset_pool_id": offset.pool_id,
                    "pool_id": pool_id,
                },
            )
        already_cancelled = session.scalar(
            select(func.coalesce(func.sum(OrderEvent.amount), 0)).where(
                OrderEvent.offset_event_id == offset.id,
                OrderEvent.event_type == EventType.CANCEL.value,
                OrderEvent.is_posted.is_(True),
            )
        ) or 0
        remaining = to_money(offset.amount) - to_money(already_cancelled)
        if money > remaining:
            raise Validation(
                f"超过被冲销事件剩余可冲销金额 {remaining}",
                details={
                    "offset_event_id": offset_event_id,
                    "remaining": str(remaining),
                    "amount": str(money),
                },
            )
        cancel_fully_consumed = money >= remaining
    accounting_attribute: str | None = None
    resolved_pool_id: int | None = None
    if has_cashflow:
        if event_type == EventType.BUY.value and portion == Portion.PRINCIPAL.value:
            definition = get_order_type_by_code(session, order.order_type)
            if definition is not None and definition.is_zero_principal:
                raise Validation(
                    f"业务 {order.order_type}（{definition.name}）为零本金型，不能登记本金支出",
                    code=ErrorCode.ZERO_PRINCIPAL_FORBIDDEN,
                    details={"order_type": order.order_type, "portion": portion},
                )
        accounting_attribute = accounting_attribute_for_order_event(
            order.order_type, event_type
        )
        resolved_pool_id = (
            pool_id
            or (offset.pool_id if offset is not None else None)
            or require_default_pool(session).id
        )
        if user is not None and not user.can_see_pool(resolved_pool_id):
            raise NotFound("资金账户不存在", details={"pool_id": resolved_pool_id})
        _assert_pool_active(session, resolved_pool_id)
    cancel_direction = Direction.IN.value
    if event_type == EventType.CANCEL.value:
        cancel_direction = _opposite_direction(offset_event_id, session, order_id=order.id)
    return (
        offset,
        cancel_fully_consumed,
        accounting_attribute,
        resolved_pool_id,
        cancel_direction,
    )
