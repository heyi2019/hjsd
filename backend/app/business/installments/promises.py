"""以合约为单位，按登记先后分配有效回款。只读计算，不生成财务记录。"""
from collections import defaultdict, deque
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import load_only

from app.core.money import to_money
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.shared.orders.installment_amounts import remaining_receivable, total_receivable
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES
from .followups import records, visible_followups
from app.business.shared.installment_payments import valid_payment_condition


def visible_promises(db, user):
    return visible_followups(db, user).where(AuditLog.after_json["promised_on"].as_string().is_not(None))


def _payment_and_waiver_history(db, targets, today):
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


def _promise_active(row, replacements, event_id, event_time):
    """按审计顺序判定生效区间；缺少审计的历史流水按登记时间兜底。"""
    replacement = replacements.get(row.id)
    if event_id is not None:
        return row.id < event_id and (replacement is None or event_id < replacement.id)
    return row.occurred_at < event_time and (replacement is None or event_time < replacement.occurred_at)


def _cap_collectible(rows, replacements, credited, limits, event_id, balance, event_time=None):
    """减免或补录历史回款后，按当时的承诺顺序限定可催余额，重新约期不重分。"""
    for row in rows:
        if event_id is not None and row.id >= event_id:
            break
        if not _promise_active(row, replacements, event_id, event_time):
            continue
        outstanding = min(limits[row.id] - credited[row.id], max(balance, Decimal("0.00")))
        limits[row.id] = credited[row.id] + outstanding
        balance -= outstanding


def fulfillment(db, contracts, history, today: date):
    """同秒操作以审计 ID 排序，补录的历史收款不能偿付后来登记的承诺。"""
    promises = defaultdict(list)
    for row in history:
        if row.after_json.get("promised_on") and row.after_json.get("promised_amount"):
            promises[int(row.entity_id)].append(row)
    targets = {item.inst_no: item for item in contracts if item.id in promises}
    if not targets:
        return {}
    receipts, waivers, balances = _payment_and_waiver_history(db, targets, today)
    result = {}
    for item in targets.values():
        # 只对本合约的承诺排序，普通沟通记录不参与实收分配。
        rows = promises[item.id]
        rows.sort(key=lambda row: row.id)
        result.update(_contract_fulfillment(
            item, rows, receipts[item.id], waivers[item.id], balances[item.id], today,
        ))
    return result


def _ordered_receipts(receipts):
    previous = 0
    for event_id, _ in receipts:
        if event_id is None or event_id <= previous:
            return False
        previous = event_id
    return True


def _contract_fulfillment(item, promises, receipts, waivers, balance, today):
    """单份合约独立分配实收和减免，完整承诺历史仍用于最终状态展示。"""
    amounts = {row.id: to_money(row.after_json["promised_amount"]) for row in promises}
    limits = amounts.copy()
    replacements = {row.after_json["rescheduled_from"]: row for row in promises
                    if row.after_json.get("rescheduled_from")}
    credited = defaultdict(lambda: Decimal("0.00"))
    late = set()
    ordered = _ordered_receipts(receipts)
    pending = deque(promises)

    def outstanding_rows(event_id):
        # 缺审计或乱序时，后续流水仍可能早于重新约期，必须保留原承诺。
        while pending:
            key = pending[0].id
            replaced = ordered and key in replacements and replacements[key].id <= event_id
            if not replaced and credited[key] < limits[key]:
                break
            pending.popleft()
        return pending

    def apply_waivers(before_event=None, before_time=None):
        nonlocal balance
        while waivers:
            waiver_id, at, amount = waivers[0]
            if before_event is not None and waiver_id >= before_event:
                break
            if before_event is None and before_time is not None and at >= before_time:
                break
            waivers.popleft()
            balance -= amount
            _cap_collectible(outstanding_rows(waiver_id), replacements, credited, limits, waiver_id, balance)

    for event_id, flow in receipts:
        apply_waivers(event_id, flow.created_at)
        available = to_money(flow.amount)
        balance -= available
        for row in outstanding_rows(event_id):
            if available <= 0 or (event_id is not None and row.id >= event_id):
                break
            if flow.occurred_on < row.occurred_at.date() or not _promise_active(
                row, replacements, event_id, flow.created_at,
            ):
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
            _cap_collectible(outstanding_rows(event_id), replacements, credited, limits,
                             event_id, balance, flow.created_at)
    result = {}
    apply_waivers()
    # 仅实收抵扣承诺。减免、取消等减少可催金额，按原先登记顺序分配剩余应收。
    collectible = remaining_receivable(item) if item.status in FOLLOWUP_STATUSES else Decimal("0.00")
    for row in promises:
        paid = credited[row.id]
        if row.id in replacements:
            result[row.id] = {"status": "已重新约期", "paid": paid, "remaining": Decimal("0.00"), "late": False}
            continue
        left = amounts[row.id] - paid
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
    # 同一员工同一合约可能多次承诺。先去重合约，避免关联后重复抵扣。
    candidates = visible_promises(db, user).where(
        Installment.status.in_(FOLLOWUP_STATUSES),
        AuditLog.after_json["promised_on"].as_string() < today.isoformat(),
    ).with_only_columns(Installment.id, AuditLog.entity_id).distinct().subquery()
    history = records().join(candidates, candidates.c.entity_id == AuditLog.entity_id).join(
        Installment, Installment.id == candidates.c.id,
    ).where(AuditLog.after_json["promised_on"].as_string().is_not(None)).add_columns(
        Installment, AuditLog.after_json["user_id"].as_integer() == user.id,
    ).options(
        load_only(AuditLog.id, AuditLog.entity_id, AuditLog.occurred_at, AuditLog.after_json),
        load_only(Installment.id, Installment.inst_no, Installment.order_id, Installment.status,
                  Installment.down_payment, Installment.per_period, Installment.periods,
                  Installment.final_period_adjustment, Installment.waived_amount,
                  Installment.paid_amount, Installment.bad_debt_amount),
    )
    contracts = {}
    rows = []
    own = []
    for row, item, mine in db.execute(history):
        contracts[item.id] = item
        rows.append(row)
        if mine:
            own.append((row, item))
    states = fulfillment(db, contracts.values(), rows, today)
    return [(row, item, states[row.id]) for row, item in own if states.get(row.id, {}).get("status") == "已失约"]
