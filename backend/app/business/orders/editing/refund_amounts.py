"""更正实际退款，按原交易累计退款判断库存与本金变化。"""
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.inventory.identity import check_inventory_return
from app.business.shared.cancellation.cancellation_model import (
    assert_original_funding_consistent, cancellation_direction_for_offset_type,
)
from app.business.shared.cancellation.refund_basis import commission_receipts
from app.core.errors import PermissionDenied, Validation
from app.core.security import CurrentUser
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.domain.enums import SALE_RETURN_ORDER_TYPES
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit


def _sync_refund_state(db: Session, order: Order, account: Account, original: OrderEvent, full: bool, actor: str) -> None:
    sale = original.event_type == "SELL"
    if full:
        if sale:
            check_inventory_return(db, account)
        action = "CANCEL_SELL" if sale and order.order_type in SALE_RETURN_ORDER_TYPES else "CANCEL"
        order.status = transition(ORDER_TRANSITIONS, order.status, action, entity="订单")
        account.status = transition(ACCOUNT_TRANSITIONS, account.status, "CANCEL_SELL" if sale else "VOID", entity="账号")
    elif sale and order.status in {"ACTIVE", "CANCELLED"} and account.status == "WAITING":
        # 只有回库后新增的上架依赖这次退货，原售出之前的挂牌历史不受影响。
        if db.scalar(select(OrderEvent.id).where(
            OrderEvent.order_id == order.id, OrderEvent.is_posted.is_(True), OrderEvent.id > original.id,
            OrderEvent.event_type == "OPERATE", OrderEvent.form_extra["operation_type"].as_string() == "CONSIGNMENT",
        ).limit(1)) is not None:
            raise Validation("回库后已有上架记录，不能通过更正退款撤销该次回库")
        order.status, account.status = "COMPLETED", "SOLD"
    elif not sale and order.status == "CANCELLED" and account.status == "VOID":
        check_inventory_return(db, account)
        order.status, account.status = "ACTIVE", "WAITING"
    else:
        raise Validation("退款后订单状态已变化，无法恢复原交易")
    order.updated_by = account.updated_by = actor


def sync_refund_amounts(db: Session, order: Order, flows: list[Cashflow],
                        originals: dict[str, Decimal], user: CurrentUser, previous_amounts: dict[int, Decimal],
                        payment_fields: dict[str, set[str]]) -> Decimal:
    actor = user.username
    events = db.scalars(select(OrderEvent).where(
        OrderEvent.order_id == order.id, OrderEvent.is_posted.is_(True),
        OrderEvent.event_type.in_(("BUY", "SELL", "CANCEL")),
    ).order_by(OrderEvent.id).with_for_update().execution_options(populate_existing=True)).all()
    by_no = {event.event_no: event for event in events}
    transactions = {event.id: event for event in events if event.event_type in {"BUY", "SELL"}}
    account = db.get(Account, order.account_id)
    delta = Decimal("0")
    changed = {}
    for flow in flows:
        event = by_no.get(flow.source_id)
        if event is None or event.event_type != "CANCEL" or event.offset_event_id not in transactions:
            raise Validation("退款缺少原交易")
        original = transactions[event.offset_event_id]
        assert_original_funding_consistent(db, original)
        if (event.amount != originals[flow.flow_no] or event.pool_id != flow.pool_id
                or flow.direction != cancellation_direction_for_offset_type(original.event_type)
                or flow.accounting_attribute != "REFUND"):
            raise Validation("退款与原交易的金额、方向或账户不一致")
        changed[event.id] = event.amount
        if flow.occurred_on < original.occurred_on:
            raise Validation("退款日期不能早于原交易")
        fields = payment_fields.get(flow.flow_no, set())
        if "occurred_at" in fields:
            event.occurred_on, event.posted_at = flow.occurred_on, flow.created_at
        if "operator_user_ids" in fields:
            event.operator_user_ids = flow.operator_user_ids
        event.amount = flow.amount
        event.updated_by = actor
        record_audit(db, action="ORDER_UPDATE", entity_type="inventory_event_edit", entity_id=event.id,
                     actor=actor, before={"amount": str(changed[event.id])}, after={"amount": str(event.amount)})
    receipts = commission_receipts(db, transactions.values()) if order.order_type == "DG" else {}
    # 一次遍历按原交易分组退款，避免每笔原交易都线性扫描全部事件（O(T×E) → O(T+E)）。
    refunds_by_original: dict[int, list[OrderEvent]] = {}
    for event in events:
        if event.event_type == "CANCEL" and event.offset_event_id is not None:
            refunds_by_original.setdefault(event.offset_event_id, []).append(event)
    max_transaction_id = max(transactions, default=0)
    latest_buy_id = max((e.id for e in transactions.values() if e.event_type == "BUY"), default=0)
    for original in transactions.values():
        refunds = refunds_by_original.get(original.id, [])
        if not refunds or (original.id not in previous_amounts and not any(e.id in changed for e in refunds)):
            continue
        old = sum(changed.get(e.id, e.amount) for e in refunds)
        total = sum(e.amount for e in refunds)
        if any(e.occurred_on < original.occurred_on for e in refunds):
            raise Validation("退款日期不能早于原交易")
        limit = receipts.get(original.id, original.amount)
        if total > limit:
            raise Validation("累计退款不能超过原交易金额")
        later = original.id < max_transaction_id
        if original.event_type == "BUY":
            delta += old - total
            # 售出回库后再退本轮买入款，退款发生在售出之后，仍能切换全退状态。
            # 旧买入和后续已重新售出的退款只调金额，不改变现有库存。
            later = original.id != latest_buy_id or refunds[-1].id < max_transaction_id
        previous = previous_amounts.get(original.id, limit)
        if (old == previous) == (total == limit):
            continue
        # 后续已再售，旧售出的全退回库已发生。更正实退额时保留该事实，供代挂退出核对。
        if (order.order_type == "DG" and original.event_type == "SELL" and later
                and old == previous and total < limit
                and not any((item.form_extra or {}).get("sale_cancel_finalized") for item in refunds)):
            returned = max(refunds, key=lambda item: item.id)
            returned.form_extra = {**(returned.form_extra or {}), "sale_cancel_finalized": True}
            returned.updated_by = actor
            record_audit(db, action="ORDER_UPDATE", entity_type="inventory_event_edit", entity_id=returned.id,
                         actor=actor, before={"sale_cancel_finalized": False}, after={"sale_cancel_finalized": True})
            continue
        # 明确办理取消入库、系统下架或退货回库后，改实退额不撤销已办理的业务。
        if order.status == "CANCELLED" and ((order.form_extra or {}).get("platform_unlisted_at") or old < previous):
            continue
        if later or any((e.form_extra or {}).get("sale_cancel_finalized") for e in refunds):
            continue
        # 更正原买卖金额也可能让部分退款转为全退，或恢复原交易。
        if not user.can_change_action("CANCEL"):
            raise PermissionDenied("退款状态变更需要取消退款权限")
        before = {"order_status": order.status, "account_status": account.status}
        _sync_refund_state(db, order, account, original, total == limit, actor)
        record_audit(db, action="ORDER_UPDATE", entity_type="order", entity_id=order.order_no, actor=actor,
                     before=before, after={"order_status": order.status, "account_status": account.status})
    return delta
