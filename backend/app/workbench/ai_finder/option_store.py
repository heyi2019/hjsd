"""找号专用系统选项的行锁和首次初始化，事务与审计由调用方负责。"""

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.domain.options import OptionSet


def lock_existing(db: Session, code: str) -> OptionSet | None:
    return db.scalar(
        select(OptionSet).where(OptionSet.code == code)
        .with_for_update().execution_options(populate_existing=True)
    )


def ensure_locked(db: Session, code: str, label: str, actor: str, *, seed: list[dict] | None = None) -> OptionSet:
    db.execute(insert(OptionSet).values(
        code=code, label=label, group="SYSTEM", editable=False,
        options=seed if seed is not None else [], created_by=actor, updated_by=actor,
    ).on_conflict_do_nothing(index_elements=["code"]))
    row = lock_existing(db, code)
    if row is None:
        raise RuntimeError(f"找号配置初始化后未找到记录 {code}")
    return row
