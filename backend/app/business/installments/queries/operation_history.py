"""以审计倒序匹配分期动作，旧记录不能借用新操作人。"""
from datetime import date
from decimal import Decimal

from app.business.installments.schemas.outputs import DispositionOut, InstallmentOut, OperationOperatorOut
from app.business.shared.installments.reopen import is_settlement_reopen
from app.business.shared.order_detail.timestamps import business_timestamp
from app.domain.foundation import AuditLog

from app.business.shared.installments.operation_keys import is_history_key

AUDIT_ONLY = {
    "INSTALLMENT_RESELL": "RESELL",
    "INSTALLMENT_OVERDUE": "OVERDUE",
}

AUDIT_ACTIONS = {
    **AUDIT_ONLY,
    "INSTALLMENT_CREATE": "CREATE", "INSTALLMENT_EARLY_SETTLE": "SETTLE", "DELIVER_CREATE": "DELIVER",
    "INSTALLMENT_WAIVE": "WAIVE", "INSTALLMENT_EXTEND": "EXTEND",
    "INSTALLMENT_RECOVER": "RECOVER", "INSTALLMENT_DEFAULT": "DEFAULT",
    "INSTALLMENT_CANCEL": "CANCEL",
}


def settlement_superseded_in_history(logs: list[AuditLog], key: str) -> bool:
    for log in reversed(logs):
        if is_settlement_reopen(log):
            return True
        if log.action == "INSTALLMENT_EARLY_SETTLE":
            recovery = (log.after_json or {}).get("action") == "CONFIRM_RECOVERY"
            if recovery == (key == "CONFIRM_RECOVERY"):
                return False
    return False


def _audit_only(log: AuditLog, action: str, by_key: dict[str, OperationOperatorOut],
                historical: list[OperationOperatorOut], current_resale: DispositionOut | None) -> DispositionOut | None:
    after = log.after_json or {}
    if after.get("action") == "RESALE_RETURN":
        action = "RESALE_RETURN"
    if action == "RESELL" and action in by_key:
        return current_resale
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
    return current_resale


def _period_action(log: AuditLog, action: str, by_key: dict[str, OperationOperatorOut],
                   historical: list[OperationOperatorOut]) -> OperationOperatorOut | None:
    after, before = log.after_json or {}, log.before_json or {}
    period = after.get("period_no")
    if not isinstance(period, int):
        return None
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
    return op


def _settlement_action(log: AuditLog, action: str, by_key: dict[str, OperationOperatorOut],
                       historical: list[OperationOperatorOut]) -> OperationOperatorOut:
    after = log.after_json or {}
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
    return op


def _contract_action(log: AuditLog, action: str, by_key: dict[str, OperationOperatorOut],
                     historical: list[OperationOperatorOut]) -> OperationOperatorOut:
    after = log.after_json or {}
    op = by_key.pop(action, None)
    if op is None:
        op = OperationOperatorOut(operation_key=action, historical_action=True,
                                  operator_user_ids=[], occurred_at=log.occurred_at)
        historical.append(op)
    if action == "RECOVER" and after.get("recovery_cost") is not None:
        op.amount = Decimal(str(after["recovery_cost"]))
    if action == "CANCEL" and after.get("refund_amount") is not None and Decimal(str(after["refund_amount"])) == 0:
        op.amount = Decimal("0.00")
    return op


def restore_audited_actions(item: InstallmentOut, audits: list[AuditLog]) -> None:
    by_key = {op.operation_key: op for op in item.operation_operators}
    for op in item.operation_operators:
        if is_history_key(op.operation_key):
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
        action = AUDIT_ACTIONS[log.action]
        after = log.after_json or {}
        if after.get("action") == "CONFIRM_RECOVERY":
            action = "CONFIRM_RECOVERY"
        if log.action in AUDIT_ONLY:
            current_resale = _audit_only(log, action, by_key, historical, current_resale)
            continue
        if action in {"WAIVE", "EXTEND"}:
            op = _period_action(log, action, by_key, historical)
            if op is None:
                continue
        elif action in {"SETTLE", "CONFIRM_RECOVERY"}:
            op = _settlement_action(log, action, by_key, historical)
        else:
            op = _contract_action(log, action, by_key, historical)
        op.note = log.reason or after.get("note")
        op.form_extra = after.get("form_extra")
        if action == "CANCEL" and after.get("form_extra_scope") == "INVCANCEL":
            op.form_extra_scope = "INVCANCEL"
    item.operation_operators = sorted([*reversed(historical), *item.operation_operators], key=lambda op: op.occurred_at)
