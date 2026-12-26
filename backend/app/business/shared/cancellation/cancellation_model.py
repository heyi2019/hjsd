"""取消模型。

取消分为两类：
- 无已登记资金事件，或 DG 本系统出库保留已回库交易及已登记返点：将订单置为已取消；
- 有已登记资金事件：以 ``CANCEL`` 反向冲销原事件，并派生反向资金流水。

本模块集中保存取消的校验、资金方向和账号状态规则，避免散落在订单编辑、
事件登记与分期流程中而出现同一业务口径不一致。
"""

from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any

from sqlalchemy import or_, select
from app.shared.orders.order_access import assert_orders_visible
from sqlalchemy.orm import Session

from app.core.input_validation import required_text
from app.shared.audit import record_audit
from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.domain.enums import (
    AccountStatus,
    AuditAction,
    CashflowSourceType,
    CONSIGNMENT_ORDER_TYPE,
    Direction,
    EventType,
)
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.business.inventory.identity import check_inventory_return
from app.business.shared.cancellation.consignment_return_validation import can_offsale_after_returned_sales
from app.shared.forms.form_field_rules import validate_form_extra

from app.shared.orders.order_access import get_order


def cancellable_by_event(events: list[OrderEvent], receipts: dict[int, Decimal]) -> dict[int, Decimal]:
    """每个事件的可冲销余额：`amount − Σ已冲销 CANCEL`，夹底 0；CANCEL 自身恒 0。

    与 `post_event` 的冲销校验同源（校验挡住超额，这里给前端展示「还能冲多少」）。
    一次遍历累加 CANCEL 再逐事件相减，避免每个事件回查一遍。
    """
    cancelled: dict[int, Decimal] = {}
    latest_buy: dict[int, int] = {}
    for item in events:
        if not item.is_posted:
            continue
        if item.event_type == "BUY":
            latest_buy[item.order_id] = max(item.id, latest_buy.get(item.order_id, 0))
        if item.event_type == "CANCEL" and item.offset_event_id is not None:
            cancelled[item.offset_event_id] = cancelled.get(item.offset_event_id, Decimal("0.00")) + to_money(item.amount)
    amounts: dict[int, Decimal] = {}
    for item in events:
        # 不能用上次买入的余额抵退本次库存；重开金额为零时也不能往前找。
        if (not item.is_posted or item.event_type == "CANCEL" or item.source_type == "INSTALLMENT_RECOVERY"
                or (item.event_type == "BUY" and item.id != latest_buy[item.order_id])):
            amounts[item.id] = Decimal("0.00")
            continue
        if (item.form_extra or {}).get("sale_mode") == "INSTALLMENT":
            amounts[item.id] = Decimal("0.00")
            continue
        remaining = receipts.get(item.id, to_money(item.amount)) - cancelled.get(item.id, Decimal("0.00"))
        amounts[item.id] = remaining if remaining > 0 else Decimal("0.00")
    return amounts


_CANCELLABLE_EVENT_TYPES = frozenset({
    EventType.BUY.value,
    EventType.SELL.value,
})


def _is_consignment_operation(event: OrderEvent) -> bool:
    return (
        event.event_type == EventType.OPERATE.value
        and (event.form_extra or {}).get("operation_type") in {"CONSIGNMENT", "UNLIST"}
    )


def _can_cancel_after_consignment(
    order: Order, events: list[OrderEvent], *, allow_recorded_rebate: bool,
) -> bool:
    """代挂出库保留已登记返点，同时禁止绕过买入、售出等交易事件。"""
    return order.order_type == CONSIGNMENT_ORDER_TYPE and bool(events) and all(
        _is_consignment_operation(event)
        or (allow_recorded_rebate and event.event_type == EventType.REBATE.value and event.source_type == "REBATE")
        for event in events
    )


def cancellation_direction_for_offset_type(event_type: str) -> str:
    """返回冲销原资金事件后应产生的现金流方向。"""
    if event_type == EventType.BUY.value:
        return Direction.IN.value
    return Direction.OUT.value


def assert_original_funding_consistent(session: Session, original: OrderEvent) -> None:
    """存在原交易流水时，不能凭不一致的事件账户登记或更正退款。"""
    mismatch = session.scalar(select(Cashflow.id).where(
        Cashflow.source_type == CashflowSourceType.ORDER_EVENT.value,
        Cashflow.source_id == original.event_no,
        or_(Cashflow.order_id.is_distinct_from(original.order_id), Cashflow.pool_id.is_distinct_from(original.pool_id)),
    ).limit(1))
    if mismatch is not None:
        raise Validation("原交易事件与资金流水账户不一致，请先核对", details={"offset_event_id": original.id})


def get_cancellation_offset(
    session: Session, offset_event_id: int, *, order_id: int | None = None
) -> OrderEvent:
    """读取并校验可冲销的已过账资金事件。"""
    offset = session.get(OrderEvent, offset_event_id)
    if offset is None:
        raise NotFound(
            f"退款关联的交易记录 {offset_event_id} 不存在",
            details={"offset_event_id": offset_event_id},
        )
    if order_id is not None and offset.order_id != order_id:
        raise Validation(
            "退款关联的交易记录必须属于同一订单",
            details={
                "order_id": order_id,
                "offset_event_id": offset_event_id,
                "offset_order_id": offset.order_id,
            },
        )
    if not offset.is_posted:
        raise Validation(
            "退款只能关联已登记的交易记录",
            details={"offset_event_id": offset_event_id},
        )
    if offset.event_type == "SELL":
        mode = (offset.form_extra or {}).get("sale_mode")
        if mode == "INSTALLMENT":
            raise Validation("分期售出只能通过分期合约办理终止退款")
        if session.scalar(select(Installment.id).where(
            Installment.order_id == offset.order_id, Installment.status != "CANCELLED",
        )) is not None:
            # 只允许补退确有后续分期售出的早期全款。旧单缺少对应售出凭证时仍须通过合约办理。
            prior_full_sale = mode == "FULL" and session.scalar(select(OrderEvent.id).where(
                OrderEvent.order_id == offset.order_id, OrderEvent.id > offset.id,
                OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True),
                OrderEvent.form_extra["sale_mode"].as_string() == "INSTALLMENT",
            ).limit(1)) is not None
            if not prior_full_sale:
                raise Validation("分期售出只能通过分期合约办理终止退款")
    if offset.event_type == EventType.BUY.value and session.scalar(select(OrderEvent.id).where(
        OrderEvent.order_id == offset.order_id, OrderEvent.event_type == EventType.BUY.value,
        OrderEvent.is_posted.is_(True), OrderEvent.id > offset.id,
    ).limit(1)) is not None:
        raise Validation("只能退回本次入库的买入款，请刷新后重试")
    if offset.source_type == "INSTALLMENT_RECOVERY":
        raise Validation("分期回收成本不产生资金流水，不能作为退款来源")
    if offset.event_type not in _CANCELLABLE_EVENT_TYPES:
        raise Validation(
            "退款只能关联有金额的交易记录",
            details={"offset_event_id": offset_event_id, "event_type": offset.event_type},
        )
    return offset


def apply_cancellation_account_effect(
    account: Account,
    amount: Decimal,
    *,
    offset_event: OrderEvent | None,
    cancel_fully_consumed: bool,
    actor: str | None,
) -> None:
    """把一次取消映射到账号成本与库存状态。"""
    if offset_event is not None and offset_event.event_type == EventType.SELL.value:
        if cancel_fully_consumed:
            account.status = transition(ACCOUNT_TRANSITIONS, account.status, "CANCEL_SELL", entity="账号")
    else:
        account.cost_amount = to_money(account.cost_amount) - amount
        if offset_event is None or (
            offset_event.event_type == EventType.BUY.value and cancel_fully_consumed
        ):
            account.status = transition(ACCOUNT_TRANSITIONS, account.status, "VOID", entity="账号")
    if actor is not None:
        account.updated_by = actor


def apply_installment_cancellation_account_effect(
    session: Session,
    order: Order,
    *,
    actor: str,
) -> str | None:
    """终止分期合约后，将关联账号回流库存。"""
    if order.account_id is None:
        return None
    account = session.get(Account, order.account_id)
    if account is None:
        raise NotFound("分期合约关联账号不存在", details={"account_id": order.account_id})
    check_inventory_return(session, account)
    action = "CANCEL_STOCK"
    account.status = transition(ACCOUNT_TRANSITIONS, account.status, action, entity="账号")
    account.updated_by = actor
    return account.status


def _retire_account_on_plain_cancel(
    session: Session,
    order: Order,
    *,
    form_extra: Mapping[str, Any] | None,
    actor: str,
) -> None:
    """无已登记事件的取消：把账号从库存里收回来。

    账号状态只由事件驱动，因此「无已登记事件」意味着本单从未改变过账号状态：

    - 每个账号只绑定当前订单；取消后它没有继续留在库存的业务依据，
      置 ``VOID`` 退出库存，避免可被误卖或阻止同账号重新建单；
    - **代挂（DG）**另按 ``platform_unlist_scope`` 区分：仅「本系统下架」终止
      账号，平台下架时账号仍在平台挂出（原口径，保持不变）。
    """
    if order.account_id is None:
        return
    account = session.get(Account, order.account_id)
    if account is None:
        return
    if order.order_type == CONSIGNMENT_ORDER_TYPE:
        if (form_extra or {}).get("platform_unlist_scope") != "SYSTEM":
            return
        if account.status == AccountStatus.WAITING.value:
            account.status = AccountStatus.VOID.value
            account.updated_by = actor
        return
    # VOID 在状态机里是终态（ACCOUNT_TRANSITIONS["VOID"] 为空），已 VOID 时天然跳过。
    if ACCOUNT_TRANSITIONS.get(account.status, {}).get("VOID") is not None:
        account.status = transition(
            ACCOUNT_TRANSITIONS, account.status, "VOID", entity="账号"
        )
        account.updated_by = actor


def cancel_order(
    session: Session,
    order_id: int,
    *,
    actor: str,
    reason: str,
    form_extra: Mapping[str, Any] | None = None,
    form_extra_scope: str | None = None,
    form_extra_context: Mapping[str, Any] | None = None,
    user: CurrentUser | None = None,
    allow_recorded_rebate: bool = False,
    allow_returned_sales: bool = False,
) -> Order:
    """取消符合条件的订单，并在代挂出库时保留已登记返点。"""
    reason = required_text(reason, field="reason", message="取消必须填写原因")
    order = get_order(session, order_id, user)
    order = session.scalar(select(Order).where(Order.id == order.id).with_for_update().execution_options(populate_existing=True))
    if order is None:
        raise NotFound("订单不存在")
    assert_orders_visible(session, [order], user)
    posted_events = list(
        session.scalars(
            select(OrderEvent).where(
                OrderEvent.order_id == order.id,
                OrderEvent.is_posted.is_(True),
            )
        ).all()
    )
    if posted_events and not _can_cancel_after_consignment(order, posted_events, allow_recorded_rebate=allow_recorded_rebate):
        is_returned_offsale = (allow_returned_sales and form_extra_scope == "INVOID"
                               and (form_extra or {}).get("platform_unlist_scope") == "SYSTEM"
                               and can_offsale_after_returned_sales(
                                   session, order, posted_events, allow_recorded_rebate=allow_recorded_rebate,
                               ))
        if not is_returned_offsale:
            raise Validation("订单已有登记事件，不能直接取消，请通过相应的业务操作处理")
    checked = validate_form_extra(
        session, order_type_code=form_extra_scope or "ORDERCANC", values=form_extra,
        context={**(form_extra_context or {}), "reason": reason},
    )
    order.status = transition(ORDER_TRANSITIONS, order.status, "CANCEL", entity="订单")
    _retire_account_on_plain_cancel(session, order, form_extra=form_extra, actor=actor)
    if checked:
        order.form_extra = {**(order.form_extra or {}), **checked}
    order.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.ORDER_CANCEL,
        entity_type="order",
        entity_id=order.order_no,
        actor=actor,
        after={"status": order.status},
        reason=reason.strip(),
    )
    return order


__all__ = [
    "apply_cancellation_account_effect",
    "apply_installment_cancellation_account_effect",
    "assert_original_funding_consistent",
    "cancel_order",
    "cancellation_direction_for_offset_type",
    "get_cancellation_offset",
]
