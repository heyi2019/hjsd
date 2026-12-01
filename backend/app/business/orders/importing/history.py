"""订单导入批次审计记录与查询。"""
from __future__ import annotations
from app.shared.user_identity import actor_display_names

from pathlib import Path
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.shared.audit import record_audit
from .history_snapshot import SNAPSHOT_TABLES, snapshot_digest, snapshot_orders

_ENTITY = "order_import_batch"
_CREATE = AuditAction.ORDER_IMPORT.value
_REVERT = AuditAction.ORDER_IMPORT_REVERT.value


def record_import(session: Session, *, before: dict, result: dict, file_name: str, user: CurrentUser) -> int:
    numbers = [row["order_no"] for row in result["rows"] if row["action"] in {"create", "update", "inventory"}]
    session.flush()
    after = snapshot_orders(session, numbers)
    created: dict[str, list[int]] = {name: [] for name in SNAPSHOT_TABLES}
    changed: dict[str, dict[str, dict]] = {name: {} for name in SNAPSHOT_TABLES}
    reversible = True
    reason = None
    for number in numbers:
        old, new = before.get(number, {}), after.get(number, {})
        for name in SNAPSHOT_TABLES:
            old_rows, new_rows = old.get(name, {}), new.get(name, {})
            if old_rows.keys() - new_rows.keys():
                reversible, reason = False, "本次导入包含无法自动恢复的历史记录"
            created[name].extend(int(key) for key in new_rows.keys() - old_rows.keys())
            for key in new_rows.keys() & old_rows.keys():
                previous = {column: value for column, value in old_rows[key].items()
                            if value != new_rows[key].get(column)}
                if previous:
                    if "updated_at" in old_rows[key]:
                        previous["updated_at"] = old_rows[key]["updated_at"]
                    changed[name][key] = previous
    if created["rebate_records"] or changed["rebate_records"]:
        reversible, reason = False, "返点登记不能删除或撤回，请按资金规则处理"
    if not any(created.values()) and not any(changed.values()):
        reversible, reason = False, "本次导入没有产生可撤回的数据"
    metadata = {
        "file_name": Path(file_name).name,
        "created": result["created"], "updated": result["updated"], "skipped": result["skipped"],
        "inventories_created": result["inventories_created"],
        "numbers": numbers, "hashes": {number: snapshot_digest(after[number]) for number in numbers},
        "created_rows": created, "changed_rows": changed, "reversible": reversible, "reason": reason,
    }
    entry = record_audit(session, action=_CREATE, entity_type=_ENTITY, actor=user.username, after=metadata)
    return entry.id


def _view(entry: AuditLog, reverted: bool) -> dict:
    value = entry.after_json or {}
    return {
        "id": entry.id, "file_name": value.get("file_name", ""), "actor": entry.actor,
        "imported_at": entry.occurred_at, "created": value.get("created", 0),
        "updated": value.get("updated", 0), "skipped": value.get("skipped", 0),
        "inventories_created": value.get("inventories_created", 0),
        "status": "reverted" if reverted else "imported",
        "reversible": bool(value.get("reversible")) and not reverted,
        "reason": value.get("reason"),
    }


def list_imports(session: Session, user: CurrentUser) -> list[dict]:
    stmt = select(AuditLog).where(AuditLog.entity_type == _ENTITY, AuditLog.action == _CREATE)
    if not user.is_admin:
        stmt = stmt.where(AuditLog.actor == user.username)
    entries = session.scalars(stmt.order_by(AuditLog.id.desc())).all()
    reverted = set(session.scalars(select(AuditLog.entity_id).where(
        AuditLog.entity_type == _ENTITY, AuditLog.action == _REVERT,
        AuditLog.entity_id.in_([str(entry.id) for entry in entries]),
    )).all()) if entries else set()
    names = actor_display_names(session, [entry.actor for entry in entries if entry.actor])
    return [{**_view(entry, str(entry.id) in reverted), "actor_display_name": names.get(entry.actor, entry.actor)} for entry in entries]
