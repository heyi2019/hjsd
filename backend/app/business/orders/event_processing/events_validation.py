"""订单事件入参与上下文校验。"""
from collections.abc import Mapping
from datetime import date, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.input_validation import required_bool
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.schemas import MAX_DATABASE_ID
from app.core.security import CurrentUser
from app.domain.enums import AccountStatus, EventType, IN_STOCK_ORDER_TYPES, OperationType, OrderStatus, Portion, RebateType, SaleMode
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.operation_operators import validate_optional_operator_ids
from app.business.orders.option_status import validate_enabled_options
from ...shared.listing_state import active_listings, validate_unique_platforms


def _assert_consignment_listing(
    session: Session, order: Order, *, event_type: str, operation_type: str | None,
    form_extra: Mapping[str, Any] | None,
) -> None:
    if event_type != EventType.OPERATE.value or operation_type != "CONSIGNMENT":
        return
    # 未绑库存的历史订单在售出前仍可按原顺序导入上架和下架。
    if order.status != OrderStatus.ACTIVE.value:
        raise Validation("仅在库账号可上架，当前订单不能登记寄售上架")
    if order.account_id is not None:
        account = session.execute(
            select(Account).where(Account.id == order.account_id).execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if account is not None and account.status in {AccountStatus.SOLD.value, AccountStatus.VOID.value}:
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
    operation_type: str | None,
    form_extra: Mapping[str, Any] | None,
    operator_user_ids: list[int] | None,
    pool_id: int | None,
    user: CurrentUser | None,
    allow_cancelled_system_unlist: bool = False,
) -> bool:
    """校验下架、操作人、账户权限和订单状态，返回本次买入是否重新开启订单。"""
    if allow_cancelled_system_unlist and not (
        order.order_type == "DG" and order.status == "CANCELLED"
        and event_type == "OPERATE" and operation_type == "UNLIST"
        and (form_extra or {}).get("platform_unlist_scope") == "SYSTEM"
    ):
        raise Validation("仅已取消代挂订单的本系统下架可使用此入口")
    _assert_consignment_listing(session, order, event_type=event_type, operation_type=operation_type, form_extra=form_extra)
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
    pool_id: int | None,
    occurred_on: date,
    historical_import: bool,
    historical_cashflows_supplied: bool,
    historical_sale_at: datetime | None,
) -> tuple[str | None, str | None, str | None, bool, str, bool]:
    """在读订单前验证事件来源、业务日期和属性。"""
    if pool_id is not None and (isinstance(pool_id, bool) or not isinstance(pool_id, int) or not 0 < pool_id <= MAX_DATABASE_ID):
        raise Validation("pool_id 必须为正整数", details={"field": "pool_id"})
    if historical_cashflows_supplied and (not historical_import or event_type not in {"BUY", "SELL", "CANCEL"}):
        raise Validation("仅历史导入的资金事件可以使用独立流水明细")
    if historical_sale_at is not None and (
        not historical_import or event_type != "SELL" or historical_sale_at.tzinfo is not None
        or historical_sale_at.date() != occurred_on
    ):
        raise Validation("历史售卖时间无效")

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
