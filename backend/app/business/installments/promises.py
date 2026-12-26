"""以合约为单位，按登记先后分配有效回款。只读计算，不生成财务记录。"""
from collections import defaultdict
from datetime import date
from decimal import Decimal

from sqlalchemy import String, cast, select

from app.core.money import to_money
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.orders.installment_amounts import remaining_receivable
from app.shared.orders.installment_overdue import COLLECTIBLE_STATUSES
from app.shared.scope import owner_scope_filter
from .followups import records


def visible_promises(db, user):
    stmt = (records().join(Installment, cast(Installment.id, String) == AuditLog.entity_id)
            .join(Order, Order.id == Installment.order_id)
            .where(AuditLog.after_json["user_id"].as_integer() == user.id,
                   AuditLog.after_json["promised_on"].as_string().is_not(None)))
    scope = owner_scope_filter(Order.owner_id, user, db)
    return stmt.where(scope) if scope is not None else stmt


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
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id.in_(targets),
        Cashflow.category == "INSTALLMENT_PAYMENT", Cashflow.direction == "IN",
        Cashflow.deleted_at.is_(None), Cashflow.occurred_on <= today,
    ).order_by(Cashflow.id)).all()
    events = db.execute(select(AuditLog.entity_id, AuditLog.after_json["flow_no"].as_string(), AuditLog.id).where(
        AuditLog.entity_type == "installment", AuditLog.action == "INSTALLMENT_PAYMENT",
        AuditLog.entity_id.in_(targets),
    ))
    sequence = {(number, flow_no): event_id for number, flow_no, event_id in events}
    # 原承诺只接收重新约期前的回款，新承诺从自己的登记顺序开始参与抵扣。
    replacements = {row.after_json["rescheduled_from"]: row for rows in promises.values() for row in rows
                    if row.after_json.get("rescheduled_from")}
    credited = defaultdict(lambda: Decimal("0.00"))
    late = set()
    for flow in receipts:
        contract = targets[flow.source_id]
        if flow.order_id != contract.order_id:
            continue
        event_id = sequence.get((contract.inst_no, flow.flow_no))
        available = to_money(flow.amount)
        for row in promises[contract.id]:
            if available <= 0 or (event_id is not None and row.id >= event_id):
                break
            if flow.occurred_on < row.occurred_at.date() or (event_id is None and flow.created_at <= row.occurred_at):
                continue
            replacement = replacements.get(row.id)
            if replacement and (event_id >= replacement.id if event_id is not None
                                else flow.created_at >= replacement.occurred_at):
                continue
            need = to_money(row.after_json["promised_amount"]) - credited[row.id]
            used = min(available, need)
            if used > 0:
                credited[row.id] += used
                available -= used
                if flow.occurred_on > date.fromisoformat(row.after_json["promised_on"]):
                    late.add(row.id)
    result = {}
    for item in targets.values():
        # 仅实收抵扣承诺。减免、取消等减少可催金额，按原先登记顺序分配剩余应收。
        collectible = remaining_receivable(item) if item.status in COLLECTIBLE_STATUSES else Decimal("0.00")
        for row in promises[item.id]:
            paid = credited[row.id]
            if row.id in replacements:
                result[row.id] = {"status": "已重新约期", "paid": paid, "remaining": Decimal("0.00"), "late": False}
                continue
            left = to_money(row.after_json["promised_amount"]) - paid
            due = date.fromisoformat(row.after_json["promised_on"])
            outstanding = min(left, collectible)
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
        Installment.status.in_(COLLECTIBLE_STATUSES),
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
