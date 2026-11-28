"""0004：将分润规则类型改为字典编码，保留规则记录与订单关联。"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    table = "profit_allocation_rules"
    op.drop_constraint(op.f("ck_profit_allocation_rules_profit_rule_type_valid"), table, type_="check")
    op.drop_constraint(op.f("ck_profit_allocation_rules_profit_rule_rates_valid"), table, type_="check")
    op.alter_column(table, "rule_type", existing_type=sa.String(8), type_=sa.String(32), existing_nullable=False)
    op.execute(sa.text("""
        UPDATE profit_allocation_rules SET rule_type = CASE rule_type
            WHEN 'RULE1' THEN 'profit_allocation_rule_01'
            WHEN 'RULE2' THEN 'profit_allocation_rule_02'
            ELSE rule_type END
    """))
    op.create_check_constraint("profit_rule_type_valid", table,
        "rule_type IN ('profit_allocation_rule_01', 'profit_allocation_rule_02')")
    op.create_check_constraint("profit_rule_rates_valid", table,
        "(rule_type = 'profit_allocation_rule_01' AND profit_rate IS NULL AND loss_rate IS NULL) OR "
        "(rule_type = 'profit_allocation_rule_02' AND profit_rate IS NOT NULL AND loss_rate IS NOT NULL "
        "AND profit_rate BETWEEN 0 AND 100 AND loss_rate BETWEEN 0 AND 100)")


def downgrade() -> None:
    raise RuntimeError("分润规则编码不能自动降级；回退需恢复迁移前备份")
