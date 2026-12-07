"""保存已移除字典项的历史名称，供历史单据与导出使用。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.domain.options import OptionSet

OPTION_ITEM_ARCHIVE = "OPTION_ITEM_ARCHIVE"


def lock_archive(session: Session, *, code: str, label: str, actor: str) -> OptionSet:
    session.flush()
    session.execute(insert(OptionSet).values(
        code=code, label=label, group="SYSTEM", editable=False,
        options=[], created_by=actor, updated_by=actor,
    ).on_conflict_do_nothing(index_elements=["code"]))
    return session.scalars(
        select(OptionSet).where(OptionSet.code == code).with_for_update().execution_options(populate_existing=True)
    ).one()


def archived_values_from(items: list[dict], code: str) -> list[str]:
    """从已加载的归档项中提取某字典的历史编码；不发查询，供批量初始化复用。"""
    prefix = f"{code}:"
    return [item["value"][len(prefix):] for item in items
            if isinstance(item, dict) and isinstance(item.get("value"), str) and item["value"].startswith(prefix)]


def archived_option_values(session: Session, code: str) -> list[str]:
    options = session.scalar(select(OptionSet.options).where(OptionSet.code == OPTION_ITEM_ARCHIVE)) or []
    return archived_values_from(options, code)


def archive_option_items(session: Session, code: str, items: list[dict], *, actor: str) -> None:
    if not items:
        return
    row = lock_archive(session, code=OPTION_ITEM_ARCHIVE, label="历史字典选项", actor=actor)
    entries = {item["value"]: dict(item) for item in row.options or []}
    for item in items:
        archived = {**item, "value": f"{code}:{item['value']}"}
        entries[archived["value"]] = archived
    row.options = list(entries.values())
    row.updated_by = actor
