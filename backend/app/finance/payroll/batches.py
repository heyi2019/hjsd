"""工作室工资按日期统一核算。确认只冻结分润和项目，不创建资金流水。"""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import func, select

from app.core.errors import Validation
from app.core.money import ZERO
from app.core.time import now_second
from app.core.write_revision import check_revision, write_revision
from app.domain.payroll import PayrollItem, PayrollStatement
from app.shared.audit import record_audit
from app.shared.business_period import FIRST_PAYROLL_KEY

from .calculation import PAYROLL_START_DATE
from .order_locks import lock_orders, lock_period_orders
from .periods import CommissionPeriod, batch_period
from .assembly import assemble_period


def _draft_items(db, period: CommissionPeriod):
    start, stop, calendar = period.start, period.end, period.calendar
    end = stop - timedelta(days=1)
    day = func.coalesce(PayrollItem.recognized_on, PayrollStatement.month)
    # 包含相邻草稿的项目，确认时按日期移动，避免锁住未选日期的奖金。
    # 早期项目可能挂在晚于选区的首期旧键上；拆段时保留未入选项目。
    item_start = period.item_start(db, start)
    first = date.min if item_start <= FIRST_PAYROLL_KEY else min(item_start, calendar(start)[0])
    through = max(end, FIRST_PAYROLL_KEY)
    drafts = db.scalars(select(PayrollStatement).where(
        PayrollStatement.locked_at.is_(None), PayrollStatement.month.between(first, through)
    )).all()
    by_key = {(s.month, s.user_id): s for s in drafts}
    entries = defaultdict(list)
    affected = []
    if drafts:
        for item, uid, recognized, key in db.execute(
            select(PayrollItem, PayrollStatement.user_id, day, PayrollStatement.month).select_from(PayrollItem)
            .join(PayrollStatement, PayrollStatement.id == PayrollItem.statement_id)
            .where(PayrollItem.statement_id.in_([s.id for s in drafts]), PayrollItem.deleted_at.is_(None))
            .order_by(PayrollItem.id)
        ):
            if item_start <= recognized <= end:
                entries[uid].append((item, recognized))
                affected.append((item, uid, start, recognized))
            elif recognized < start and key == FIRST_PAYROLL_KEY and start <= key <= end:
                # 只有旧键将被本批覆盖时才迁出早段项目，其他草稿保持原归属。
                affected.append((item, uid, calendar(recognized)[0], recognized))
            elif recognized >= stop and key <= end:
                affected.append((item, uid, stop, recognized))
    return by_key, entries, affected


def _validated_rows(view):
    rows = view["items"]
    if view["unidentified_pending_orders"] or any(row["pending_orders"] for row in rows):
        raise Validation("所选范围内仍有未配置或待调整的分润，请先处理")
    if not rows:
        raise Validation("所选日期没有可核算的分润或工资项目")
    return rows


def _carry_targets(db, rows, end):
    """补算欠款归入该员工最近已锁期的结转余额，不改写那一期快照。"""
    negative_users = [row["user_id"] for row in rows if Decimal(row["next_carry"]) > 0]
    if not negative_users:
        return {}
    return dict(db.execute(select(PayrollStatement.user_id, func.max(PayrollStatement.month)).where(
        PayrollStatement.user_id.in_(negative_users), PayrollStatement.month > end,
        PayrollStatement.locked_at.is_not(None),
    ).group_by(PayrollStatement.user_id)).all())


def _save_statements(db, start, end, rows, by_key, affected, actor):
    def statement(key, uid):
        if (key, uid) not in by_key:
            record = PayrollStatement(month=key, user_id=uid, created_by=actor, updated_by=actor)
            db.add(record)
            by_key[key, uid] = record
        return by_key[key, uid]

    targets = [(item, statement(key, uid), day) for item, uid, key, day in affected]
    carry_targets = _carry_targets(db, rows, end)
    for row in rows:
        record = statement(start, row["user_id"])
        record.locked_at = now_second()
        record.updated_by = actor
        record.snapshot = {**row, "batch_end": end.isoformat(), "locked_at": record.locked_at.isoformat(),
                           "deduction_income_policy": "proportional",
                           "status": "SETTLED" if Decimal(row["payable"]) == ZERO else "UNPAID"}
        if start == FIRST_PAYROLL_KEY:
            record.snapshot["batch_start"] = start.isoformat()
        if row["user_id"] in carry_targets:
            record.snapshot["carry_after"] = carry_targets[row["user_id"]].isoformat()
    db.flush()
    for item, target, day in targets:
        if item.statement_id != target.id:
            # 原日期为空时，迁移前固定损益原本使用的工资单起日。
            if item.recognized_on is None:
                item.recognized_on = day
            item.statement_id, item.updated_by = target.id, actor


def calculate_batch(db, start, end, *, actor=None, revision=None):
    period = batch_period(db, start, end, confirm=bool(actor))
    if actor:
        # 先按订单号锁住可能顺延的往期订单，再复算并校验预览版本。
        lock_period_orders(db, min(start, PAYROLL_START_DATE), period.end)
    by_key, entries, affected = _draft_items(db, period)
    view = assemble_period(db, period, {}, employee_id=None, viewer=None, selected_items=entries)
    rows = _validated_rows(view)
    version = write_revision(start, end, rows)
    result = {"start": start, "end": end, "revision": version, "items": rows,
              "total": str(sum((Decimal(row["payable"]) for row in rows), ZERO))}
    if not actor:
        return result
    if not revision:
        raise Validation("请先预览工资")
    check_revision(revision, version, "核算范围或工资")
    deferred = {item["order_id"]: item["deferred_from"] for row in rows
                for item in row["orders"] if item.get("deferred_from")}
    lock_orders(db, sorted({oid for row in rows for oid in row["order_ids"]}),
                month=start, actor=actor, deferred=deferred)

    _save_statements(db, start, end, rows, by_key, affected, actor)
    record_audit(db, action="PAYROLL_SETTLE", entity_type="payroll_statement", actor=actor,
                 entity_id=start.isoformat(), reason="工作室全员核算", after={"start": start.isoformat(), "end": end.isoformat(),
                                                    "users": [row["user_id"] for row in rows],
                                                    "total": str(result["total"]), "revision": version})
    return result
