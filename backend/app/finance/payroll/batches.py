"""工作室工资按日期统一核算。确认只冻结分润和项目，不创建资金流水。"""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import func, select, text

from app.core.errors import Validation
from app.core.money import ZERO
from app.core.time import now_second
from app.core.write_revision import check_revision, write_revision
from app.domain.payroll import PayrollItem, PayrollStatement
from app.shared.audit import record_audit
from app.shared.business_period import PAYROLL_PERIOD_LOCK, payroll_calendar

from .order_locks import lock_orders
from .periods import CommissionPeriod, accounting_start
from .reading import _assemble_period
from .writes import _lock_month_orders


def occupied_dates(db, calendar=None):
    calendar = calendar or payroll_calendar(db)
    starts = db.scalars(select(PayrollStatement.month).where(
        PayrollStatement.locked_at.is_not(None)).distinct().order_by(PayrollStatement.month)).all()
    return [{"start": accounting_start(db, key) if i == 0 else key, "end": calendar(key)[1], "key": key}
            for i, key in enumerate(starts)]


def calculate_batch(db, start, end, *, actor=None, revision=None):
    if end < start or end >= date.today():
        raise Validation("核算日期只能选择昨天及以前，结束日期不能早于开始日期")
    if actor:
        # 项目登记与工资写入均先取同一把共享锁，独占期间重新核对覆盖范围和预览版本。
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": PAYROLL_PERIOD_LOCK})
    calendar = payroll_calendar(db)
    occupied = occupied_dates(db, calendar)
    for period in occupied:
        if period["start"] <= end and start <= period["end"]:
            raise Validation(f'{period["start"]} 至 {period["end"]} 已核算，请选择未核算日期')
    stop = end + timedelta(days=1)
    if actor:
        _lock_month_orders(db, start, stop)
    day = func.coalesce(PayrollItem.recognized_on, PayrollStatement.month)
    # 包含相邻草稿的项目，确认时按日期移动，避免锁住未选日期的奖金。
    drafts = db.scalars(select(PayrollStatement).where(
        PayrollStatement.locked_at.is_(None), PayrollStatement.month.between(calendar(start)[0], end)
    )).all()
    by_key = {(s.month, s.user_id): s for s in drafts}
    entries = defaultdict(list)
    affected = []
    if drafts:
        for item, uid, recognized in db.execute(
            select(PayrollItem, PayrollStatement.user_id, day).select_from(PayrollItem)
            .join(PayrollStatement, PayrollStatement.id == PayrollItem.statement_id)
            .where(PayrollItem.statement_id.in_([s.id for s in drafts]), PayrollItem.deleted_at.is_(None))
            .order_by(PayrollItem.id)
        ):
            if start <= recognized <= end:
                entries[uid].append(item)
            affected.append((item, uid, recognized))
    period = CommissionPeriod(start.isoformat(), start, stop, calendar)
    view = _assemble_period(db, period, {}, employee_id=None, viewer=None, selected_items=entries)
    rows = view["items"]
    if view["unidentified_pending_orders"] or any(row["pending_orders"] for row in rows):
        raise Validation("所选范围内仍有未配置或待调整的分润，请先处理")
    if not rows:
        raise Validation("所选日期没有可核算的分润或工资项目")
    negative_users = [row["user_id"] for row in rows if Decimal(row["next_carry"]) > 0]
    if negative_users and db.scalar(select(PayrollStatement.id).where(
        PayrollStatement.user_id.in_(negative_users), PayrollStatement.month > end,
        PayrollStatement.locked_at.is_not(None),
    ).limit(1)):
        raise Validation("后续工资已核算，请先核对负工资结转")
    version = write_revision(start, end, rows)
    result = {"start": start, "end": end, "revision": version, "items": rows,
              "total": str(sum((Decimal(row["payable"]) for row in rows), ZERO))}
    if not actor:
        return result
    if not revision:
        raise Validation("请先预览工资")
    check_revision(revision, version, "核算范围或工资")
    lock_orders(db, sorted({oid for row in rows for oid in row["order_ids"]}), month=start, actor=actor)

    def statement(key, uid):
        if (key, uid) not in by_key:
            record = PayrollStatement(month=key, user_id=uid, created_by=actor, updated_by=actor)
            db.add(record)
            by_key[key, uid] = record
        return by_key[key, uid]

    targets = [(item, statement(start if recognized <= end else stop, uid))
               for item, uid, recognized in affected if recognized >= start]
    for row in rows:
        record = statement(start, row["user_id"])
        record.locked_at = now_second()
        record.updated_by = actor
        record.snapshot = {**row, "batch_end": end.isoformat(), "locked_at": record.locked_at.isoformat(),
                           "deduction_income_policy": "proportional",
                           "status": "SETTLED" if Decimal(row["payable"]) == ZERO else "UNPAID"}
    db.flush()
    for item, target in targets:
        if item.statement_id != target.id:
            item.statement_id, item.updated_by = target.id, actor
    record_audit(db, action="PAYROLL_SETTLE", entity_type="payroll_statement", actor=actor,
                 entity_id=start.isoformat(), reason="工作室全员核算", after={"start": start.isoformat(), "end": end.isoformat(),
                                                    "users": [row["user_id"] for row in rows],
                                                    "total": str(result["total"]), "revision": version})
    return result
