"""业务字典说明的读取、并发保护和审计。"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, Validation
from app.domain.options import OptionSet
from app.shared.audit import record_audit

BUSINESS_DICTIONARY_TEXT = "BUSINESS_DICTIONARY_TEXT"


def _content(row: OptionSet | None) -> dict:
    overrides = {item["value"]: item["label"] for item in (row.options or [])} if row else {}
    canonical = json.dumps(overrides, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return {"overrides": overrides, "revision": hashlib.sha256(canonical.encode()).hexdigest()}


def get_business_dictionary(session: Session) -> dict:
    row = session.scalar(select(OptionSet).where(OptionSet.code == BUSINESS_DICTIONARY_TEXT))
    return _content(row)


def update_business_dictionary(session: Session, *, overrides: Mapping[str, str], expected_revision: str, actor: str) -> dict:
    session.flush()
    session.execute(pg_insert(OptionSet).values(code=BUSINESS_DICTIONARY_TEXT, label="业务字典说明", group="SYSTEM",
                                              editable=False, options=[], created_by=actor, updated_by=actor)
                    .on_conflict_do_nothing(index_elements=["code"]))
    row = session.scalar(select(OptionSet).where(OptionSet.code == BUSINESS_DICTIONARY_TEXT)
                         .with_for_update().execution_options(populate_existing=True))
    if row is None:
        raise Validation("业务字典配置初始化失败")
    before = _content(row)
    if expected_revision != before["revision"]:
        raise Conflict("业务字典已被修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    row.options = [{"value": key, "label": value} for key, value in sorted(overrides.items())]
    row.updated_by = actor
    record_audit(session, action="OPTION_SET_UPDATE", entity_type="option_set", entity_id=row.code,
                 actor=actor, before={"overrides": before["overrides"]}, after={"overrides": dict(overrides)})
    session.flush()
    return _content(row)
