"""订单事件引发的库存变更和订单状态推进。"""
from datetime import datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.shared.recovered_sale import link_recovered_sale, reconcile_resale
from app.business.inventory.identity import check_inventory_return
from app.business.shared.cancellation.cancellation_model import apply_cancellation_account_effect
from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.money import to_money
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.domain.enums import EventType, OrderStatus, SALE_RETURN_ORDER_TYPES
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit


def _apply_account_effect(
    session: Session,
    order: Order,
    account: Account | None,
    event_type: str,
    amount: Decimal,
    *,
    offset_event: OrderEvent | None = None,
    buy_at: datetime | None = None,
    reopening: bool = False,
    cancel_fully_consumed: bool = True,
    actor: str | None = None,
) -> None:
    """账号状态与成本只由事件驱动（ACC-01-03/04）。"""
    if account is None:
        return
    if event_type == EventType.BUY.value:
        account.cost_amount = to_money(account.cost_amount) + amount
        account.buy_date = buy_at.date() if buy_at else order.trade_date
        # 首次过账替换建单时的默认时间，保留已明确登记的入库时间。重新入库则开始新的库存周期。
        if buy_at is not None and (
            reopening or account.inventory_entry_at is None
            or account.inventory_entry_at == order.created_at.replace(microsecond=0)
        ):
            account.inventory_entry_at = buy_at
        # 买号统一使用 BUY_STOCK；全款/分期由 SELL 的 SALE_MODE 属性区分，
        # 不再把“信用买入”伪装成账号状态动作。
        target = ACCOUNT_TRANSITIONS.get(account.status, {}).get("BUY_STOCK")
        if target is not None:
            if account.status != target and target == "WAITING":
                check_inventory_return(session, account)
            account.status = target
    elif event_type == EventType.SELL.value:
        account.status = transition(ACCOUNT_TRANSITIONS, account.status, "SELL", entity="账号")
    elif event_type == EventType.CANCEL.value:
        if cancel_fully_consumed and offset_event is not None and offset_event.event_type == EventType.SELL.value:
            check_inventory_return(session, account)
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


def apply_event_state(
    session: Session,
    order: Order,
    event: OrderEvent,
    *,
    offset: OrderEvent | None,
    cancel_fully_consumed: bool,
    can_reopen_for_buy: bool,
    installment_sale: bool,
    historical_import: bool,
    actor: str,
) -> None:
    """历史售出补退只影响原交易的资金，不改变当前库存和订单。"""
    if event.event_type not in {EventType.BUY.value, EventType.SELL.value, EventType.CANCEL.value}:
        return
    sale_refund = offset is not None and offset.event_type == EventType.SELL.value
    # 显式退货和全额退款都只回库一次。回库或重开买入后，旧售出只允许补记资金。
    finalized = sale_refund and (event.form_extra or {}).get("sale_cancel_finalized") is True
    if sale_refund:
        if order.status == OrderStatus.ACTIVE.value:
            return
        latest_sell_id = session.scalar(
            select(OrderEvent.id).where(
                OrderEvent.order_id == order.id,
                OrderEvent.event_type == EventType.SELL.value,
                OrderEvent.is_posted.is_(True),
            ).order_by(OrderEvent.id.desc()).limit(1)
        )
        if latest_sell_id != offset.id:
            return

    account = session.get(Account, order.account_id) if order.account_id is not None else None
    before = None
    if finalized and not cancel_fully_consumed:
        before = {"order_status": order.status, "account_status": account.status if account else None}
    close_transaction = cancel_fully_consumed or finalized
    buy_at = None
    new_inventory_cycle = can_reopen_for_buy
    if event.event_type == EventType.BUY.value:
        new_inventory_cycle = new_inventory_cycle or session.scalar(select(OrderEvent.id).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type == "BUY",
            OrderEvent.is_posted.is_(True), OrderEvent.id < event.id,
        ).limit(1)) is not None
        if not historical_import:
            buy_at = business_timestamp(event.occurred_on, event.posted_at)
        elif new_inventory_cycle:
            # 首轮导入保留主表入库时刻，重开时明细只提供日期，不能沿用首轮时间。
            buy_at = datetime.combine(event.occurred_on, datetime.min.time())
    _apply_account_effect(
        session, order, account, event.event_type, event.amount, buy_at=buy_at,
        reopening=new_inventory_cycle,
        offset_event=offset, cancel_fully_consumed=close_transaction, actor=actor,
    )
    if event.event_type == EventType.SELL.value and not installment_sale:
        # 分期售出由合约推进订单状态，全款直接完成。
        order.status = transition(ORDER_TRANSITIONS, order.status, "COMPLETE", entity="订单")
        link_recovered_sale(session, order, occurred_on=event.occurred_on, actor=actor, note=event.note)
    elif event.event_type == EventType.BUY.value and can_reopen_for_buy:
        order.status = transition(ORDER_TRANSITIONS, order.status, "BUY", entity="订单")
        # 回收子单重开后已在库，旧转售仅留在审计中，下一次售出重新关联。
        reconcile_resale(session, order, actor)
    elif event.event_type == EventType.CANCEL.value and close_transaction:
        return_to_stock = (
            sale_refund and (order.account_id is not None or historical_import)
            and order.order_type in SALE_RETURN_ORDER_TYPES
        )
        action = "CANCEL_SELL" if return_to_stock else "CANCEL"
        order.status = transition(ORDER_TRANSITIONS, order.status, action, entity="订单")
        if sale_refund:
            reconcile_resale(session, order, actor)
        if before is not None:
            order.updated_by = actor
            record_audit(session, action="ORDER_CANCEL", entity_type="sale_cancel", entity_id=order.order_no,
                         actor=actor, before=before, reason=event.reason,
                         after={"order_status": order.status, "account_status": account.status if account else None})
