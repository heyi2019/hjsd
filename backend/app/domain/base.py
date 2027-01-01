"""domain.base：ORM 声明基类 + 通用混入（时间戳 + 审计人）。

`audit_logs` 负责记录受控动作的**前后值**；此处只存行级创建/修改痕迹，
两者互补，不能互相替代（BAS-05-03）。

**Base 归属说明（2026-11-18 架构归位）**：
`Base` 原在 `app/core/database.py`，与 engine/session 同处 core 层。但 Base 是
**ORM 声明基类**，只有模型层需要它；而 core 层一旦反向依赖 domain，就形成
`core ↔ domain` 双向环（core 的 audit/numbering/security 等模块要读 ORM，
domain 的模型又要用 Base）。归位到 domain 层后：
- `domain` → `core` 单向（只用 settings/time/money 这类纯技术工具）；
- `core` 不再 import domain，彻底断环。

`create_all`（仅测试快速建库用）同步归位到 domain：它要访问 `Base.metadata`，
留在 core 会重新引入 core → domain 依赖。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, MetaData, String, event, func, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.core.time import now_second

NAMING_CONVENTION = {
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_N_name)s",
    "pk": "pk_%(table_name)s",
}


class Base(DeclarativeBase):
    """全部领域模型的基类。"""

    metadata = MetaData(naming_convention=NAMING_CONVENTION)


@event.listens_for(Base.metadata, "before_create")
def _install_postgres_extensions(target, connection, **kw):
    """create_all 前幂等安装 pg_trgm，并保证 gin_trgm_ops 在当前 search_path 可见。

    挂在 Base.metadata 上，任何 ``create_all``（测试快速建库 / 独立并发库 /
    基线 0001）都会在首张表建表前执行；PostgreSQL 之外方言无此需求直接跳过。

    pg_trgm 是**数据库级**对象：扩展已装在 public 时，``IF NOT EXISTS`` 会跳过，
    但 operator class ``gin_trgm_ops`` 只存在于扩展所在 schema。并发 / 隔离测试
    常把 search_path 设为单个独立 schema（不含 public），建 GIN 索引即报
    ``UndefinedObject: operator class "gin_trgm_ops" does not exist``。这里把
    扩展所在 schema 追加到本次事务 search_path 末尾——不改首个 schema，表的
    落点不变；``SET LOCAL`` 随事务结束自动恢复，不污染后续业务 SQL。
    """
    if connection.dialect.name != "postgresql":
        return
    connection.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))

    # 扩展可能已装在 public：此时 IF NOT EXISTS 不会把它装进当前独立 schema。
    # 查出真实安装位置，仅在 gin_trgm_ops 不可见时把它补进当前事务 search_path。
    ext_schema = connection.execute(
        text(
            "SELECT n.nspname FROM pg_extension e "
            "JOIN pg_namespace n ON n.oid = e.extnamespace "
            "WHERE e.extname = 'pg_trgm'"
        )
    ).scalar()
    if not ext_schema:
        return
    visible = connection.execute(text("SELECT current_schemas(true)")).scalar() or ()
    if ext_schema in visible:
        return
    current = connection.execute(text("SELECT current_setting('search_path')")).scalar()
    connection.execute(
        text("SELECT set_config('search_path', :path, true)").bindparams(
            path=f"{current}, {ext_schema}"
        )
    )


def create_all(url: str | None = None) -> Engine:
    """仅供测试快速建库；生产结构一律走 Alembic。

    归位到 domain 的原因：它要访问 `Base.metadata`，留在 core 会形成
    `core → domain` 依赖边（core ↔ domain 环的另一半）。
    """
    from app.core.database import get_engine

    engine = get_engine(url)
    Base.metadata.create_all(bind=engine)
    return engine


class TimestampMixin:
    """创建/更新时间：ORM 路径用应用时钟 now_second，server_default=func.now() 仅兜底绕过 ORM 的直写。"""

    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=now_second, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=now_second,
        server_default=func.now(),
        onupdate=now_second,
    )


def team_column(*, index: bool = True):
    """已有覆盖工作室查询的复合键时，可省去单列索引。"""
    return mapped_column(ForeignKey("teams.id", ondelete="RESTRICT"), index=index,
                         default=lambda ctx: ctx.execution_options.get("erp_team_id"))


class TeamOwnershipMixin:
    """持久业务归属，独立于经办人和负责人后续的团队变动。"""

    team_id: Mapped[int | None] = team_column()


class AuditMixin(TimestampMixin, TeamOwnershipMixin):
    """带操作人痕迹的通用混入。

    匿名用户（迁移/种子）写 `system`，保证责任人永不为空。
    """

    created_by: Mapped[str] = mapped_column(String(64), nullable=False, default="system")
    updated_by: Mapped[str] = mapped_column(String(64), nullable=False, default="system")


__all__ = ["team_column", "TeamOwnershipMixin", "AuditMixin", "Base", "NAMING_CONVENTION", "TimestampMixin"]
