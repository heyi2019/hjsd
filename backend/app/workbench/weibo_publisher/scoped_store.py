"""按工作室和业务键读取微博工作台记录。"""
from sqlalchemy import select

from app.shared.team_scope import current_team


def get_scoped(db, model, *, lock=False, refresh=False, **keys):
    team_id = current_team(db)
    stmt = select(model).where(model.team_id.is_(None) if team_id is None else model.team_id == team_id)
    for name, value in keys.items():
        stmt = stmt.where(getattr(model, name) == value)
    if lock:
        stmt = stmt.with_for_update(**lock if isinstance(lock, dict) else {})
    if refresh:
        stmt = stmt.execution_options(populate_existing=True)
    return db.scalar(stmt)
