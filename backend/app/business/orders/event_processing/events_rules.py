"""business.orders.event_processing.events_rules：事件准入规则、冲销配对与账号状态派生（ORD-02）。

由 `orders.event_processing.events.post_event` 调用；本模块不负责事件落库与流水生成。
"""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from app.core.input_validation import required_text
from app.core.money import to_money
from app.domain.foundation import Pool
from app.settings.field_definitions.pools import assert_pool_usable
from ...shared.cancellation_model import (
    apply_cancellation_account_effect,
    get_cancellation_offset,
)
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import (
    NotFound,
    Validation,
)
from app.core.state_machine import (
    ACCOUNT_TRANSITIONS,
    transition,
)
from app.domain.enums import (
    AccountStatus,
    EventType,
    OrderStatus,
    OrderType,
)
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent

def _assert_sellable_order(session: Session, order: Order, *, allow_unbound_import: bool = False) -> None:
    """库存账号售出必须建立在已采购入库之上。"""
    if order.order_type != "HS":
        if order.order_type == OrderType.TH.value:
            # 提号订单的采购与售出都登记在同一来源订单。
            purchased = session.scalar(
                select(OrderEvent.id)
                .where(
                    OrderEvent.order_id == order.id,
                    OrderEvent.event_type == EventType.BUY.value,
                    OrderEvent.is_posted.is_(True),
                )
                .limit(1)
            )
            if purchased is None:
                cancelled_installment = session.scalar(select(Installment.id).where(
                    Installment.order_id == order.id, Installment.status == "CANCELLED"
                ).limit(1))
                account = session.get(Account, order.account_id) if order.account_id is not None else None
                if cancelled_installment is None or account is None or account.status != AccountStatus.WAITING.value:
                    raise Validation(
                        "TH 售出前必须在本订单登记已过账 BUY 事件",
                        details={"order_no": order.order_no, "account_id": order.account_id},
                    )
        return

    if session.scalar(
        select(Installment.id).where(Installment.order_id == order.id, Installment.status != "CANCELLED")
    ) is not None:
        raise Validation("HS 已建立分期合约，必须通过分期收款并在结清后交付")
    if order.account_id is None:
        if allow_unbound_import:
            purchased = session.scalar(select(OrderEvent.id).where(
                OrderEvent.order_id == order.id, OrderEvent.event_type == EventType.BUY.value,
                OrderEvent.is_posted.is_(True),
            ).limit(1))
            if purchased is not None:
                return
            raise Validation("历史回收售出前须导入对应的买入事件")
        raise Validation(
            "回收账号售出必须关联已回收的库存账号",
            details={"order_type": order.order_type, "account_id": None},
        )

    account = session.get(Account, order.account_id)
    if account is None:
        raise NotFound(f"账号 {order.account_id} 不存在", details={"account_id": order.account_id})
    if account.status != AccountStatus.WAITING.value:
        raise Validation(
            "账号必须先完成回收并进入库存后才能售出",
            details={"account_status": account.status, "account_id": account.id},
        )

    purchased = session.scalar(
        select(OrderEvent.id)
        .where(
            OrderEvent.order_id == order.id,
            OrderEvent.event_type == EventType.BUY.value,
            OrderEvent.is_posted.is_(True),
        )
        .limit(1)
    )
    if purchased is None:
        raise Validation(
            "本订单缺少采购入库记录，不能售出",
            details={"order_no": order.order_no, "account_id": account.id},
        )


def _assert_event_allowed(
    session: Session,
    order: Order,
    event_type: str,
    *,
    offset_event_id: int | None = None,
    reason: str | None = None,
    allow_unbound_import: bool = False,
) -> OrderEvent | None:
    """按业务类型限制事件组合，避免只依赖资金账户解析间接拦截非法动作。"""
    if order.order_type == OrderType.HS.value and event_type == EventType.BUY.value and order.account_id is None and not allow_unbound_import:
        # 回收订单在建单时必须已完成账号绑定；事件登记不再补建库存账号。
        if not (order.account_snapshot or {}).get("game_account"):
            raise Validation(
                "回收订单建单时必须填写游戏账号并绑定库存账号",
                details={"field": "game_account"},
            )
        raise Validation("回收订单 BUY 必须关联建单时绑定的库存账号")
    if order.order_type == OrderType.DG.value and event_type == EventType.BUY.value:
        raise Validation("代挂业务不允许 BUY 事件")
    if order.order_type in {"TH", "DG"} and event_type == EventType.SELL.value:
        installment = session.scalar(
            select(Installment).where(Installment.order_id == order.id, Installment.status != "CANCELLED")
        )
        if installment is not None:
            raise Validation(
                f"{order.order_type} 已建立分期合约，只能通过分期收款，不能重复登记 SELL"
            )
    if event_type == EventType.SELL.value:
        last_sell_id = session.scalar(
            select(OrderEvent.id).where(
                OrderEvent.order_id == order.id,
                OrderEvent.event_type == EventType.SELL.value,
                OrderEvent.is_posted.is_(True),
            ).order_by(OrderEvent.id.desc()).limit(1)
        )
        if last_sell_id is not None:
            # 重开 BUY（COMPLETED → BUY → ACTIVE）后允许再次售出闭环；
            # 只在「最近一次 SELL 之后没有新的 BUY」时才拦重复售出。
            last_buy_id = session.scalar(
                select(OrderEvent.id).where(
                    OrderEvent.order_id == order.id,
                    OrderEvent.event_type == EventType.BUY.value,
                    OrderEvent.is_posted.is_(True),
                ).order_by(OrderEvent.id.desc()).limit(1)
            )
            if last_buy_id is None or last_buy_id < last_sell_id:
                account = session.get(Account, order.account_id) if order.account_id is not None else None
                cancelled_sale = session.scalar(select(OrderEvent.id).where(
                    OrderEvent.order_id == order.id, OrderEvent.event_type == "CANCEL",
                    OrderEvent.offset_event_id == last_sell_id, OrderEvent.is_posted.is_(True),
                ).limit(1))
                cancelled_installment = session.scalar(select(Installment.id).where(
                    Installment.order_id == order.id, Installment.status == "CANCELLED"
                ).limit(1))
                last_sell = session.get(OrderEvent, last_sell_id)
                cancelled_installment_sale = cancelled_installment is not None and last_sell is not None and (last_sell.form_extra or {}).get("sale_mode") == "INSTALLMENT"
                historical_resale = (allow_unbound_import and account is None
                                     and order.status == OrderStatus.ACTIVE.value and cancelled_sale is not None)
                if not historical_resale and (account is None or account.status != AccountStatus.WAITING.value or (cancelled_sale is None and not cancelled_installment_sale)):
                    raise Validation("每张订单只能登记一次 SELL；重开 BUY 或取消售出并回到库存后可再次售出")
    if event_type == EventType.CANCEL.value:
        required_text(reason, field="reason", message="CANCEL 必须填写冲销原因")
        if offset_event_id is None:
            raise Validation(
                "事件型 CANCEL 必须指定 offset_event_id",
                details={"field": "offset_event_id"},
            )
        return get_cancellation_offset(session, offset_event_id, order_id=order.id)
    return None




def _assert_pool_active(session: Session, pool_id: int) -> Pool:
    """停用池不得用于新记录（QLT-01-04：主数据一致性校验）。"""
    return assert_pool_usable(session, pool_id)


def _apply_account_effect(
    session: Session,
    order: Order,
    event_type: str,
    amount: Decimal,
    *,
    offset_event: OrderEvent | None = None,
    reopened_at: datetime | None = None,
    cancel_fully_consumed: bool = True,
    actor: str | None = None,
) -> None:
    """账号状态与成本只由事件驱动（ACC-01-03/04）。"""
    if order.account_id is None:
        return
    account = session.get(Account, order.account_id)
    if account is None:
        return
    if event_type == EventType.BUY.value:
        account.cost_amount = to_money(account.cost_amount) + amount
        account.buy_date = order.trade_date
        if reopened_at is not None:
            account.inventory_entry_at = reopened_at
        # 买号统一使用 BUY_STOCK；全款/分期由 SELL 的 SALE_MODE 属性区分，
        # 不再把“信用买入”伪装成账号状态动作。
        target = ACCOUNT_TRANSITIONS.get(account.status, {}).get("BUY_STOCK")
        if target is not None:
            account.status = target
    elif event_type == EventType.SELL.value:
        account.status = transition(ACCOUNT_TRANSITIONS, account.status, "SELL", entity="账号")
    elif event_type == EventType.CANCEL.value:
        apply_cancellation_account_effect(
            account,
            amount,
            offset_event=offset_event,
            cancel_fully_consumed=cancel_fully_consumed,
            actor=actor,
        )
        return
    if actor is not None:
        account.updated_by = actor


__all__ = [
    "_apply_account_effect",
    "_assert_event_allowed",
    "_assert_pool_active",
    "_assert_sellable_order",
]
