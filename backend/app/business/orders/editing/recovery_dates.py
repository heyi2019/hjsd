"""分期处置日与回收库存的非现金入库日属于同一业务事实。"""
from datetime import date

from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.business.orders.inventory_dates import inventory_events, validate_inventory_dates
from app.business.shared.installments.dates import validate_recovery_date, validate_recovery_overdue
from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.errors import Conflict, Validation
from app.core.security import CurrentUser
from app.domain.foundation import BusinessOperationOperator
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment, InstallmentDisposition
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit
from app.shared.orders.order_access import assert_orders_visible


def _related_order(db: Session, order_id: int, user: CurrentUser | None) -> Order:
    try:
        order = db.scalar(select(Order).where(Order.id == order_id).with_for_update(nowait=True)
                          .execution_options(populate_existing=True))
    except OperationalError as exc:
        if getattr(exc.orig, "sqlstate", None) == "55P03":
            raise Conflict("关联回收订单正在更新，请稍后重试") from exc
        raise
    if order is None:
        raise Validation("回收关联订单不存在")
    assert_orders_visible(db, [order], user)
    return order


def shift_recovery_entry(db: Session, row: InstallmentDisposition, day: date, actor: str,
                         user: CurrentUser | None) -> None:
    """原合约日期变动只更正子单入库，子单独立的转售及资金日期不随之改动。"""
    if row.related_order_id is not None:
        child = _related_order(db, row.related_order_id, user)
        stock = db.get(Account, child.account_id, with_for_update=True, populate_existing=True)
        purchase = db.scalar(select(OrderEvent).where(
            OrderEvent.order_id == child.id, OrderEvent.is_posted.is_(True), OrderEvent.event_type == "BUY",
            OrderEvent.source_type == "INSTALLMENT_RECOVERY",
        ).with_for_update())
        contract = db.get(Installment, row.installment_id)
        if purchase is None or stock is None or contract is None or purchase.source_id != contract.inst_no:
            raise Validation("回收订单缺少对应的入库记录")
        events = inventory_events(db, child.id)
        if any(event.event_type == "SELL" and event.occurred_on < day for event in events):
            raise Validation("回收日期不能晚于转售日期")
        record_audit(db, action="ORDER_UPDATE", entity_type="order", entity_id=child.order_no, actor=actor,
                     before={"trade_date": child.trade_date.isoformat(), "recovery_id": row.id},
                     after={"trade_date": day.isoformat(), "recovery_id": row.id})
        child.trade_date = purchase.occurred_on = day
        child.updated_by = purchase.updated_by = actor
        # 转售后再次买入的账号，其当前库龄由最后一次有效买入决定。
        if not any(event.event_type == "BUY" and event.id > purchase.id for event in events):
            stock.buy_date = day
            stock.inventory_entry_at = business_timestamp(day, purchase.posted_at or purchase.created_at)
            stock.updated_by = actor
        validate_inventory_dates(db, child, events=events)
    row.occurred_on, row.updated_by = day, actor


def shift_source_recovery(db: Session, order: Order, day: date, actor: str, user: CurrentUser | None) -> None:
    pair = db.execute(select(InstallmentDisposition, Installment).join(
        Installment, Installment.id == InstallmentDisposition.installment_id,
    ).where(InstallmentDisposition.related_order_id == order.id,
            InstallmentDisposition.action == "RECOVER")).one_or_none()
    if pair is None:
        return
    recovery, contract = pair
    _related_order(db, contract.order_id, user)
    validate_recovery_date(db, contract, day)
    validate_recovery_overdue(db, contract, day)
    operation = db.scalar(select(BusinessOperationOperator).where(
        BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == contract.inst_no,
        BusinessOperationOperator.operation_key == "RECOVER",
    ).with_for_update())
    if operation:
        operation.occurred_at = business_timestamp(day, operation.occurred_at)
        operation.updated_by = actor
    record_audit(db, action="ORDER_UPDATE", entity_type="installment", entity_id=contract.inst_no, actor=actor,
                 before={"recovered_on": recovery.occurred_on.isoformat()},
                 after={"recovered_on": day.isoformat(), "related_order_id": order.id})
    recovery.occurred_on, recovery.updated_by = day, actor
