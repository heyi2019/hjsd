"""开放资金账户类型配置，保留已有选项。"""
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE option_sets SET editable = true WHERE code = 'POOL_TYPE'")


def downgrade() -> None:
    raise RuntimeError("资金账户类型迁移不能自动降级，回退需恢复迁移前备份")
