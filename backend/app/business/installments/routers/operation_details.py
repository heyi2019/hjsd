"""分期列表逐笔动作。资金字段读取有效流水，非资金动作按审计编号还原。"""
from collections import defaultdict
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.installments.output_schema import InstallmentOut, OperationOperatorOut
from app.core.security import CurrentUser
from app.domain.foundation import AuditLog, Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent

_ACTIONS = {
    "INSTALLMENT_WAIVE": "WAIVE", "INSTALLMENT_EXTEND": "EXTEND",
    "INSTALLMENT_RECOVER": "RECOVER", "INSTALLMENT_DEFAULT": "DEFAULT",
    "INSTALLMENT_CANCEL": "CANCEL",
}


def _restore_audited_actions(item: InstallmentOut, audits: list[AuditLog]) -> None:
    by_key = {op.operation_key: op for op in item.operation_operators}
    # 旧版同一期只有一份操作人，属于最后一次操作。更早的动作不借用该操作人。
    historical = []
    for log in reversed(audits):
        action = _ACTIONS[log.action]
        after, before = log.after_json or {}, log.before_json or {}
        if action in {"WAIVE", "EXTEND"}:
            period = after.get("period_no")
            if not isinstance(period, int):
                continue
            base = f"{action}:{period}"
            op = by_key.get(f"{base}:{log.id}") or by_key.pop(base, None)
            if op is None:
                op = OperationOperatorOut(operation_key=f"{base}:history:{log.id}", historical_action=True,
                                          operator_user_ids=[], occurred_at=log.occurred_at)
                historical.append(op)
            op.period_no = period
            op.occurred_at = log.occurred_at
            if action == "WAIVE" and "waived_amount" in after and "waived_amount" in before:
                op.amount = Decimal(str(after["waived_amount"])) - Decimal(str(before["waived_amount"]))
            if action == "EXTEND":
                if before.get("due_on"):
                    op.old_due_on = date.fromisoformat(before["due_on"])
                if after.get("due_on"):
                    op.new_due_on = date.fromisoformat(after["due_on"])
        else:
            op = by_key.pop(action, None)
            if op is None:
                continue
            if action == "RECOVER" and after.get("recovery_cost") is not None:
                op.amount = Decimal(str(after["recovery_cost"]))
            if action == "CANCEL" and after.get("refund_amount") is not None and Decimal(str(after["refund_amount"])) == 0:
                op.amount = Decimal("0.00")
        op.note = log.reason
    item.operation_operators = sorted([*reversed(historical), *item.operation_operators], key=lambda op: op.occurred_at)


def populate_operation_details(db: Session, items: list[InstallmentOut], user: CurrentUser) -> None:
    if not items:
        return
    numbers = [item.inst_no for item in items]
    audits = defaultdict(list)
    for log in db.scalars(select(AuditLog).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id.in_(numbers), AuditLog.action.in_(_ACTIONS),
    ).order_by(AuditLog.id)):
        audits[log.entity_id].append(log)
    flows = defaultdict(list)
    for flow, pool_name in db.execute(select(Cashflow, Pool.name).join(Pool, Pool.id == Cashflow.pool_id).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id.in_(numbers), Cashflow.deleted_at.is_(None),
        Cashflow.category.in_(("INSTALLMENT_PAYMENT", "REFUND")),
    )):
        key = flow.flow_no if flow.category == "INSTALLMENT_PAYMENT" else "CANCEL"
        flows[flow.source_id, flow.order_id, key].append((flow, pool_name))
    deliveries = defaultdict(list)
    delivered = [item.order_id for item in items if item.delivered_on]
    if delivered:
        for order_id, day, note in db.execute(select(OrderEvent.order_id, OrderEvent.occurred_on, OrderEvent.note).where(
            OrderEvent.order_id.in_(delivered), OrderEvent.event_type == "DELIVER", OrderEvent.is_posted.is_(True),
        )):
            deliveries[order_id, day].append(note)
    for item in items:
        _restore_audited_actions(item, audits[item.inst_no])
        hidden = set()
        for op in item.operation_operators:
            if op.operation_key == "CREATE":
                op.note = item.note
            if op.operation_key == "DELIVER":
                notes = deliveries[item.order_id, item.delivered_on]
                if len(notes) == 1:
                    op.note = notes[0]
            if not op.flow_no and op.operation_key != "CANCEL":
                continue
            matches = flows[item.inst_no, item.order_id, op.flow_no or "CANCEL"]
            if matches and any(not user.can_see_pool(flow.pool_id) for flow, _ in matches):
                hidden.add(op.operation_key)
                continue
            if len(matches) != 1:
                continue
            flow, name = matches[0]
            op.flow_no, op.pool_name = flow.flow_no, name
            op.amount, op.direction = flow.amount, flow.direction
            op.note = op.note or flow.note
        if hidden:
            item.operation_operators = [op for op in item.operation_operators if op.operation_key not in hidden]
