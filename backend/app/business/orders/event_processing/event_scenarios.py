"""订单事件的来源、退款方式与授权。历史导入也可包含售出结案。"""
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from enum import Enum

from app.core.errors import PermissionDenied, Validation
from app.core.security import (
    CurrentUser, PERM_INVENTORY_CANCEL, PERM_ORDER_CANCEL, PERM_ORDER_EVENT_POST, PERM_ORDER_SALE,
)
from app.domain.enums import EventType


class RefundMode(Enum):
    STANDARD = "standard"
    FINALIZE_SALE = "finalize_sale"
    INVENTORY = "inventory"


@dataclass(frozen=True, kw_only=True)
class HistoricalEvent:
    cashflows_supplied: bool = False
    commission: Decimal | None = None
    sale_at: datetime | None = None

    def validate(self, event_type: str, occurred_on: date) -> None:
        if self.cashflows_supplied and event_type not in {"BUY", "SELL", "CANCEL"}:
            raise Validation("仅历史导入的资金事件可以使用独立流水明细")
        if self.sale_at is not None and (
            event_type != "SELL" or self.sale_at.tzinfo is not None or self.sale_at.date() != occurred_on
        ):
            raise Validation("历史售卖时间无效")


def require_order_action(user: CurrentUser | None, event_type: str, refund_mode: RefundMode = RefundMode.STANDARD) -> None:
    """售出和取消需独立授权，覆盖直接登记、库存售出、台账追加及导入。"""
    if refund_mode is RefundMode.INVENTORY:
        if event_type != EventType.CANCEL.value or user is None or not (
            user.has(PERM_INVENTORY_CANCEL) and user.has(PERM_ORDER_EVENT_POST)
        ):
            raise PermissionDenied("当前角色无权办理库存退款")
        return
    if refund_mode is RefundMode.FINALIZE_SALE and event_type != EventType.CANCEL.value:
        raise Validation("售出取消必须关联售出事件")
    if user is None:
        return
    if event_type == EventType.SELL.value and not user.has(PERM_ORDER_SALE):
        raise PermissionDenied("当前角色无权售出订单")
    if event_type == EventType.CANCEL.value and not user.has(PERM_ORDER_CANCEL):
        raise PermissionDenied("当前角色无权取消订单及退款")
