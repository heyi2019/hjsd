"""0005：增加部分损失状态，按历史金额回填未结清押金。"""
from alembic import op
import sqlalchemy as sa

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint(op.f("ck_deposits_deposit_status_valid"), "deposits", type_="check")
    op.create_check_constraint("deposit_status_valid", "deposits",
        "status IN ('PAID', 'PARTIALLY_RETURNED', 'PARTIALLY_LOST', 'RETURNED', 'LOST', 'CANCELLED')")
    op.execute(sa.text("""
        UPDATE deposits SET status = 'PARTIALLY_LOST'
        WHERE status IN ('PAID', 'PARTIALLY_RETURNED') AND lost_amount > 0
          AND returned_amount + lost_amount < paid_amount
    """))
    options = sa.table("option_sets", sa.column("code", sa.String), sa.column("options", sa.JSON))
    bind = op.get_bind()
    existing = bind.execute(sa.select(options.c.options).where(options.c.code == "DEPOSIT_STATUS")).scalar_one_or_none()
    if isinstance(existing, list) and not any(isinstance(item, dict) and item.get("value") == "PARTIALLY_LOST" for item in existing):
        bind.execute(options.update().where(options.c.code == "DEPOSIT_STATUS").values(
            options=[*existing, {"value": "PARTIALLY_LOST", "label": "部分损失"}]))


def downgrade() -> None:
    raise RuntimeError("押金状态包含业务数据，不能自动降级；回退需恢复迁移前备份")
