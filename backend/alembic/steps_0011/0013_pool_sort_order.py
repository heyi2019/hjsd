"""为资金账户增加排序。"""
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE pools ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0")
    op.execute("UPDATE pools SET sort_order = id")


def downgrade() -> None:
    raise RuntimeError("资金账户排序迁移不能自动降级，回退需恢复迁移前备份")
