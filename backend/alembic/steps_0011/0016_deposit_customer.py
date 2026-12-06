"""押金可关联客户，保留既有记录。"""
from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE deposits ADD COLUMN IF NOT EXISTS customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL")
    op.execute("CREATE INDEX IF NOT EXISTS ix_deposits_customer_id ON deposits (customer_id)")


def downgrade() -> None:
    raise RuntimeError("押金客户关联不能自动降级，回退需恢复迁移前备份")
