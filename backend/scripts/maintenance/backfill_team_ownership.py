"""单团队历史归属补录；命令行入口仅允许已备份的本地开发库。"""
import argparse
from importlib import import_module

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.database import get_engine
from app.domain.base import Base
from app.domain.enums import AuditAction
from app.domain.users import Team, User
from app.settings.branding import BRANDING_CODE, LOGO_CODE
from app.settings.users.members.writes import update_user
from app.shared.audit import record_audit
from app.shared.team_scope import bind_team, reset_scope


def _snapshot(db: Session, table: str) -> tuple:
    # 只比较业务内容，不读取到客户端。保持所有时间戳、编号和关联不变。
    return tuple(db.execute(text(
        f"SELECT count(*), sum(hashtextextended((to_jsonb(r) - 'team_id')::text, 0)::numeric) "
        f"FROM {table} r"
    )).one())


def _unassigned(table: str) -> str:
    # 首次建立工作室时，全系统共用的登录页外观仍须保持无归属。
    if table == "option_sets":
        return """team_id IS NULL AND NOT ("group" = 'SYSTEM' AND NOT editable AND code IN (:branding, :logo))"""
    return "team_id IS NULL"


def assign_history(db: Session, *, apply: bool, approved_0020: bool = False) -> tuple[int, dict[str, int]]:
    # 注册完整模型，清单与实际安装的归属列必须完全相符。
    for module in ("attachments", "foundation", "lists", "notifications", "parties", "trade_models", "wechat", "wechat_ai"):
        import_module(f"app.domain.{module}")

    # 日额由流水变更触发器同步，不能再次直接改派。旧库尚未安装派生表。
    derived = {"account_daily_parts", "cashflow_check_days", "order_cashflow_totals", "studio_daily_totals", "order_report_dates"}
    tables = {t.name for t in Base.metadata.tables.values() if "team_id" in t.c} - derived
    actual = db.scalars(text("SELECT table_name FROM information_schema.columns "
                             "WHERE table_schema=current_schema() AND column_name='team_id' ORDER BY table_name")).all()
    # 旧库在 0024 前仍可能包含退役表，存在时同样检查归属，不能放过未知表。
    legacy = {"pending_installment_payments", "pending_installment_cancellations", "payroll_adjustments"}
    actual = [name for name in actual if name not in derived]
    if len(tables) != 69 or tables | (legacy & set(actual)) != set(actual):
        raise RuntimeError("业务归属表清单不一致")
    tables = actual
    if apply:
        db.execute(text("SET LOCAL lock_timeout='5s'"))
        db.execute(text("LOCK TABLE teams, users, " + ", ".join(tables) + " IN SHARE ROW EXCLUSIVE MODE"))
    teams = db.scalars(select(Team)).all()
    if len(teams) != 1:
        raise RuntimeError("目标团队不唯一")
    team = teams[0]
    # 仅 0020 已确认的单工作室现场保留既有人员归属，不给超级管理员补写团队。
    preserve_accounts = approved_0020 and (team.id, team.code, team.name) == (1, "team_01", "宜游轩")
    if not team.is_active or team.enabled_modules is not None:
        raise RuntimeError("唯一工作室未启用或已配置功能限制，需先人工核对历史权限")
    users = db.scalars(select(User).order_by(User.id)).all()
    if preserve_accounts:
        if any(user.team_ids != [team.id] and not (
            user.username == "admin" and user.role == "CUSTOM_SUPER_ADMIN"
            and user.owner_scope == "ALL" and user.team_ids == []
        ) for user in users):
            raise RuntimeError("人员归属与已确认的工作室不一致")
    elif any(user.team_ids not in ([], [team.id]) or user.owner_scope == "TEAM" for user in users):
        raise RuntimeError("人员已有其他团队归属或团队数据权限，需重新确认")
    pending = [] if preserve_accounts else [user for user in users if not user.team_ids]
    counts = {}
    params = {"id": team.id, "branding": BRANDING_CODE, "logo": LOGO_CODE}
    for table in tables:
        missing, conflicts = db.execute(text(
            f"SELECT count(*) FILTER (WHERE {_unassigned(table)}), count(*) FILTER (WHERE team_id <> :id) FROM {table}"
        ), params).one()
        if conflicts:
            raise RuntimeError(f"{table} 已有不同归属")
        if missing:
            counts[table] = missing
    if not apply or not (counts or pending):
        return len(pending), counts
    bind_team(db, team.id, organization=True)
    for user in pending:
        update_user(db, user.id, changes={"team_ids": [team.id]}, actor="team_ownership_backfill")
    # 微博已读记录以 (team_id, goods) 引用商品，须先更新商品归属。
    ordered_tables = sorted(counts, key=lambda table: (table == "weibo_product_reads", table))
    for table in ordered_tables:
        expected = counts[table]
        before = _snapshot(db, table)
        result = db.execute(text(f"UPDATE {table} SET team_id=:id WHERE {_unassigned(table)}"), params)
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
