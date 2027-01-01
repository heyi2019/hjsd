"""分期回收形成独立库存、回收订单和非现金买入事件。"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy.orm import Session

from app.business.inventory.account_create import create_account
from app.business.inventory.identity import check_inventory_return
from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.state_machine import ACCOUNT_TRANSITIONS, transition
from app.core.time import now_second
from app.domain.enums import AuditAction, EventType
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.settings.field_definitions.order_types import require_order_type_by_code
from app.settings.field_definitions.sequences import next_order_no
from app.shared.audit import record_audit
from app.shared.business_numbering import event_no as next_event_no


def create_recovered_stock(
    session: Session, installment: Installment, order: Order, account: Account, *,
    cost: Decimal, occurred_on: date, actor: str,
) -> tuple[Order, datetime]:
    # 原库存保留已售状态，回收形成独立的库存和订单，避免重售改写原账。
    transition(ACCOUNT_TRANSITIONS, account.status, "RECOVER", entity="账号")
    check_inventory_return(session, account)
    new_account = create_account(
        session, actor=actor, game_account=account.game_account,
        game_type=account.game_type, business_mode=account.business_mode,
        inventory_type=account.inventory_type, game_password=account.game_password,
        camp_account=account.camp_account, channel_region=account.channel_region,
        bound_phone=account.bound_phone, has_secondary=account.has_secondary,
        secondary_images=account.secondary_images, wallet_realname=account.wallet_realname,
        wallet_realname_images=account.wallet_realname_images,
        account_description=account.account_description, account_images=account.account_images,
        note=account.note,
        extra_values=account.form_extra,
    )
    new_account.bind_order_type(order.order_type)
    new_account.cost_amount = cost
    posted_at = now_second()
    new_account.inventory_entry_at = business_timestamp(occurred_on, posted_at)
    new_account.buy_date = occurred_on
    order_type = require_order_type_by_code(session, order.order_type)
    account_snapshot = {
        **(order.account_snapshot or {}),
        "game_account": account.game_account,
        "game_type": account.game_type,
        "game_password": account.game_password,
        "camp_account": account.camp_account,
        "channel_region": account.channel_region,
        "bound_phone": account.bound_phone,
        "has_secondary": account.has_secondary,
        "wallet_realname": account.wallet_realname,
        "note": account.note,
    }
    new_order = Order(
        order_no=next_order_no(session, order_type), order_type=order.order_type,
        trade_date=occurred_on, account_snapshot=account_snapshot,
        account_id=new_account.id, status="ACTIVE", form_extra={"business_responsible_ids": order.business_operator_ids},
        created_by=actor, updated_by=actor,
    )
    session.add(new_order)
    session.flush()
    record_audit(
        session, action=AuditAction.ORDER_CREATE, entity_type="order", entity_id=new_order.order_no,
        actor=actor, after={"order_type": new_order.order_type, "status": new_order.status,
                            "recovered_from_installment": installment.inst_no},
    )
    session.add(OrderEvent(
        event_no=next_event_no(session, order_no=new_order.order_no,
                               order_id=new_order.id, event_type=EventType.BUY.value),
        order_id=new_order.id, event_type=EventType.BUY.value, amount=cost,
        portion="GROSS", occurred_on=occurred_on, is_posted=True, posted_at=posted_at,
        source_type="INSTALLMENT_RECOVERY", source_id=installment.inst_no,
        created_by=actor, updated_by=actor,
    ))
    return new_order, posted_at
