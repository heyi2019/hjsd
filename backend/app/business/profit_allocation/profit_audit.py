"""订单利润变动审计。首次改动前取基线，外层事务提交前按订单批量核算。"""
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal
from itertools import chain

from sqlalchemy import event, inspect, select
from sqlalchemy.orm import Session

from app.domain.enums import AuditAction
from .rules.allocation_audit import share_changes
from app.domain.trade_models.cashflow import Cashflow, OrderProfitAllocation
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit
from app.shared.operator_display import employee_names_by_id
from app.shared.orders.profit_allocation import allocation_block_reasons
from app.shared.orders.order_amounts import ZERO, order_cashflow_profit_by_order
from app.shared.orders.order_filters import order_id_in
from .rules.distribution import distribution_for_rule
from .rules.matching import rules_for_orders
from .terms import AllocationCandidate, AllocationLine, company_rate_for_order

_KEY = "order_profit_audit"


def _snapshots(db, ids, *, lock=False):
    if not ids:
        return {}
    stmt = select(
        Order.id, Order.order_no, Order.order_type, Order.status, Order.profit_rule_id,
    ).where(order_id_in(Order.id, ids)).order_by(Order.id)
    orders = [AllocationCandidate(*row) for row in db.execute(stmt.with_for_update() if lock else stmt)]
    profits = order_cashflow_profit_by_order(db, order_ids=list(ids))
    lines = defaultdict(list)
    for row in db.execute(select(*AllocationLine.columns()).where(
        order_id_in(OrderProfitAllocation.order_id, ids)).order_by(OrderProfitAllocation.id)):
        lines[row.order_id].append(AllocationLine(*row))
    configured = [o for o in orders if o.id in lines]
    rules = rules_for_orders(db, configured, profits=profits)
    blocked = allocation_block_reasons(db, configured)
    result = {}
    for order in orders:
        oid = order.id
        profit = profits.get(oid, ZERO)
        data = {"order_no": order.order_no, "profit": str(profit), "allocations": []}
        result[oid] = data
        if not lines[oid]:
            continue
        rule = rules.get(oid)
        rate = company_rate_for_order(profit, rule=rule, allocations=lines[oid])
        rows, amounts, _, pending = distribution_for_rule(lines[oid], profit, rate, rule)
        if blocked[oid] and not (rule and rule.snapshot):
            data["suspended"] = True
            continue
        pending = pending or rule is None
        data.update(company_rate=str(rate) if rate is not None else None, needs_adjustment=pending,
                    locked=bool(rule and rule.snapshot), allocations=[
                        {"user_id": row.user_id, "allocation_type": row.allocation_type,
                         "resolved_amount": None if pending else str(amounts[row.id])} for row in rows
                    ])
    return result


@dataclass
class _Changes:
    before: dict = field(default_factory=dict)
    sources: dict = field(default_factory=dict)


def _created(db, obj):
    if isinstance(obj, Order):
        changes = db.info.setdefault(_KEY, _Changes())
        changes.before[obj.id] = {"order_no": obj.order_no, "profit": str(ZERO), "allocations": []}


def _collect(db, context, instances):
    sources = defaultdict(list)
    recoveries = defaultdict(list)
    new, dirty, deleted = db.new, db.dirty, db.deleted
    for row in chain(new, dirty, deleted):
        if isinstance(row, Cashflow):
            fields = ("order_id", "amount", "direction", "category", "accounting_attribute", "deleted_at")
            kind, number, oid = "流水", row.flow_no, row.order_id
        elif isinstance(row, OrderEvent) and row.source_type == "INSTALLMENT_RECOVERY":
            fields = ("amount", "is_posted", "order_id", "source_id")
            kind, number, oid = "分期回收", row.event_no, row.order_id
        elif isinstance(row, RebateRecord):
            # 返点记录先于入账流水落库，须在凭证链仍完整时取基线。
            fields = ("amount", "source_order_id")
            kind, number, oid = "返点", row.rebate_no, row.source_order_id
        else:
            continue
        attrs = inspect(row).attrs
        if row in dirty and not any(attrs[key].history.has_changes() for key in fields):
            continue
        action = "新增" if row in new else "删除" if row in deleted else "修改"
        source = (number, action + kind, row.updated_by or row.created_by or "system")
        if oid:
            sources[oid].append(source)
        if isinstance(row, OrderEvent):
            recoveries[row.source_id].append(source)
        if isinstance(row, Cashflow):
            for previous in attrs.order_id.history.deleted:
                if previous:
                    sources[previous].append(source)
    if recoveries:
        for number, oid in db.execute(select(Installment.inst_no, Installment.order_id).where(
                Installment.inst_no.in_(recoveries))):
            sources[oid].extend(recoveries[number])
    if not sources:
        return
    changes = db.info.setdefault(_KEY, _Changes())
    missing = sources.keys() - changes.before.keys()
    if missing:
        # 同一订单串行取基线，避免并发登记的收入或支出混入本次变化。
        changes.before.update(_snapshots(db, missing, lock=True))
    for oid, items in sources.items():
        changes.sources[oid] = changes.sources.get(oid, ()) + tuple(items)


def _with_shares(snapshot, names):
    totals = defaultdict(lambda: ZERO)
    for row in snapshot["allocations"]:
        uid = row["user_id"]
        if row["resolved_amount"] is not None and (uid is not None or row["allocation_type"] in (None, "COMPANY")):
            totals[uid] += Decimal(row["resolved_amount"])
    return {**snapshot, "shares": [
        {"user_id": uid, "name": names.get(uid, f"员工 #{uid}") if uid is not None else "公司", "amount": str(value)}
        for uid, value in totals.items()
    ]}


def _write(db):
    if db.in_nested_transaction():
        return
    if db.new or db.dirty or db.deleted:
        db.flush()
    changes = db.info.get(_KEY)
    if not changes or not changes.sources:
        return
    after = _snapshots(db, changes.sources.keys())
    names = employee_names_by_id(db, {
        item["user_id"] for oid in after for data in (changes.before[oid], after[oid])
        for item in data["allocations"] if item["user_id"] is not None
    })
    for oid, current in after.items():
        before = changes.before[oid]
        if Decimal(before["profit"]) == Decimal(current["profit"]):
            continue
        sources = list(dict.fromkeys(changes.sources[oid]))
        current["sources"] = [{"number": number, "action": action, "actor": actor}
                              for number, action, actor in sources]
        before, current = _with_shares(before, names), _with_shares(current, names)
        current["share_changes"] = share_changes(before, current)
        record_audit(db, action=AuditAction.ORDER_PROFIT_CHANGE, entity_type="order",
                     entity_id=current["order_no"], actor=sources[-1][2],
                     before=before, after=current,
                     reason="、".join(f"{action} {number}" for number, action, _ in sources), flush=False)


def _savepoint(db, transaction):
    if transaction.nested and _KEY in db.info:
        changes = db.info[_KEY]
        db.info[transaction] = _Changes(changes.before.copy(), changes.sources.copy())


def _rollback(db):
    transaction = db.get_nested_transaction()
    if transaction is not None:
        db.info[_KEY] = db.info.pop(transaction, _Changes())


def _finish(db, transaction):
    if transaction.parent is None:
        db.info.pop(_KEY, None)
    elif transaction.nested:
        db.info.pop(transaction, None)


def register_profit_audit():
    for name, callback in (
        ("pending_to_persistent", _created), ("before_flush", _collect), ("before_commit", _write),
        ("after_transaction_create", _savepoint), ("after_rollback", _rollback),
        ("after_transaction_end", _finish),
    ):
        if not event.contains(Session, name, callback):
            event.listen(Session, name, callback)
