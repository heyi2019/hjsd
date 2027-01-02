"""Alembic 环境：URL 与 models 都由 v1 代码提供。

用法（工作目录 backend）：
```bash
DATABASE_URL=postgresql+psycopg://erp_app@127.0.0.1:5432/heijin_erp_dev alembic upgrade head
```
禁止把 `sqlalchemy.url` 写进 alembic.ini：那会产生第二个配置真相，
导致迁移跑到旧 `heijin.db` 上（PRD V15/V17）。
"""
from __future__ import annotations

import sys
from logging.config import fileConfig
from pathlib import Path

from alembic import context
from sqlalchemy import engine_from_config, inspect, pool, text

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.domain.base import Base  # noqa: E402
from app.core.settings import get_settings  # noqa: E402
from app.domain import artwork, attachments, foundation, lists, notifications, options, parties, trade_models, users, wechat, wechat_ai, weibo  # noqa: E402,F401  注册全部 v1 模型

_DOMAIN_MODULES = (artwork, attachments, foundation, lists, notifications, options, parties, trade_models, users, wechat, wechat_ai, weibo)

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)

settings = get_settings()
# Alembic 会对 URL 做 ConfigParser 插值，百分号需转义
config.set_main_option("sqlalchemy.url", settings.alembic_url.replace("%", "%%"))

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """生成 SQL 脚本（不连接数据库）。"""
    context.configure(
        url=settings.alembic_url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def _check_unreleased_0017(connection) -> None:
    """开发库可能已标记同号旧版本，避免 upgrade head 跳过缺失的校准快照。"""
    migration = context.get_context()
    if migration.opts.get("destination_rev") not in ("head", "heads", "0017", "0018", "0019", "0020", "0021", "0022", "0023", "0024", "0025"):
        return
    if migration.get_current_heads() not in (("0017",), ("0018",), ("0019",), ("0020",), ("0021",), ("0022",), ("0023",), ("0024",), ("0025",)):
        return
    schema = inspect(connection)
    if migration.get_current_heads() == ("0021",) and not schema.has_table("weibo_commands"):
        raise RuntimeError("检测到旧开发库或不完整的 0021，请先备份并核对历史迁移，禁止直接升级")
    columns = {column["name"] for column in schema.get_columns("reconciliations")}
    if (not {"adjust_balance", "calibration_flow_ids"} <= columns
            or not schema.has_table("calibration_corrections")
            or connection.scalar(text("""
                SELECT EXISTS (SELECT 1 FROM reconciliations
                               WHERE adjust_balance AND status = 'RESOLVED'
                                 AND calibration_flow_ids IS NULL AND reconciled_on = created_at::date)
            """))):
        raise RuntimeError(
            "旧版 0017 的 calibration_flow_ids 或校准更正结构不完整。"
            "请先备份并核实开发库，按数据字典 §8 第 9 条重放 0017，禁止直接 stamp。"
        )


def run_migrations_online() -> None:
    """连接数据库执行迁移。"""
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    if settings.alembic_url.startswith("postgresql"):
        # Alembic 默认把 version_num 建成 VARCHAR(32)，但正式迁移 revision
        # `0065_allow_split_cashflow_per_event` 已超过 32 字符。先在独立事务
        # 中创建/扩容版本表，确保新库和存量 PostgreSQL 都能写入版本戳。
        with connectable.begin() as bootstrap:
            bootstrap.execute(
                text(
                    "CREATE TABLE IF NOT EXISTS alembic_version "
                    "(version_num VARCHAR(64) NOT NULL)"
                )
            )
            bootstrap.execute(
                text(
                    "ALTER TABLE alembic_version "
                    "ALTER COLUMN version_num TYPE VARCHAR(64)"
                )
            )
    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            compare_type=True,
            transactional_ddl=True,  # 由 Alembic 统一 COMMIT，避免 DDL/版本戳在连接关闭时静默回滚
        )
        with context.begin_transaction():
            _check_unreleased_0017(connection)
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
