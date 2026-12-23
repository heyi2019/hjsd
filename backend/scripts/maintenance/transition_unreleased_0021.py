"""将已执行至旧 0021 的本地开发库过渡到合并后的 0011。

只执行原 0022 的待完成数据迁移，不重放会改写已有配置的 0011–0021。
该工具不能用于线上库；线上从 0010 正常执行 Alembic 0011。
"""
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


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", required=True)
    parser.add_argument("--backup", type=Path)
    args = parser.parse_args()
    raw_url = os.environ.get("ERP_LEGACY_BRIDGE_URL")
    if not raw_url:
        raise RuntimeError("必须显式指定 ERP_LEGACY_BRIDGE_URL")
    url = make_url(raw_url)
    database = url.database or ""
    is_probe = bool(re.fullmatch(r"heijin_mig_probe_\d+_\d+", database))
    if url.get_backend_name() != "postgresql" or url.host not in {"localhost", "127.0.0.1"} or (database != "heijin_erp_dev" and not is_probe):
        raise RuntimeError("只允许本地开发库或隔离迁移测试库")
    if not is_probe:
        if args.backup is None or not args.backup.is_file():
            raise RuntimeError("本地开发库过渡前必须提供已验证的数据库备份")
        with args.backup.open("rb") as backup:
            if backup.read(5) != b"PGDMP":
                raise RuntimeError("备份不是 PostgreSQL 自定义格式")

    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            connection.execute(text("LOCK TABLE alembic_version, cashflow, option_sets IN ACCESS EXCLUSIVE MODE"))
            versions = connection.execute(text("SELECT version_num FROM alembic_version")).scalars().all()
            if versions != ["0021"]:
                raise RuntimeError("仅支持已真实升级至旧 0021 的开发库")
            schema = inspect(connection)
            if schema.has_table("weibo_commands"):
                raise RuntimeError("当前 0021 已包含团队工作台，禁止运行旧开发库过渡程序")
            required = {"payroll_settings", "payroll_projects", "payroll_statements", "payroll_items",
                        "payroll_order_locks", "payroll_payments", "payroll_adjustments", "payroll_period_policies"}
            if not required.issubset(schema.get_table_names()):
                raise RuntimeError("旧 0021 缺少工资表，停止过渡")
            for table, column in (("pools", "sort_order"), ("deposits", "customer_id"),
                                  ("payroll_payments", "deduction_cashflow_id")):
                if column not in {item["name"] for item in schema.get_columns(table)}:
                    raise RuntimeError(f"旧 0021 缺少必要字段 {table}.{column}")
            if connection.scalar(text("SELECT count(*) FROM cashflow WHERE accounting_attribute='EXTERNAL_FUNDING'")):
                raise RuntimeError("旧 0021 仍有外部资金流水，停止过渡")
            if not connection.scalar(text("SELECT count(*) FROM payroll_period_policies")):
                raise RuntimeError("旧 0021 缺少工资期次规则，停止过渡")
            step = Path(__file__).resolve().parents[2] / "alembic" / "steps_0011" / "0022_remove_service_revenue.py"
            with Operations.context(MigrationContext.configure(connection)):
                run_path(str(step))["upgrade"]()
            connection.execute(text("UPDATE alembic_version SET version_num='0011' WHERE version_num='0021'"))
            connection.execute(text("""INSERT INTO audit_logs (occurred_at, actor, action, entity_type, entity_id, before_json, after_json, reason)
                VALUES (now(), 'migration', 'FIELD_DEFINITION_CHANGE', 'migration', '0011',
                        '{"revision":"0021"}'::json, '{"revision":"0011"}'::json,
                        '旧开发迁移已执行至 0021，执行剩余 0022 步骤并衔接合并后的 0011')"""))
        print("本地旧 0021 已执行剩余数据迁移并过渡到 0011")
    finally:
        engine.dispose()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"迁移过渡中止：{exc}", file=sys.stderr)
        sys.exit(1)
