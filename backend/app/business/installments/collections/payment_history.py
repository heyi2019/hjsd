"""批量读取有效流水与减免，恢复登记顺序和期初余额。"""
from collections import defaultdict, deque
from sqlalchemy import select
from app.core.money import to_money
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.shared.orders.installment_amounts import total_receivable
from app.business.shared.installments.payments import valid_payment_condition


def payment_and_waiver_history(db, targets, today):
    """批量加载登记顺序，按合约还原首笔可追溯收款和减免前的应收额。"""
    events = db.execute(select(
        AuditLog.entity_id, AuditLog.id, AuditLog.occurred_at, AuditLog.action,
        AuditLog.after_json["flow_no"].as_string(),
        AuditLog.before_json["waived_amount"].as_string(), AuditLog.after_json["waived_amount"].as_string(),
    ).where(
        AuditLog.entity_type == "installment", AuditLog.action.in_(("INSTALLMENT_PAYMENT", "INSTALLMENT_WAIVE")),
        AuditLog.entity_id.in_(targets),
    ).order_by(AuditLog.id))
    sequence = {}
    waivers = defaultdict(deque)
    # 从账面净应收倒推各次减免时的余额。减免审计金额为单期累计值，只取当次增量。
    balances = {item.id: total_receivable(item) - to_money(item.paid_amount) for item in targets.values()}
    for number, event_id, at, action, flow_no, before, after in events:
        if action == "INSTALLMENT_PAYMENT":
            sequence[number, flow_no] = event_id
        elif after is not None:
            delta = to_money(after) - to_money(before or 0)
            item_id = targets[number].id
            waivers[item_id].append((event_id, at, delta))
            balances[item_id] += delta
    receipts = defaultdict(list)
    for flow in db.execute(select(
        Cashflow.source_id, Cashflow.order_id, Cashflow.flow_no, Cashflow.amount,
        Cashflow.occurred_on, Cashflow.created_at,
    ).where(
        valid_payment_condition(), Cashflow.source_id.in_(targets), Cashflow.occurred_on <= today,
    ).order_by(Cashflow.id)):
        contract = targets[flow.source_id]
        if flow.order_id == contract.order_id:
            balances[contract.id] += to_money(flow.amount)
            receipts[contract.id].append((sequence.get((flow.source_id, flow.flow_no)), flow))
    return receipts, waivers, balances
