"""补齐早期 0020 的团队历史归属和微博团队键，仅限已备份的本地开发库。"""
from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path
from runpy import run_path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url

MIGRATION = Path(__file__).resolve().parents[2] / "alembic/squashed_versions/0020_weibo_and_team_profiles.py"


def _snapshot(connection, table: str) -> tuple:
    return tuple(connection.execute(text(
        f"SELECT count(*), sum(hashtextextended((to_jsonb(r) - 'team_id' - 'row_id' - 'product_id')::text, 0)::numeric) FROM {table} r"
    )).one())


def apply_bridge(connection) -> None:
    """调用方必须提供事务；出现任何错误时由外层回滚。"""
    migration = run_path(str(MIGRATION))
    tables = migration["_OWNER_TABLES"]
    weibo = [item[0] for item in migration["_WEIBO_KEYS"]]
    schema = inspect(connection)
    if not {"alembic_version", "users", "teams", *tables}.issubset(schema.get_table_names()):
        raise RuntimeError("早期 0020 缺少必要表，停止补迁移")
    connection.execute(text("SET LOCAL lock_timeout='5s'"))
    connection.execute(text("LOCK TABLE alembic_version, teams, users, " + ", ".join(tables) + " IN ACCESS EXCLUSIVE MODE"))
    if connection.execute(text("SELECT version_num FROM alembic_version")).scalars().all() != ["0020"]:
        raise RuntimeError("仅支持版本为 0020 的开发库")
    schema = inspect(connection)
    if any("team_id" not in {c["name"] for c in schema.get_columns(table)} for table in tables):
        raise RuntimeError("早期 0020 缺少团队归属字段，停止补迁移")
    before = {table: _snapshot(connection, table) for table in weibo}
    with Operations.context(MigrationContext.configure(connection)):
        migration["_assign_existing_history"](connection)
        migration["_scoped_weibo_keys"](connection)
    if any(_snapshot(connection, table) != before[table] for table in weibo):
        raise RuntimeError("微博历史数据变化，停止并回滚")
    schema = inspect(connection)
    for table, _, columns in migration["_WEIBO_KEYS"]:
        if schema.get_pk_constraint(table)["constrained_columns"] != ["row_id"]:
            raise RuntimeError(f"{table} 主键校验失败")
        if not any(c["column_names"] == columns and c.get("dialect_options", {}).get("postgresql_nulls_not_distinct")
                   for c in schema.get_unique_constraints(table)):
            raise RuntimeError(f"{table} 团队唯一约束校验失败")
    fks = schema.get_foreign_keys("weibo_product_reads")
    for columns in (["product_id"], ["team_id", "goods"]):
        if not any(f["referred_table"] == "weibo_products" and f["constrained_columns"] == columns for f in fks):
            raise RuntimeError("微博已读记录外键校验失败")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", required=True)
    parser.add_argument("--backup", type=Path, required=True)
    parser.add_argument("--drill", action="store_true", help="仅允许指定名称格式的本机隔离演练库")
    parser.add_argument("--backup-restored-confirmed", action="store_true", required=True,
                        help="确认已将该备份恢复到隔离库并核验数据")
    args = parser.parse_args()
    raw = os.environ.get("ERP_0020_BRIDGE_URL")
    if not raw:
        raise RuntimeError("必须显式指定 ERP_0020_BRIDGE_URL")
    url = make_url(raw)
    allowed_db = (bool(re.fullmatch(r"heijin_0020_drill_[0-9a-f]{24}", url.database or ""))
                  if args.drill else url.database == "heijin_erp_dev")
    if (url.get_backend_name() != "postgresql" or url.host not in {"127.0.0.1", "localhost", "::1"}
            or not allowed_db or url.query):
        raise RuntimeError("只允许本机开发库或指定名称格式的隔离演练库")
    if not args.backup.is_file():
        raise RuntimeError("必须提供 PostgreSQL 自定义格式备份")
    with args.backup.open("rb") as backup:
        if backup.read(5) != b"PGDMP":
            raise RuntimeError("必须提供 PostgreSQL 自定义格式备份")
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            apply_bridge(connection)
        print("0020 补迁移完成；请按方案核对数据及应用状态")
    finally:
        engine.dispose()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"0020 补迁移中止：{exc}", file=sys.stderr)
        sys.exit(1)
