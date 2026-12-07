"""订单事件入参与上下文校验。"""
from collections.abc import Mapping
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.input_validation import required_bool
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.security import CurrentUser
from app.domain.enums import AccountStatus, EventType, IN_STOCK_ORDER_TYPES, OperationType, OrderStatus, Portion, RebateType, SaleMode
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.operation_operators import validate_optional_operator_ids
from app.business.shared.option_status import validate_enabled_options
from ...shared.listing_state import active_listings, validate_unique_platforms
def _assert_consignment_listing(
    session: Session, order: Order, *, event_type: str, operation_type: str | None,
    form_extra: Mapping[str, Any] | None,
) -> None:
    if event_type != EventType.OPERATE.value or operation_type != "CONSIGNMENT":
        return
    if order.account_id is not None:
        account = session.execute(
            select(Account).where(Account.id == order.account_id).execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if account is not None and account.status == AccountStatus.VOID.value:
            raise Validation("账号已出库，不能登记寄售上架")
    platforms = (form_extra or {}).get("consignment_platforms") or []
    validate_unique_platforms(platforms)
    validate_enabled_options(session, "INTERMEDIARY_PLATFORM", platforms, field="consignment_platforms")
    active_platforms = {platform for _, platform in active_listings(session, order.id)}
    if isinstance(platforms, list) and any(isinstance(platform, str) and platform.strip() in active_platforms for platform in platforms):
        raise Validation("该平台已上架，请先下架后再重新上架")



def _assert_event_context(
    session: Session,
    order: Order,
    *,
    event_type: str,
    operator_user_ids: list[int] | None,
    pool_id: int | None,
    user: CurrentUser | None,
    allow_cancelled_system_unlist: bool = False,
) -> bool:
    """操作人/资金池可见性与订单状态守卫：只读校验，判定口径与原内联版本一致。

    返回 can_reopen_for_buy 供后续「已完成订单重开 BUY」分支复用。
    """
    # 操作人校验委托共享原语（None 跳过、重复/停用拒绝），消除与资金/返点域的副本。
    validate_optional_operator_ids(session, operator_user_ids)
    if pool_id is not None and user is not None and not user.can_see_pool(pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    can_cancel_completed = (
        event_type == EventType.CANCEL.value
        and order.status == OrderStatus.COMPLETED.value
    )
    can_reopen_for_buy = (
        event_type == EventType.BUY.value
        and order.status == OrderStatus.COMPLETED.value
        and order.order_type in IN_STOCK_ORDER_TYPES
        and session.scalar(
            select(Installment.id).where(Installment.order_id == order.id, Installment.status != "CANCELLED")
        )
        is None
    )
    can_validate_completed_sell = (
        event_type == EventType.SELL.value
        and order.status == OrderStatus.COMPLETED.value
        and session.scalar(
            select(Installment.id).where(Installment.order_id == order.id, Installment.status != "CANCELLED")
        )
        is None
    )
    can_register_delivery = (
        event_type == EventType.DELIVER.value
        and order.status != OrderStatus.CANCELLED.value
    )
    can_register_action = (
        event_type in {
            EventType.OPERATE.value,
            EventType.REBATE.value,
        }
        and order.status != OrderStatus.CANCELLED.value
    )
    if order.status not in {OrderStatus.ACTIVE.value, OrderStatus.INSTALLMENT.value} and not (
        can_cancel_completed
        or can_reopen_for_buy
        or can_validate_completed_sell
        or can_register_delivery
        or can_register_action
        or allow_cancelled_system_unlist
    ):
        raise Conflict(
            f"订单 {order.order_no} 当前状态 {order.status}，不能登记事件",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"order_no": order.order_no, "current_status": order.status},
        )
    return can_reopen_for_buy


def _normalize_event_input(
    *,
    event_type: str,
    sale_mode: str | None,
    operation_type: str | None,
    rebate_type: str | None,
    portion: str,
    allow_installment_delivery: bool,
) -> tuple[str | None, str | None, str | None, bool, str, bool]:
    """事件入参校验与规范化：执行顺序与异常口径与原内联版本完全一致。"""
    allow_installment_delivery = required_bool(
        allow_installment_delivery, field="allow_installment_delivery"
    )
    try:
        EventType(event_type)
    except ValueError as exc:
        raise Validation(
            f"事件类型必须为 {EventType.values()}",
            details={"field": "event_type", "value": event_type},
        ) from exc
    if event_type == EventType.SELL.value:
        sale_mode = SaleMode.FULL.value if sale_mode is None else sale_mode.strip().upper()
        try:
            sale_mode = SaleMode(sale_mode).value
        except ValueError as exc:
            raise Validation(
                f"sale_mode 必须为 {SaleMode.values()}",
                details={"field": "sale_mode", "value": sale_mode},
            ) from exc
    elif sale_mode is not None:
        raise Validation(
            "只有 SELL 事件可以填写 sale_mode",
            details={"field": "sale_mode", "event_type": event_type},
        )
    if ((operation_type is not None and event_type != EventType.OPERATE.value)
            or (rebate_type is not None and event_type != EventType.REBATE.value)):
        raise Validation(
            "运营、返点属性只能用于对应的 OPERATE、REBATE 事件",
            details={"event_type": event_type},
        )
    action_attributes = {
        EventType.OPERATE.value: ("operation_type", operation_type, OperationType),
        EventType.REBATE.value: ("rebate_type", rebate_type, RebateType),
    }
    action_attribute = action_attributes.get(event_type)
    if action_attribute is not None:
        field, value, enum_type = action_attribute
        if value is None or not isinstance(value, str) or not value.strip():
            raise Validation(
                f"{event_type} 必须填写 {field}",
                details={"field": field, "event_type": event_type},
            )
        try:
            normalized = enum_type(value.strip().upper()).value
        except ValueError as exc:
            raise Validation(
                f"{field} 必须为 {enum_type.values()}",
                details={"field": field, "value": value},
            ) from exc
        if field == "operation_type":
            operation_type = normalized
        elif field == "rebate_type":
            rebate_type = normalized
    installment_sale = (
        event_type == EventType.SELL.value
        and sale_mode == SaleMode.INSTALLMENT.value
    )
    try:
        portion = Portion(portion).value
    except ValueError as exc:
        raise Validation(
            f"portion 必须为 {Portion.values()}",
            details={"field": "portion", "value": portion},
        ) from exc
    return (
        sale_mode, operation_type, rebate_type, installment_sale, portion,
        allow_installment_delivery,
    )
