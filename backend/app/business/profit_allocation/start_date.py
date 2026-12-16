"""分润起算日期与提醒配置共存时的安全读写。"""
from __future__ import annotations

from datetime import date

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode
from app.domain.options import OptionSet
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import REMINDER_CODE


def read_start_date(db: Session) -> date | None:
    row = db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    value = next((item.get("label") for item in (row.options if row else []) if item.get("value") == "profit_start_date"), None)
    return date.fromisoformat(value) if value else None


def update_start_date(db: Session, value: date | None, expected: date | None, actor: str) -> date | None:
    db.execute(insert(OptionSet).values(code=REMINDER_CODE, label="业务提醒", group="SYSTEM", editable=True,
                                        options=[], created_by=actor, updated_by=actor).on_conflict_do_nothing(index_elements=["code"]))
    row = db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE).with_for_update().execution_options(populate_existing=True))
    assert row is not None
    before = list(row.options or [])
    current = next((item.get("label") for item in before if item.get("value") == "profit_start_date"), None)
    if (date.fromisoformat(current) if current else None) != expected:
        raise Conflict("分润起算日期已被修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    after = [item for item in before if item.get("value") != "profit_start_date"]
    if value is not None:
        after.append({"value": "profit_start_date", "label": value.isoformat()})
    row.options = after
    record_audit(db, action="POLICY_CHANGE", entity_type="profit_allocation_rule", entity_id="start_date", actor=actor,
                 before={"profit_start_date": current}, after={"profit_start_date": value.isoformat() if value else None})
    db.flush()
    return value
