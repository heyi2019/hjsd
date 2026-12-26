"""以合约为单位，按登记先后分配有效回款。只读计算，不生成财务记录。"""
from collections import defaultdict, deque
from datetime import date
from decimal import Decimal

from sqlalchemy import String, cast, select

from app.core.money import to_money
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.orders.installment_amounts import remaining_receivable, total_receivable
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES
from app.shared.scope import owner_scope_filter
from .followups import records
from app.business.shared.installment_payments import valid_payment_condition


def visible_promises(db, user):
    stmt = (records().join(Installment, cast(Installment.id, String) == AuditLog.entity_id)
            .join(Order, Order.id == Installment.order_id)
            .where(AuditLog.after_json["user_id"].as_integer() == user.id,
                   AuditLog.after_json["promised_on"].as_string().is_not(None)))
    scope = owner_scope_filter(Order.owner_id, user, db)
    return stmt.where(scope) if scope is not None else stmt


def _payment_and_waiver_history(db, targets, receipts):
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
    for flow in receipts:
        contract = targets[flow.source_id]
        if flow.order_id == contract.order_id:
            balances[contract.id] += to_money(flow.amount)
    return sequence, waivers, balances


def _cap_collectible(rows, replacements, credited, limits, event_id, balance, event_time=None):
    """减免或补录历史回款后，按当时的承诺顺序限定可催余额，重新约期不重分。"""
    for row in rows:
        if event_id is not None and row.id >= event_id:
            break
        if event_id is None and row.occurred_at >= event_time:
            continue
        replacement = replacements.get(row.id)
        if replacement and (replacement.id < event_id if event_id is not None
                            else replacement.occurred_at <= event_time):
            continue
        outstanding = min(limits[row.id] - credited[row.id], max(balance, Decimal("0.00")))
        limits[row.id] = credited[row.id] + outstanding
        balance -= outstanding


def fulfillment(db, contracts, history, today: date):
    """同秒操作以审计 ID 排序，补录的历史收款不能偿付后来登记的承诺。"""
    promises = defaultdict(list)
    for row in sorted(history, key=lambda item: item.id):
        if row.after_json.get("promised_on") and row.after_json.get("promised_amount"):
            promises[int(row.entity_id)].append(row)
    targets = {item.inst_no: item for item in contracts if item.id in promises}
    if not targets:
        return {}
    receipts = db.scalars(select(Cashflow).where(
        valid_payment_condition(), Cashflow.source_id.in_(targets), Cashflow.occurred_on <= today,
    ).order_by(Cashflow.id)).all()
    sequence, waivers, balances = _payment_and_waiver_history(db, targets, receipts)
    limits = {row.id: to_money(row.after_json["promised_amount"]) for rows in promises.values() for row in rows}
    # 原承诺只接收重新约期前的回款，新承诺从自己的登记顺序开始参与抵扣。
    replacements = {row.after_json["rescheduled_from"]: row for rows in promises.values() for row in rows
                    if row.after_json.get("rescheduled_from")}
    credited = defaultdict(lambda: Decimal("0.00"))
    late = set()
    # 限额只会减少，已抵满的队首不会再参与分配。保留完整历史供最终状态展示。
    # 仅因时间或重新约期跳过的记录不能丢弃，后续可能补录更早的回款。
    pending_promises = {key: deque(rows) for key, rows in promises.items()}

    def outstanding_rows(item_id):
        rows = pending_promises[item_id]
        while rows and credited[rows[0].id] >= limits[rows[0].id]:
            rows.popleft()
        return rows

    def apply_waivers(item_id, before_event=None, before_time=None):
        pending = waivers[item_id]
        while pending:
            waiver_id, at, amount = pending[0]
            if before_event is not None and waiver_id >= before_event:
                break
            if before_event is None and before_time is not None and at >= before_time:
                break
            pending.popleft()
            balances[item_id] -= amount
            _cap_collectible(outstanding_rows(item_id), replacements, credited, limits, waiver_id, balances[item_id])

    for flow in receipts:
        contract = targets[flow.source_id]
        if flow.order_id != contract.order_id:
            continue
        event_id = sequence.get((contract.inst_no, flow.flow_no))
        apply_waivers(contract.id, event_id, flow.created_at)
        available = to_money(flow.amount)
        balances[contract.id] -= available
        for row in outstanding_rows(contract.id):
            if available <= 0 or (event_id is not None and row.id >= event_id):
                break
            if flow.occurred_on < row.occurred_at.date() or (event_id is None and flow.created_at <= row.occurred_at):
                continue
            replacement = replacements.get(row.id)
            if replacement and (event_id >= replacement.id if event_id is not None
                                else flow.created_at >= replacement.occurred_at):
                continue
            need = limits[row.id] - credited[row.id]
            used = min(available, need)
            if used > 0:
                credited[row.id] += used
                available -= used
                if flow.occurred_on > date.fromisoformat(row.after_json["promised_on"]):
                    late.add(row.id)
        # 早于承诺的收款不算履约，但会减少登记当时尚能催收的金额。
        if available > 0:
            _cap_collectible(outstanding_rows(contract.id), replacements, credited, limits,
                             event_id, balances[contract.id], flow.created_at)
    result = {}
    for item in targets.values():
        apply_waivers(item.id)
        # 仅实收抵扣承诺。减免、取消等减少可催金额，按原先登记顺序分配剩余应收。
        collectible = remaining_receivable(item) if item.status in FOLLOWUP_STATUSES else Decimal("0.00")
        for row in promises[item.id]:
            paid = credited[row.id]
            if row.id in replacements:
                result[row.id] = {"status": "已重新约期", "paid": paid, "remaining": Decimal("0.00"), "late": False}
                continue
            left = to_money(row.after_json["promised_amount"]) - paid
            due = date.fromisoformat(row.after_json["promised_on"])
            outstanding = min(limits[row.id] - paid, collectible)
            collectible -= outstanding
            if not left:
                status = "已履约"
            elif not outstanding:
                status = "无需催收"
            elif today > due:
                status = "已失约"
            else:
                status = "部分履约" if paid else "待履约"
            result[row.id] = {"status": status, "paid": paid, "remaining": outstanding,
                              "late": not left and row.id in late}
    return result


def missed_promises(db, user, today: date):
    """先限定本人的到期承诺，再加载相关合约所有人的承诺，避免跨员工重复抵扣。"""
    own = visible_promises(db, user).where(
        Installment.status.in_(FOLLOWUP_STATUSES),
        AuditLog.after_json["promised_on"].as_string() < today.isoformat(),
    )
    pairs = db.execute(own.add_columns(Installment)).all()
    contracts = {str(item.id): item for _, item in pairs}
    if not contracts:
        return []
    history = db.scalars(records().where(AuditLog.entity_id.in_(contracts),
                                         AuditLog.after_json["promised_on"].as_string().is_not(None))).all()
    states = fulfillment(db, contracts.values(), history, today)
    return [(row, item, states[row.id]) for row, item in pairs if states[row.id]["status"] == "已失约"]
