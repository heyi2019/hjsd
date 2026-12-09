"""客户「其他来源」列：customers.source_other。

客户来源（CUSTOMER_SOURCE 字典）选「其他」时填写的具体来源文本，与 source 并列存储，
供列表/详情/导出/合并统一引用。与交易平台 intermediary_platform_other 的「其他」联动同构，
区别在于 source 本身是独立列，故 source_other 也落独立列而非 form_extra（语义对称）。

每次升级只 +1：down_revision=0013，线上 0012 下次升级到 0013（含本列并入 0013 的前序优化），
本列属下一版 0014，待下一轮发布时线上 0013 → 0014。
"""
from alembic import op
from sqlalchemy import inspect
import sqlalchemy as sa


revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 幂等：全新库由 0001 基线 create_all（读 ORM）直接建出 source_other 列，
    # 此处仅对「已有库」补列；inspect 判断列是否已存在，避免 create_all 后再 add 重复报错。
    bind = op.get_bind()
    customer_columns = {column["name"] for column in inspect(bind).get_columns("customers")}
    if "source_other" not in customer_columns:
        op.add_column(
            "customers",
            sa.Column("source_other", sa.String(length=128), nullable=True),
        )


def downgrade() -> None:
    raise RuntimeError("不能自动降级；回退需恢复迁移前备份")
