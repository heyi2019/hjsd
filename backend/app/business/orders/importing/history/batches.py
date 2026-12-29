"""订单导入批次审计记录与查询。"""
from __future__ import annotations

from datetime import date, datetime
from pathlib import Path

from sqlalchemy import Row, String, cast, func, select
from sqlalchemy.orm import Session, aliased

from app.core.security import CurrentUser
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.users import User
from app.shared.audit import record_audit
from app.shared.user_identity import actor_display_names, actor_names, own_actor_names
from .snapshot import SNAPSHOT_TABLES, snapshot_digest, snapshot_orders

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


def _view(entry: AuditLog | Row, reverted: bool) -> dict:
    value = (entry.after_json or {}) if isinstance(entry, AuditLog) else entry._mapping
    return {
        "id": entry.id, "file_name": value.get("file_name") or "", "actor": entry.actor,
        "imported_at": entry.occurred_at, "created": value.get("created") or 0,
        "updated": value.get("updated") or 0, "skipped": value.get("skipped") or 0,
        "inventories_created": value.get("inventories_created") or 0,
        "status": "reverted" if reverted else "imported",
        "reversible": bool(value.get("reversible")) and not reverted,
        "reason": value.get("reason"),
    }


def list_imports(session: Session, user: CurrentUser, *, limit: int | None, offset: int,
                 file_name: str = "", actor: str = "", from_date: date | None = None,
                 to_date: date | None = None) -> tuple[list[dict], int]:
    filters = [AuditLog.entity_type == _ENTITY, AuditLog.action == _CREATE]
    if not user.is_admin:
        filters.append(AuditLog.actor.in_(own_actor_names(session, user)))
    if file_name:
        filters.append(AuditLog.after_json["file_name"].as_string().icontains(file_name, autoescape=True))
    if actor:
        usernames = session.scalars(select(User.username).where(User.display_name == actor)).all()
        filters.append(AuditLog.actor.in_(actor_names(session, [actor, *usernames])))
    if from_date:
        filters.append(AuditLog.occurred_at >= datetime.combine(from_date, datetime.min.time()))
    if to_date:
        filters.append(AuditLog.occurred_at <= datetime.combine(to_date, datetime.max.time()))
    # 撤回所需的订单快照、哈希和变更明细仅在实际撤回时读取。
    fields = ("file_name", "created", "updated", "skipped", "inventories_created", "reversible", "reason")
    # 直接按批次关联撤回记录，全量读取时也无需拼接所有批次编号。
    revert = aliased(AuditLog)
    reverted = select(revert.id).where(
        revert.entity_type == _ENTITY, revert.action == _REVERT,
        revert.entity_id == cast(AuditLog.id, String),
    ).exists()
    statement = select(
        AuditLog.id, AuditLog.actor, AuditLog.occurred_at, reverted.label("reverted"),
        *(AuditLog.after_json[key].label(key) for key in fields),
    ).where(*filters).order_by(AuditLog.id.desc())
    if limit is not None:
        total = session.scalar(select(func.count()).select_from(AuditLog).where(*filters)) or 0
        if offset >= total:
            return [], total
        statement = statement.limit(limit).offset(offset)
    entries = session.execute(statement).all()
    names = actor_display_names(session, [entry.actor for entry in entries if entry.actor])
    items = [{**_view(entry, entry.reverted), "actor_display_name": names.get(entry.actor, entry.actor)}
             for entry in entries]
    return items, len(items) if limit is None else total
