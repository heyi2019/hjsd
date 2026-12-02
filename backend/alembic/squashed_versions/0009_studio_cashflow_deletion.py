"""保留工作室手工收支的删除时间，既有流水继续有效。"""
from alembic import op
import sqlalchemy as sa

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 新库由 0001 按当前 ORM 建表。
    if "deleted_at" not in {c["name"] for c in sa.inspect(op.get_bind()).get_columns("cashflow")}:
        op.add_column("cashflow", sa.Column("deleted_at", sa.DateTime(), nullable=True))


def downgrade() -> None:
    raise RuntimeError("工作室流水删除状态不能自动降级，回退需恢复迁移前备份")
