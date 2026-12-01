"""对账差额按 PostgreSQL 定点金额精确校验，不改写历史记录。"""
from alembic import op
import sqlalchemy as sa

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("LOCK TABLE reconciliations IN ACCESS EXCLUSIVE MODE"))
    invalid = bind.scalar(sa.text(
        "SELECT count(*) FROM reconciliations WHERE difference <> statement_balance - system_balance"
    ))
    if invalid:
        raise RuntimeError(f"存在 {invalid} 条对账差额与余额不一致，请核查后升级")
    op.drop_constraint(op.f("ck_reconciliations_difference_matches_balances"), "reconciliations", type_="check")
    op.create_check_constraint("difference_matches_balances", "reconciliations", "difference = statement_balance - system_balance")


def downgrade() -> None:
    raise RuntimeError("对账差额约束迁移不能自动降级；回退需恢复迁移前备份")
