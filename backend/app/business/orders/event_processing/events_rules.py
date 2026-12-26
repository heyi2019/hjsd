"""订单事件准入、重复售出判定与退款原交易校验。"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.inventory.identity import check_inventory_identity
from app.business.shared.cancellation.cancellation_model import get_cancellation_offset
from app.core.errors import NotFound, Validation
from app.core.input_validation import required_text
from app.domain.enums import AccountStatus, EventType, OrderStatus, OrderType, SaleMode
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent


def _assert_resale_allowed(
    session: Session, order: Order, last_sell_id: int, *, allow_unbound_import: bool,
) -> None:
    """最近售出后没有再次买入时，须确认已取消售出且回到库存。"""
    cancelled_sale = session.scalar(select(OrderEvent.id).where(
        OrderEvent.order_id == order.id, OrderEvent.event_type == EventType.CANCEL.value,
        OrderEvent.offset_event_id == last_sell_id, OrderEvent.is_posted.is_(True),
    ).limit(1))
    account = session.get(Account, order.account_id) if order.account_id is not None else None
    if allow_unbound_import and account is None and order.status == OrderStatus.ACTIVE.value and cancelled_sale is not None:
        return
    if account is not None and account.status == AccountStatus.WAITING.value:
        if cancelled_sale is not None:
            return
        cancelled_installment_sale = session.scalar(select(OrderEvent.id).where(
            OrderEvent.id == last_sell_id,
            OrderEvent.form_extra["sale_mode"].as_string() == SaleMode.INSTALLMENT.value,
            select(Installment.id).where(
                Installment.order_id == order.id, Installment.status == "CANCELLED",
            ).exists(),
        ))
        if cancelled_installment_sale is not None:
            return
    raise Validation("每张订单只能登记一次 SELL；重开 BUY 或取消售出并回到库存后可再次售出")


def _assert_sellable_order(session: Session, order: Order, *, allow_unbound_import: bool = False) -> None:
    """同一快照核对采购凭证和上一次售出，重开 BUY 后允许再次售出。"""
    active_installment = select(Installment.id).where(
        Installment.order_id == order.id, Installment.status != "CANCELLED",
    ).limit(1)
    if order.order_type in {OrderType.TH.value, OrderType.DG.value} and session.scalar(active_installment) is not None:
        raise Validation(f"{order.order_type} 已建立分期合约，只能通过分期收款，不能重复登记 SELL")

    last_buy_id, last_sell_id = session.execute(select(
        func.max(OrderEvent.id).filter(OrderEvent.event_type == EventType.BUY.value),
        func.max(OrderEvent.id).filter(OrderEvent.event_type == EventType.SELL.value),
    ).where(
        OrderEvent.order_id == order.id, OrderEvent.is_posted.is_(True),
        OrderEvent.event_type.in_((EventType.BUY.value, EventType.SELL.value)),
    )).one()
    if last_sell_id is not None and (last_buy_id is None or last_buy_id < last_sell_id):
        _assert_resale_allowed(session, order, last_sell_id, allow_unbound_import=allow_unbound_import)

    account = session.get(Account, order.account_id) if order.account_id is not None else None
    if account is not None and account.status == AccountStatus.WAITING.value:
        # 存量重复库存不能从任一入口再次售出，待业务核实后再处理。
        check_inventory_identity(session, account.game_account, account.game_type, exclude_id=account.id)
    if order.order_type == OrderType.TH.value and last_buy_id is None:
        cancelled_installment = session.scalar(select(Installment.id).where(
            Installment.order_id == order.id, Installment.status == "CANCELLED",
        ).limit(1))
        if cancelled_installment is None or account is None or account.status != AccountStatus.WAITING.value:
            raise Validation(
                "TH 售出前必须在本订单登记已过账 BUY 事件",
                details={"order_no": order.order_no, "account_id": order.account_id},
            )
    if order.order_type != OrderType.HS.value:
        return

    if session.scalar(active_installment) is not None:
        raise Validation("HS 已建立分期合约，必须通过分期收款并在结清后交付")
    if order.account_id is None:
        if allow_unbound_import:
            if last_buy_id is not None:
                return
            raise Validation("历史回收售出前须导入对应的买入事件")
        raise Validation(
            "回收账号售出必须关联已回收的库存账号",
            details={"order_type": order.order_type, "account_id": None},
        )

    if account is None:
        raise NotFound(f"账号 {order.account_id} 不存在", details={"account_id": order.account_id})
    if account.status != AccountStatus.WAITING.value:
        raise Validation(
            "账号必须先完成回收并进入库存后才能售出",
            details={"account_status": account.status, "account_id": account.id},
        )
    if last_buy_id is None:
        raise Validation(
            "本订单缺少采购入库记录，不能售出",
            details={"order_no": order.order_no, "account_id": account.id},
        )


def _assert_purchase_allowed(session: Session, order: Order, *, refund: bool) -> None:
    if order.status == OrderStatus.INSTALLMENT.value or session.scalar(select(Installment.id).where(
        Installment.order_id == order.id, Installment.status != "CANCELLED",
    ).limit(1)) is not None:
        raise Validation("订单已建立分期合约，不能追加买入或退回买入款，请通过分期合约办理")
    if refund and order.status == OrderStatus.COMPLETED.value:
        raise Validation("订单已售出，请先取消售出再退回买入款")


def _assert_event_allowed(
    session: Session,
    order: Order,
    event_type: str,
    *,
    offset_event_id: int | None = None,
    reason: str | None = None,
    allow_unbound_import: bool = False,
) -> OrderEvent | None:
    """按业务类型限制事件组合，退款时返回原交易。"""
    if event_type == EventType.BUY.value:
        if order.order_type == OrderType.HS.value and order.account_id is None and not allow_unbound_import:
            if not (order.account_snapshot or {}).get("game_account"):
                raise Validation(
                    "回收订单建单时必须填写游戏账号并绑定库存账号",
                    details={"field": "game_account"},
                )
            raise Validation("回收订单 BUY 必须关联建单时绑定的库存账号")
        if order.order_type == OrderType.DG.value:
            raise Validation("代挂业务不允许 BUY 事件")
        _assert_purchase_allowed(session, order, refund=False)
    elif event_type == EventType.SELL.value:
        _assert_sellable_order(session, order, allow_unbound_import=allow_unbound_import)
    elif event_type == EventType.CANCEL.value:
        required_text(reason, field="reason", message="取消操作必须填写原因")
        if offset_event_id is None:
            raise Validation(
                "事件型 CANCEL 必须指定 offset_event_id",
                details={"field": "offset_event_id"},
            )
        offset = get_cancellation_offset(session, offset_event_id, order_id=order.id)
        if offset.event_type == EventType.BUY.value:
            _assert_purchase_allowed(session, order, refund=True)
        return offset
    return None
