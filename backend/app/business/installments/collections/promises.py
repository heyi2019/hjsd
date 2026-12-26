"""组织合约承诺，计算履约状态和当前用户的失约提醒。"""
from collections import defaultdict
from datetime import date
from sqlalchemy.orm import load_only
from app.domain.foundation import AuditLog
from app.domain.trade_models.installment import Installment
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES
from .followups import records, visible_followups
from .allocation import contract_fulfillment
from .payment_history import payment_and_waiver_history


def visible_promises(db, user):
    return visible_followups(db, user).where(AuditLog.after_json["promised_on"].as_string().is_not(None))


def fulfillment(db, contracts, history, today: date):
    """同秒操作以审计 ID 排序，补录的历史收款不能偿付后来登记的承诺。"""
    promises = defaultdict(list)
    for row in history:
        if row.after_json.get("promised_on") and row.after_json.get("promised_amount"):
            promises[int(row.entity_id)].append(row)
    targets = {item.inst_no: item for item in contracts if item.id in promises}
    if not targets:
        return {}
    receipts, waivers, balances = payment_and_waiver_history(db, targets, today)
    result = {}
    for item in targets.values():
        # 只对本合约的承诺排序，普通沟通记录不参与实收分配。
        rows = promises[item.id]
        rows.sort(key=lambda row: row.id)
        result.update(contract_fulfillment(
            item, rows, receipts[item.id], waivers[item.id], balances[item.id], today,
        ))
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
