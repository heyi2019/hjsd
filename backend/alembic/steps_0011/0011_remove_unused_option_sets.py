"""删除停用的工作室支出承载资金池、退款责任方和质量严重程度字典。"""
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "DELETE FROM option_sets WHERE code IN "
        "('STUDIO_EXPENSE_POOL', 'REFUND_RESPONSIBILITY', 'QUALITY_SEVERITY')"
    )


def downgrade() -> None:
    raise RuntimeError("字典清理迁移不能自动降级，回退需恢复迁移前备份")
