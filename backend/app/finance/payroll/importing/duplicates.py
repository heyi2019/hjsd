"""整批工资查重，按行内容和次数比对，行序不影响结果。"""
from collections import Counter
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.write_revision import write_revision
from app.domain.foundation import AuditLog
from app.domain.payroll import PayrollItem, PayrollStatement
from app.shared.team_scope import current_team


SCOPE = "payroll-imports"


def _signature(entries: list[dict]) -> str:
    return write_revision(SCOPE, sorted(
        write_revision(row["month"], row["user_id"], row["project_id"], row["amount"], row["note"])
        for row in entries
    ))


def _row_counts(rows):
    # 每行保留次数，不能把同一员工的两条相同奖扣合并成一条。
    return Counter((row["month"], row["user_id"], row["project_id"], row["amount"], row["note"] or None)
                   for row in rows)


def batch_signatures(db: Session, entries: list[dict], legacy_dates: dict[int, str]) -> tuple[str, set[str], set[str]]:
    primary = _signature(entries)
    current: set[str] = set()
    legacy: set[str] = set()
    variants = [(entries, current)]
    if legacy_dates:
        dated = [{**row, "month": legacy_dates.get(row["row"], row["month"])} for row in entries]
        legacy.add(_signature(dated))
        variants.append((dated, legacy))
    blanks = sum(row["note"] is None for row in entries)
    if not blanks:
        return primary, current, legacy
    for rows, signatures in variants:
        signatures.add(_signature([{**row, "note": row["note"] or ""} for row in rows]))
    if blanks < 2:
        return primary, current, legacy

    # 旧批次可能混用空串和 NULL。按审计明细还原，避免枚举 2 的行数次方种组合。
    days = {date.fromisoformat(row["month"]) for rows, _ in variants for row in rows}
    candidates = db.execute(
        select(PayrollItem.id, PayrollItem.recognized_on, PayrollStatement.user_id,
               PayrollItem.project_id, PayrollItem.amount, PayrollItem.note)
        .join(PayrollStatement, PayrollStatement.id == PayrollItem.statement_id)
        .where(PayrollItem.recognized_on.in_(days),
               PayrollItem.project_id.in_({row["project_id"] for row in entries}),
               PayrollStatement.user_id.in_({row["user_id"] for row in entries}))
    )
    items = {item.id: dict(month=item.recognized_on.isoformat(), user_id=item.user_id,
                           project_id=item.project_id, amount=item.amount, note=item.note)
             for item in candidates}
    if not any(item["note"] == "" for item in items.values()):
        return primary, current, legacy
    version = AuditLog.after_json["signature_version"].as_integer()
    batches = db.execute(select(AuditLog.entity_id, AuditLog.after_json["item_ids"]).where(
        AuditLog.team_id == current_team(db), AuditLog.entity_type == "payroll_import",
        AuditLog.after_json["count"].as_integer() == len(entries),
        version.is_(None) | (version == 2),
    ))
    expected = [(_row_counts(rows), signatures) for rows, signatures in variants]
    for original, keys in batches:
        if not keys or len(keys) != len(entries) or not all(key in items for key in keys):
            continue
        rows = [items[key] for key in keys]
        if not any(row["note"] == "" for row in rows):
            continue
        counts = _row_counts(rows)
        for wanted, signatures in expected:
            if counts == wanted and _signature(rows) == original:
                signatures.add(original)
                break
    return primary, current, legacy
