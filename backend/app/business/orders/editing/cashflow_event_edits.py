"""将关联流水的修改合并为订单事件编辑。"""
from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent

from app.business.shared.order_detail.timestamps import business_timestamp
from .schemas import ExecutionCashflowEditItem, ExecutionEditItem, ExecutionEditRequest


def prepare_cashflow_event_edits(db: Session, order_id: int, payload: ExecutionEditRequest, user: CurrentUser) -> ExecutionEditRequest:
    """关联事件的金额和日期统一走事件编辑，保留库存与资金的勾稽。"""
    candidates = [item for item in payload.cashflows if item.amount is not None or item.occurred_at is not None
                  or "note" in item.model_fields_set or "operator_user_ids" in item.model_fields_set]
    if not candidates:
        return payload
    rows = db.execute(select(Cashflow, OrderEvent).join(
        OrderEvent, and_(Cashflow.source_type == CashflowSourceType.ORDER_EVENT.value,
                         Cashflow.source_id == OrderEvent.event_no),
    ).where(Cashflow.flow_no.in_([item.flow_no for item in candidates]), OrderEvent.order_id == order_id)).all()
    by_flow = {flow.flow_no: (flow, event) for flow, event in rows}
    events = list(payload.events)
    by_event = {item.id: item for item in events}
    cleaned: dict[str, ExecutionCashflowEditItem] = {}
    for item in candidates:
        pair = by_flow.get(item.flow_no)
        if pair is None:
            continue
        flow, event = pair
        if not user.can_see_pool(flow.pool_id):
            raise NotFound("资金明细不存在")
        amount_changed = item.amount is not None and item.amount != flow.amount
        time_changed = item.occurred_at is not None and item.occurred_at.replace(tzinfo=None) != business_timestamp(flow.occurred_on, flow.created_at)
        rebate_note = event.event_type == "REBATE" and "note" in item.model_fields_set and item.note != flow.note
        rebate_operators = (event.event_type == "REBATE" and "operator_user_ids" in item.model_fields_set
                            and item.operator_user_ids != flow.operator_user_ids)
        if event.event_type == "REBATE":
            normalized = item.model_copy()
            if not rebate_note:
                normalized.model_fields_set.discard("note")
            if not rebate_operators:
                normalized.model_fields_set.discard("operator_user_ids")
            if not amount_changed:
                normalized.amount = None
            if not time_changed:
                normalized.occurred_at = None
            cleaned[item.flow_no] = normalized
        if not amount_changed and not time_changed and not rebate_note and not rebate_operators:
            continue
        if event.event_type == "SELL" and flow.accounting_attribute == "DG_REVENUE":
            # 代挂成交额和实际到账分别更正，时间仍与售出事件同步。
            amount_changed = False
        if event.event_type == "CANCEL":
            continue  # 多笔退款按原交易合并校验，统一更新库存状态。
        if amount_changed and event.event_type not in {"BUY", "SELL", "REBATE"}:
            raise Validation("关联业务的金额请通过原业务修改", details={"flow_no": flow.flow_no})
        if amount_changed and flow.amount != event.amount:
            raise Validation("执行记录与关联流水金额不一致，请先核对")
        if time_changed and event.event_type not in {"BUY", "SELL", "REBATE"}:
            raise Validation("关联业务的日期请通过原业务修改", details={"flow_no": flow.flow_no})
        edit = by_event.get(event.id)
        if edit is None:
            edit = ExecutionEditItem(id=event.id, expected_amount=event.amount, amount=event.amount)
            events.append(edit)
            by_event[event.id] = edit
        changes = {}
        if amount_changed:
            if edit.amount != edit.expected_amount and edit.amount != item.amount:
                raise Validation("执行记录与资金明细的修改金额不一致")
            changes["amount"] = item.amount
        if time_changed:
            if edit.occurred_at is not None and edit.occurred_at != item.occurred_at:
                raise Validation("执行记录与资金明细的修改时间不一致")
            changes["occurred_at"] = item.occurred_at
        if rebate_note:
            if "note" in edit.model_fields_set and edit.note != event.note and edit.note != item.note:
                raise Validation("返点事件与资金流水的备注不一致")
            changes["note"] = item.note
        if rebate_operators:
            if ("operator_user_ids" in edit.model_fields_set and edit.operator_user_ids != event.operator_user_ids
                    and edit.operator_user_ids != item.operator_user_ids):
                raise Validation("返点事件与资金流水的操作人不一致")
            changes["operator_user_ids"] = item.operator_user_ids
        if changes:
            updated = edit.model_copy(update=changes)
            events[events.index(edit)] = updated
            by_event[event.id] = updated
    return payload.model_copy(update={"events": events, "cashflows": [cleaned.get(item.flow_no, item) for item in payload.cashflows]})
