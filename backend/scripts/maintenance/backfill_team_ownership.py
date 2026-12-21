"""单团队历史归属补录。仅适用已核对并备份的本地开发库，默认只预览。"""
import argparse
from importlib import import_module

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.database import get_engine
from app.domain.base import Base
from app.domain.enums import AuditAction
from app.domain.users import Team, User
from app.settings.users.users import update_user
from app.shared.audit import record_audit
from app.shared.team_scope import bind_team, reset_scope


def _snapshot(db: Session, table: str) -> tuple:
    # 只比较业务内容，不读取到客户端。保持所有时间戳、编号和关联不变。
    return tuple(db.execute(text(
        f"SELECT count(*), sum(hashtextextended((to_jsonb(r) - 'team_id')::text, 0)::numeric) "
        f"FROM {table} r"
    )).one())


def assign_history(db: Session, *, apply: bool) -> tuple[int, dict[str, int]]:
    # 注册完整模型，清单与实际安装的归属列必须完全相符。
    for module in ("attachments", "foundation", "lists", "notifications", "parties", "trade_models", "wechat", "wechat_ai"):
        import_module(f"app.domain.{module}")

    tables = sorted(t.name for t in Base.metadata.tables.values() if "team_id" in t.c)
    actual = db.scalars(text("SELECT table_name FROM information_schema.columns "
                             "WHERE table_schema=current_schema() AND column_name='team_id' ORDER BY table_name")).all()
    if tables != actual or len(tables) != 72:
        raise RuntimeError("业务归属表清单不一致")
    if apply:
        db.execute(text("SET LOCAL lock_timeout='5s'"))
        db.execute(text("LOCK TABLE teams, users, " + ", ".join(tables) + " IN SHARE ROW EXCLUSIVE MODE"))
    teams = db.scalars(select(Team)).all()
    if len(teams) != 1:
        raise RuntimeError("目标团队不唯一")
    team = teams[0]
    if (team.code, team.name, team.is_active, team.enabled_modules) != ("team_01", "宜游轩", True, None):
        raise RuntimeError("目标团队不唯一或授权已改变")
    users = db.scalars(select(User).order_by(User.id)).all()
    if any(user.team_ids not in ([], [team.id]) or user.owner_scope == "TEAM" for user in users):
        raise RuntimeError("人员已有其他团队归属或团队数据权限，需重新确认")
    pending = [user for user in users if not user.team_ids]
    counts = {}
    for table in tables:
        missing, conflicts = db.execute(text(
            f"SELECT count(*) FILTER (WHERE team_id IS NULL), count(*) FILTER (WHERE team_id <> :id) FROM {table}"
        ), {"id": team.id}).one()
        if conflicts:
            raise RuntimeError(f"{table} 已有不同归属")
        if missing:
            counts[table] = missing
    if not apply or not (counts or pending):
        return len(pending), counts
    bind_team(db, team.id, organization=True)
    for user in pending:
        update_user(db, user.id, changes={"team_ids": [team.id]}, actor="team_ownership_backfill")
    for table, expected in counts.items():
        before = _snapshot(db, table)
        result = db.execute(text(f"UPDATE {table} SET team_id=:id WHERE team_id IS NULL"), {"id": team.id})
        if result.rowcount != expected or _snapshot(db, table) != before:
            raise RuntimeError(f"{table} 数据核验失败")
    record_audit(db, action=AuditAction.TEAM_UPDATE, actor="team_ownership_backfill", entity_type="team",
                 entity_id=team.id, reason="宜游轩历史归属补录", after={"users_added": len(pending), "rows": counts})
    reset_scope(db)
    return len(pending), counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    engine = get_engine()
    if engine.url.host not in ("localhost", "127.0.0.1", "::1"):
        raise RuntimeError("只允许连接本机")
    with Session(engine) as session, session.begin():
        if session.scalar(text("SELECT current_database()")) != "heijin_erp_dev":
            raise RuntimeError("只允许本地开发库")
        people, rows = assign_history(session, apply=args.apply)
        if args.apply and assign_history(session, apply=False) != (0, {}):
            raise RuntimeError("归属仍有遗漏")
    print("已归队" if args.apply else "待归队", people, "人", len(rows), "张表", sum(rows.values()), "条")
    print(rows)
