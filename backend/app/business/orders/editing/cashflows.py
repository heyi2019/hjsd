"""订单详情中的资金明细编辑。"""
from decimal import Decimal

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.shared.orders.order_amounts import can_correct_linked_amount, is_initial_order_cost
from app.shared.audit import record_audit
from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser, PERM_ORDER_EVENT_POST, PERM_FINANCE_READ
from app.core.errors import PermissionDenied
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.enums import CashflowSourceType
from app.domain.foundation import Pool
from app.domain.users import User
from app.settings.field_definitions.pools import assert_pool_usable

from app.business.shared.cancellation.refund_basis import commission_receipts
from app.business.shared.cancellation.cancellation_model import assert_original_funding_consistent
from app.business.shared.order_detail.timestamps import business_timestamp
from .events import EventEdit
from .amounts.linked import sync_linked_amounts
from .expected import before_date_shift, check_expected
from .schemas import ExecutionCashflowEditItem, ExecutionEditRequest


def _check_cashflow_snapshot(item: ExecutionCashflowEditItem, flow: Cashflow, shifted_days: int) -> None:
    occurred_at = business_timestamp(flow.occurred_on, flow.created_at)
    check_expected(item.expected, {
        "amount": flow.amount,
        "pool_id": flow.pool_id,
        "note": flow.note or "",
        "occurred_at": before_date_shift(occurred_at, shifted_days)[0],
        "operator_user_ids": flow.operator_user_ids or [],
    }, "资金明细")


def check_linked_cashflow_snapshots(items: list[ExecutionCashflowEditItem], changes: list[EventEdit], shifted_days: int = 0) -> set[str]:
    """Check locked snapshots before event edits change their linked cashflows."""
    flows = {change.flow.flow_no: change.flow for change in changes if change.flow is not None}
    checked = set()
    for item in items:
        flow = flows.get(item.flow_no)
        if flow is not None:
            _check_cashflow_snapshot(item, flow, shifted_days)
            checked.add(item.flow_no)
    return checked


def lock_edit_pools(db: Session, order_id: int, payload: ExecutionEditRequest, user: CurrentUser) -> None:
    """按账户编号取得与对账相同的锁，再锁事件及流水。"""
    event_ids = [item.id for item in payload.events if item.occurred_at is not None or item.amount != item.expected_amount
                 or "note" in item.model_fields_set or "operator_user_ids" in item.model_fields_set or item.form_extra is not None]
    flow_items = [item for item in payload.cashflows if item.amount is not None or item.occurred_at is not None or item.pool_id is not None
                  or "note" in item.model_fields_set or "operator_user_ids" in item.model_fields_set]
    if not event_ids and not flow_items:
        return
    event_nos = select(OrderEvent.event_no).where(OrderEvent.order_id == order_id, OrderEvent.id.in_(event_ids))
    event_flow = and_(Cashflow.source_type == CashflowSourceType.ORDER_EVENT.value, Cashflow.source_id.in_(event_nos))
    named_flow = and_(Cashflow.order_id == order_id, Cashflow.flow_no.in_([item.flow_no for item in flow_items]))
    pool_ids = set(db.scalars(select(Cashflow.pool_id).where(or_(event_flow, named_flow))).all())
    if any(not user.can_see_pool(pool_id) for pool_id in pool_ids):
        raise NotFound("关联资金流水不存在")
    target_pool_ids = set()
    for item in flow_items:
        if item.pool_id is not None:
            if not user.can_see_pool(item.pool_id):
                raise NotFound("资金账户不存在", details={"pool_id": item.pool_id})
            pool_ids.add(item.pool_id)
            target_pool_ids.add(item.pool_id)
    # 先取得状态共享锁，再取得对账使用的账户行锁；与停用操作保持相同顺序。
    for pool_id in sorted(target_pool_ids):
        assert_pool_usable(db, pool_id)
    if pool_ids:
        db.scalars(select(Pool.id).where(Pool.id.in_(pool_ids)).order_by(Pool.id).with_for_update(key_share=True)).all()


def _sync_transaction_pool(db: Session, order: Order, event: OrderEvent | None, flow: Cashflow, pool_id: int, actor: str) -> None:
    """单笔交易流水改账户时同步事件；已有退款的原交易不能单独迁移。"""
    if event is None or not event.is_posted or event.event_type != flow.category:
        raise Validation("交易事件与资金流水关联异常，请先核对", details={"flow_no": flow.flow_no})
    related = db.scalars(select(Cashflow.id).where(
        Cashflow.source_type == CashflowSourceType.ORDER_EVENT.value,
        Cashflow.source_id == event.event_no,
    ).limit(2)).all()
    if len(related) != 1 or related[0] != flow.id:
        raise Validation("交易关联多笔流水，请先核对资金账户", details={"flow_no": flow.flow_no})
    if event.pool_id != flow.pool_id and pool_id != event.pool_id:
        raise Validation("交易事件与资金流水账户不一致，请先核对", details={"flow_no": flow.flow_no})
    if event.event_type in {"BUY", "SELL"}:
        refunded = db.scalar(select(OrderEvent.id).where(
            OrderEvent.offset_event_id == event.id, OrderEvent.event_type == "CANCEL",
            OrderEvent.is_posted.is_(True), OrderEvent.amount > 0,
        ).limit(1))
        if refunded is not None:
            raise Validation("原交易已有退款，不能单独修改资金账户，请先核对", details={"flow_no": flow.flow_no})
    else:
        original = db.scalar(select(OrderEvent).where(
            OrderEvent.id == event.offset_event_id, OrderEvent.order_id == order.id, OrderEvent.is_posted.is_(True),
        ).with_for_update().execution_options(populate_existing=True))
        if original is None or original.event_type not in {"BUY", "SELL"} or original.pool_id != pool_id:
            raise Validation("退款资金账户必须与原交易一致", details={"flow_no": flow.flow_no})
        assert_original_funding_consistent(db, original)
    if event.pool_id != pool_id:
        before_pool = event.pool_id
        event.pool_id = pool_id
        event.updated_by = actor
        record_audit(db, action="ORDER_UPDATE", entity_type="inventory_event_edit", entity_id=event.id,
                     actor=actor, before={"pool_id": before_pool}, after={"pool_id": pool_id})


def _check_cashflow_edit(
    db: Session, target_order: Order, account_id: int, item: ExecutionCashflowEditItem,
    *, user: CurrentUser, checked_flows: set[str], shifted_days: int,
    originals: dict[str, Decimal], payment_fields: dict[str, set[str]],
    previous_amounts: dict[int, Decimal],
) -> tuple[Cashflow, OrderEvent | None, Decimal]:
    """载入流水并校验编辑规则，返回流水、关联事件与库存成本增量。"""
    cost_delta = Decimal("0")
    linked_event = None
    if item.pool_id is not None:
        linked_event = db.scalar(select(OrderEvent).join(Cashflow, and_(
            Cashflow.source_type == CashflowSourceType.ORDER_EVENT.value,
            Cashflow.source_id == OrderEvent.event_no,
        )).where(Cashflow.flow_no == item.flow_no, Cashflow.order_id == target_order.id,
                 OrderEvent.order_id == target_order.id, OrderEvent.event_type.in_(("BUY", "SELL", "CANCEL")))
          .with_for_update(of=OrderEvent).execution_options(populate_existing=True))
    flow = db.scalar(select(Cashflow).where(Cashflow.flow_no == item.flow_no, Cashflow.order_id == target_order.id)
                     .with_for_update().execution_options(populate_existing=True))
    if flow is None or not user.can_see_pool(flow.pool_id):
        raise NotFound("资金明细不存在")
    # 编排入口已锁定目标订单与账号，复用该事务中的订单，不逐条重新查询。
    if target_order.account_id != account_id:
        raise NotFound("资金明细不存在")
    if flow.category == "REBATE" and flow.source_type == CashflowSourceType.ORDER_EVENT.value:
        linked = db.scalar(select(OrderEvent.id).join(RebateRecord, and_(
            OrderEvent.source_type == CashflowSourceType.REBATE.value,
            OrderEvent.source_id == RebateRecord.rebate_no,
            OrderEvent.order_id == RebateRecord.source_order_id,
        )).where(OrderEvent.event_no == flow.source_id, OrderEvent.order_id == target_order.id,
                 OrderEvent.event_type == "REBATE"))
        if linked is None:
            raise Validation("返点关联异常，请先在返点记录中核对并修复", details={"flow_no": flow.flow_no})
    if item.flow_no not in checked_flows:
        _check_cashflow_snapshot(item, flow, shifted_days)
    amount_changed = item.amount is not None and item.amount != flow.amount
    pool_changed = item.pool_id is not None and item.pool_id != flow.pool_id
    date_changed = item.occurred_at is not None and item.occurred_at.date() != flow.occurred_on
    payment = flow.source_type == "INSTALLMENT" and flow.category == "INSTALLMENT_PAYMENT"
    fields = item.model_fields_set & {"occurred_at", "operator_user_ids"}
    refund = flow.source_type == "ORDER_EVENT" and flow.category == "CANCEL"
    if flow.source_type in {"INSTALLMENT", "ORDER_EVENT"} and not user.can_change_action(flow.category, source=flow.source_type):
        raise PermissionDenied("无权更正售出或退款记录")
    if not can_correct_linked_amount(flow, user) and not user.has(PERM_ORDER_EVENT_POST):
        raise PermissionDenied("无权修改资金流水")
    if flow.source_type == "MANUAL" and not user.has(PERM_FINANCE_READ):
        raise PermissionDenied("无权修改手工资金流水")
    if payment and "operator_user_ids" in fields and not item.operator_user_ids:
        raise Validation("分期收款至少保留一名操作人", details={"field": "operator_user_ids"})
    if amount_changed and item.amount <= 0:
        raise Validation("资金流水金额必须大于零")
    if flow.source_type in {"DEPOSIT", "INSTALLMENT"} and not payment:
        if not can_correct_linked_amount(flow, user) or item.model_fields_set - {"flow_no", "expected", "amount"}:
            raise Validation("关联收支只允许更正金额")
    if flow.deleted_at or flow.source_type == "REVERSAL":
        raise Validation("已删除或冲销的资金流水不可编辑")
    if amount_changed or pool_changed or date_changed or fields or "note" in item.model_fields_set:
        if flow.source_type == CashflowSourceType.REVERSAL.value or db.scalar(select(Cashflow.id).where(
            Cashflow.source_type == CashflowSourceType.REVERSAL.value,
            Cashflow.source_id == flow.flow_no,
        )) is not None:
            raise Validation("已冲销或冲销流水不能直接修改", details={"flow_no": flow.flow_no})
        if is_initial_order_cost(target_order, flow):
            if amount_changed:
                cost_delta += item.amount - flow.amount
        elif refund and (amount_changed or fields):
            if not can_correct_linked_amount(flow, user) or pool_changed:
                raise Validation("请核对退款权限及原交易账户")
            originals[flow.flow_no] = flow.amount
            payment_fields[flow.flow_no] = fields
        elif flow.accounting_attribute == "DG_REVENUE" and flow.source_type == "ORDER_EVENT" and flow.category == "SELL":
            sale = db.scalar(select(OrderEvent).where(OrderEvent.order_id == target_order.id,
                OrderEvent.event_no == flow.source_id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True)))
            if (target_order.order_type != "DG" or sale is None or flow.direction != "IN"
                    or (amount_changed and sale.pool_id != flow.pool_id)):
                raise Validation("代挂收入与售出记录不一致")
            if amount_changed:
                previous_amounts[sale.id] = commission_receipts(db, [sale])[sale.id]
        elif payment:
            if not can_correct_linked_amount(flow, user) or pool_changed:
                raise Validation("分期收款请核对权限、资金账户及金额")
            originals[flow.flow_no] = flow.amount
            payment_fields[flow.flow_no] = fields
        elif amount_changed and can_correct_linked_amount(flow, user):
            if item.model_fields_set - {"amount", "flow_no", "expected"} or item.amount <= 0:
                raise Validation("关联收支只允许更正为正金额")
            originals[flow.flow_no] = flow.amount
        elif (amount_changed or date_changed) and flow.source_type != CashflowSourceType.MANUAL.value:
            raise Validation("关联业务的金额或日期请通过原业务修改", details={"flow_no": flow.flow_no})
        if pool_changed and flow.source_type in {CashflowSourceType.DEPOSIT.value, CashflowSourceType.TRANSFER.value}:
            raise Validation("押金或划转资金账户请通过原业务修改", details={"flow_no": flow.flow_no})
        if (pool_changed and flow.source_type == CashflowSourceType.ORDER_EVENT.value
                and (linked_event is not None or flow.category in {"BUY", "SELL", "CANCEL"})):
            _sync_transaction_pool(db, target_order, linked_event, flow, item.pool_id, user.username)
    return flow, linked_event, cost_delta


def _apply_cashflow_fields(
    db: Session, item: ExecutionCashflowEditItem, flow: Cashflow,
    before: dict, user: CurrentUser, *, order_no: str, active_operator_ids: set[int],
) -> bool:
    """应用流水字段修改并记录审计，返回是否产生实际变更。"""
    if "pool_id" in item.model_fields_set and item.pool_id is not None:
        if not user.can_see_pool(item.pool_id):
            raise NotFound("资金账户不存在", details={"pool_id": item.pool_id})
        flow.pool_id = assert_pool_usable(db, item.pool_id).id
    if "amount" in item.model_fields_set and item.amount is not None:
        flow.amount = item.amount
    if "note" in item.model_fields_set:
        flow.note = item.note
    if "operator_user_ids" in item.model_fields_set:
        ids = item.operator_user_ids or []
        if len(set(ids)) != len(ids):
            raise Validation("操作人不能重复选择", details={"field": "operator_user_ids"})
        if not set(ids).issubset(active_operator_ids):
            raise Validation("所选操作人不存在或已停用", details={"field": "operator_user_ids"})
        flow.operator_user_ids = ids
    if item.occurred_at is not None:
        occurred_at = item.occurred_at.replace(tzinfo=None)
        flow.occurred_on = occurred_at.date()
        flow.created_at = occurred_at
    if (before["pool_id"] == flow.pool_id and Decimal(before["amount"]) == flow.amount
            and before["note"] == flow.note and before["operator_user_ids"] == flow.operator_user_ids
            and before["occurred_at"] == (flow.created_at.isoformat() if flow.created_at else None)):
        return False  # 同笔交易已由事件写入并记录审计。
    flow.updated_by = user.username
    link = {"flow_no": flow.flow_no, "order_no": order_no, "source_id": flow.source_id,
            "direction": flow.direction, "entry_source": "ORDER_DETAIL"}
    record_audit(
        db,
        action="CASHFLOW_UPDATE",
        entity_type="cashflow",
        entity_id=flow.flow_no,
        actor=user.username,
        before={**before, **link},
        after={
            **link,
            "pool_id": flow.pool_id,
            "amount": str(flow.amount),
            "note": flow.note,
            "occurred_at": flow.created_at.isoformat() if flow.created_at else None,
            "operator": flow.created_by,
            "operator_user_ids": flow.operator_user_ids,
        },
    )
    return True


def apply_cashflow_edits(db: Session, account_id: int, target_order: Order, items: list[ExecutionCashflowEditItem], user: CurrentUser, shifted_days: int = 0, *, checked_flows: set[str], previous_amounts: dict[int, Decimal]) -> Decimal:
    cost_delta = Decimal("0")
    originals: dict[str, Decimal] = {}
    payment_fields: dict[str, set[str]] = {}
    requested_operator_ids = {
        operator_id
        for item in items
        for operator_id in (item.operator_user_ids or [])
        if item.operator_user_ids is not None
    }
    active_operator_ids = set(db.scalars(
        select(User.id).where(User.id.in_(requested_operator_ids), User.is_active.is_(True))
    ).all()) if requested_operator_ids else set()
    for item in items:
        flow, _linked_event, delta = _check_cashflow_edit(
            db, target_order, account_id, item, user=user, checked_flows=checked_flows,
            shifted_days=shifted_days, originals=originals, payment_fields=payment_fields,
            previous_amounts=previous_amounts,
        )
        cost_delta += delta
        before = {
            "pool_id": flow.pool_id,
            "amount": str(flow.amount),
            "note": flow.note,
            "occurred_at": flow.created_at.isoformat() if flow.created_at else None,
            "operator": flow.created_by,
            "operator_user_ids": flow.operator_user_ids,
        }
        if not _apply_cashflow_fields(db, item, flow, before, user, order_no=target_order.order_no, active_operator_ids=active_operator_ids):
            continue
    if originals or previous_amounts:
        db.flush()
        cost_delta += sync_linked_amounts(db, target_order, originals, user, payment_fields, previous_amounts)
    return cost_delta
