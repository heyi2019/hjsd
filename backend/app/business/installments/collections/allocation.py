"""单合约承诺按登记顺序分配实收，减免仅压缩可催余额。"""
from collections import defaultdict, deque
from datetime import date
from decimal import Decimal
from app.core.money import to_money
from app.shared.orders.installment_amounts import remaining_receivable
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES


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


def _ordered_receipts(receipts):
    previous = 0
    for event_id, _ in receipts:
        if event_id is None or event_id <= previous:
            return False
        previous = event_id
    return True


def contract_fulfillment(item, promises, receipts, waivers, balance, today):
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
