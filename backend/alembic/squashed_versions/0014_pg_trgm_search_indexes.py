"""编号模糊搜 GIN 索引（C 档）：stocks.stock_no / orders.order_no 建 pg_trgm GIN。

ilike %kw% 前后通配无法走 btree，编号模糊搜在数据量增长后退化全表扫描。
为两列建 pg_trgm GIN 索引（依赖 pg_trgm 扩展，幂等安装）。

全新库由基线 0001 的 create_all 直接建出（扩展已在 create_all 前安装），
本迁移对已有库幂等补建。
"""
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.create_index(
        "ix_accounts_stock_no_trgm",
        "stocks",
        ["stock_no"],
        postgresql_using="gin",
        postgresql_ops={"stock_no": "gin_trgm_ops"},
        if_not_exists=True,
    )
    op.create_index(
        "ix_orders_order_no_trgm",
        "orders",
        ["order_no"],
        postgresql_using="gin",
        postgresql_ops={"order_no": "gin_trgm_ops"},
        if_not_exists=True,
    )


def downgrade() -> None:
    raise RuntimeError("不能自动降级；回退需恢复迁移前备份")
