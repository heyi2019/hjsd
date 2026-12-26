"""分期列表逐笔动作。资金字段读取有效流水，非资金动作按审计编号还原。"""
from collections import defaultdict
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.shared.order_detail.timestamps import business_timestamp
from app.business.shared.installment_payments import reversed_cashflow_condition
from app.business.shared.installment_reopen import is_settlement_reopen
from app.business.installments.output_schema import InstallmentOut, OperationOperatorOut
from app.core.security import CurrentUser
from app.domain.foundation import AuditLog, Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent
from app.shared.user_identity import actor_display_names
from .operation_access import filter_settlement_access, without_mirrored_fields

_AUDIT_ONLY = {
    "INSTALLMENT_RESELL": "RESELL",
    "INSTALLMENT_OVERDUE": "OVERDUE",
}

_ACTIONS = {
    **_AUDIT_ONLY,
    "INSTALLMENT_CREATE": "CREATE", "INSTALLMENT_EARLY_SETTLE": "SETTLE", "DELIVER_CREATE": "DELIVER",
    "INSTALLMENT_WAIVE": "WAIVE", "INSTALLMENT_EXTEND": "EXTEND",
    "INSTALLMENT_RECOVER": "RECOVER", "INSTALLMENT_DEFAULT": "DEFAULT",
    "INSTALLMENT_CANCEL": "CANCEL",
}


def _restore_audited_actions(item: InstallmentOut, audits: list[AuditLog]) -> None:
    by_key = {op.operation_key: op for op in item.operation_operators}
    for op in item.operation_operators:
        if ":history:" in op.operation_key:
            op.historical_action = True
    # 旧版同一期只有一份操作人，属于最后一次操作。更早的动作不借用该操作人。
    historical = []
    current_resale = next((row for row in item.dispositions if row.action == "RESELL"), None)
    for log in reversed(audits):
        if log.action == "INSTALLMENT_PAYMENT":
            continue  # 收款本身由流水还原，审计只用于识别本次结清包含的流水。
        if log.action == "ORDER_UPDATE":
            if is_settlement_reopen(log):
                for key in ("SETTLE", "CONFIRM_RECOVERY"):
                    if key in by_key:
                        by_key[key].historical_action = True
            continue
        action = _ACTIONS[log.action]
        after, before = log.after_json or {}, log.before_json or {}
        if after.get("action") == "CONFIRM_RECOVERY":
            action = "CONFIRM_RECOVERY"
        if log.action in _AUDIT_ONLY:
            if after.get("action") == "RESALE_RETURN":
                action = "RESALE_RETURN"
            if action == "RESELL" and action in by_key:
                continue
            op = OperationOperatorOut(operation_key=f"{action}:history:{log.id}", historical_action=True,
                                      operator_user_ids=[], occurred_at=log.occurred_at, note=log.reason, audit_actor=log.actor)
            if action == "RESELL" and after.get("occurred_on"):
                op.occurred_at = business_timestamp(date.fromisoformat(after["occurred_on"]), log.occurred_at)
            if action == "RESELL" and current_resale:
                op.occurred_at = business_timestamp(current_resale.occurred_on, op.occurred_at)
                current_resale = None
            if action == "OVERDUE":
                op.note = f"本次新增逾期 {after.get('overdue_periods', 0)} 期"
            historical.append(op)
            continue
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
            if action == "WAIVE" and after.get("waived_on"):
                op.occurred_at = business_timestamp(date.fromisoformat(after["waived_on"]), log.occurred_at)
            if action == "WAIVE" and "waived_amount" in after and "waived_amount" in before:
                op.amount = Decimal(str(after["waived_amount"])) - Decimal(str(before["waived_amount"]))
            if action == "EXTEND":
                if before.get("due_on"):
                    op.old_due_on = date.fromisoformat(before["due_on"])
                if after.get("due_on"):
                    op.new_due_on = date.fromisoformat(after["due_on"])
        elif action in {"SETTLE", "CONFIRM_RECOVERY"}:
            # 结清后更正收款会重开合约。旧动作按原审计编号匹配，不借用新结清的操作人或日期。
            key = f"{action}:history:{log.id}"
            op = by_key.pop(key, None) or by_key.pop(action, None)
            if op is None:
                stamp = log.occurred_at
                if after.get("paid_on"):
                    stamp = business_timestamp(date.fromisoformat(after["paid_on"]), stamp)
                op = OperationOperatorOut(operation_key=key, historical_action=True,
                                          operator_user_ids=[], occurred_at=stamp, audit_actor=log.actor)
                historical.append(op)
        else:
            op = by_key.pop(action, None)
            if op is None:
                op = OperationOperatorOut(operation_key=action, historical_action=True,
                                          operator_user_ids=[], occurred_at=log.occurred_at)
                historical.append(op)
            if action == "RECOVER" and after.get("recovery_cost") is not None:
                op.amount = Decimal(str(after["recovery_cost"]))
            if action == "CANCEL" and after.get("refund_amount") is not None and Decimal(str(after["refund_amount"])) == 0:
                op.amount = Decimal("0.00")
        op.note = log.reason or after.get("note")
        op.form_extra = after.get("form_extra")
        if action == "CANCEL" and after.get("form_extra_scope") == "INVCANCEL":
            op.form_extra_scope = "INVCANCEL"
    item.operation_operators = sorted([*reversed(historical), *item.operation_operators], key=lambda op: op.occurred_at)


def populate_operation_details(db: Session, items: list[InstallmentOut], user: CurrentUser) -> None:
    if not items:
        return
    numbers = [item.inst_no for item in items]
    audits = defaultdict(list)
    actions = [*_ACTIONS, "ORDER_UPDATE"]
    if not user.is_admin:
        actions.append("INSTALLMENT_PAYMENT")
    logs = db.scalars(select(AuditLog).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id.in_(numbers),
        AuditLog.action.in_(actions),
    ).order_by(AuditLog.id)).all()
    for log in logs:
        audits[log.entity_id].append(log)
    names = actor_display_names(db, [log.actor for logs in audits.values() for log in logs
                                    if log.action in _AUDIT_ONLY or log.action == "INSTALLMENT_EARLY_SETTLE"])
    flows = defaultdict(list)
    receipt_pools = defaultdict(dict)
    receipts = defaultdict(list)
    contracts = {(item.inst_no, item.order_id): item for item in items}
    latest_payment: dict[tuple[str, int], Cashflow] = {}
    for flow, pool_name, reversed_flow in db.execute(select(
        Cashflow, Pool.name, reversed_cashflow_condition(),
    ).join(Pool, Pool.id == Cashflow.pool_id).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id.in_(numbers), Cashflow.deleted_at.is_(None),
        Cashflow.category.in_(("INSTALLMENT_PAYMENT", "REFUND")),
    )):
        key = flow.flow_no if flow.category == "INSTALLMENT_PAYMENT" else "CANCEL"
        if key != "CANCEL":
            identity = (flow.source_id, flow.order_id)
            receipt_pools[identity][flow.flow_no] = flow.pool_id
            # 在按权限过滤之前取登记顺序最新的有效收入，不能回退到更早的可见账户。
            previous = latest_payment.get(identity)
            if flow.direction == "IN" and not reversed_flow and (previous is None or flow.id > previous.id):
                latest_payment[identity] = flow
        flows[flow.source_id, flow.order_id, key].append((flow, pool_name, reversed_flow))
        if not user.can_see_pool(flow.pool_id):
            contract = contracts.get((flow.source_id, flow.order_id))
            if contract and flow.form_extra:
                contract.form_extra = without_mirrored_fields(contract.form_extra, flow.form_extra)
        elif key != "CANCEL":
            receipts[flow.source_id, flow.order_id].append(flow)
    deliveries = defaultdict(list)
    delivered = [item.order_id for item in items if item.delivered_on]
    if delivered:
        for order_id, day, note in db.execute(select(OrderEvent.order_id, OrderEvent.occurred_on, OrderEvent.note).where(
            OrderEvent.order_id.in_(delivered), OrderEvent.event_type == "DELIVER", OrderEvent.is_posted.is_(True),
        )):
            deliveries[order_id, day].append(note)
    for item in items:
        latest = latest_payment.get((item.inst_no, item.order_id))
        if latest is not None and user.can_see_pool(latest.pool_id):
            item.last_payment_pool_id = latest.pool_id
        # 老数据可能只有期次汇总。逐笔展示可见流水，不猜期次、不沿用汇总操作人。
        recorded = {op.flow_no for op in item.operation_operators}
        for flow in receipts[item.inst_no, item.order_id]:
            if flow.flow_no not in recorded:
                item.operation_operators.append(OperationOperatorOut(
                    operation_key=f"PAY:history:{flow.flow_no}", flow_no=flow.flow_no,
                    historical_action=True, operator_user_ids=flow.operator_user_ids or [],
                    occurred_at=business_timestamp(flow.occurred_on, flow.created_at),
                ))
        logs = audits[item.inst_no]
        _restore_audited_actions(item, logs)
        filter_settlement_access(item, logs, user, receipt_pools[item.inst_no, item.order_id])
        hidden = set()
        for op in item.operation_operators:
            if op.audit_actor:
                op.audit_actor = names.get(op.audit_actor, op.audit_actor)
            if op.operation_key == "CREATE":
                op.note = item.note
            if op.operation_key == "DELIVER":
                if item.delivered_on:
                    op.occurred_at = business_timestamp(item.delivered_on, op.occurred_at)
                notes = deliveries[item.order_id, item.delivered_on]
                if len(notes) == 1:
                    op.note = notes[0]
            if op.operation_key == "RECOVER":
                recoveries = [row for row in item.dispositions if row.action == "RECOVER"]
                if len(recoveries) == 1:
                    op.occurred_at = business_timestamp(recoveries[0].occurred_on, op.occurred_at)
            if not op.flow_no and op.operation_key != "CANCEL":
                continue
            matches = flows[item.inst_no, item.order_id, op.flow_no or "CANCEL"]
            if matches and any(not user.can_see_pool(flow.pool_id) for flow, _, _ in matches):
                # 终止表单由动作审计保存，退款流水本身可能没有扩展字段。
                item.form_extra = without_mirrored_fields(item.form_extra, op.form_extra)
                hidden.add(op.operation_key)
                continue
            if len(matches) != 1:
                if op.flow_no or matches:
                    hidden.add(op.operation_key)
                continue
            flow, name, op.is_reversed = matches[0]
            if flow.form_extra:
                op.form_extra = flow.form_extra
            op.flow_no, op.pool_name = flow.flow_no, name
            op.amount, op.direction = flow.amount, flow.direction
            op.occurred_at = business_timestamp(flow.occurred_on, flow.created_at)
            op.note = op.note or flow.note
        if hidden:
            item.operation_operators = [op for op in item.operation_operators if op.operation_key not in hidden]
        item.operation_operators.sort(key=lambda op: op.occurred_at)
