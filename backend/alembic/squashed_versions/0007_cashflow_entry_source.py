"""记录可确认的资金收支登记入口；历史来源保留未知。"""
from alembic import op
import sqlalchemy as sa

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 0001 基线按当前 ORM 建表，新库可能已经包含此列。
    if "entry_source" not in {column["name"] for column in sa.inspect(op.get_bind()).get_columns("cashflow")}:
        op.add_column("cashflow", sa.Column("entry_source", sa.String(32), nullable=True))


def downgrade() -> None:
    raise RuntimeError("登记入口不能自动降级；回退需恢复迁移前备份")
