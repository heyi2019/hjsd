"""为库存台账高频过滤列补索引、把订单快照字段改 jsonb（A+B 合并）。

A（索引）：inventory_status（在库 ~8%）、orders.status（ACTIVE/INSTALLMENT ~12%）、
inventory_entry_at（在途成本/库龄过滤）此前均无索引，库存台账、工作台提醒、
在途成本汇总、导出的第一步都是 Seq Scan on stocks。

B（json→jsonb）：orders.account_snapshot（台账 6 处 -> 提取）、orders.form_extra
（负责人筛选 cast+contains）原为 json 类型，每次提取重解析整文档、cast(json as jsonb)
每行隐式转换，且 json 无法建 GIN。改 jsonb 后预解析直接读、可建 GIN、消除隐式转换。

全新库由基线 0001 的 create_all 直接建出 jsonb + 这些索引，本迁移对已有库幂等补建/转换。
"""
from sqlalchemy import inspect
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # B：json → jsonb（幂等：已是 jsonb 则跳过；兼容全新库 create_all 已建 jsonb）
    bind = op.get_bind()
    order_columns = {column["name"]: column["type"] for column in inspect(bind).get_columns("orders")}
    for column_name in ("account_snapshot", "form_extra"):
        if not isinstance(order_columns[column_name], postgresql.JSONB):
            op.alter_column(
                "orders",
                column_name,
                existing_type=postgresql.JSON(),
                type_=postgresql.JSONB(),
                existing_nullable=True,
                postgresql_using=f"{column_name}::jsonb",
            )
    # A：补索引（幂等）
    op.create_index(
        "ix_accounts_inventory_status", "stocks", ["inventory_status"], if_not_exists=True
    )
    op.create_index(
        "ix_accounts_inventory_entry_at", "stocks", ["inventory_entry_at"], if_not_exists=True
    )
    op.create_index(
        "ix_orders_status", "orders", ["status"], if_not_exists=True
    )


def downgrade() -> None:
    raise RuntimeError("不能自动降级；回退需恢复迁移前备份")
