"""分润有效期按盈利和亏损独立配置。原记录保留编号、日期、比例和所有订单关联。"""
from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 新库从当前 ORM 建表，旧库从 0017 升级；两者最终使用相同约束。
    op.execute("ALTER TABLE profit_allocation_rules ADD COLUMN IF NOT EXISTS direction VARCHAR(6) NOT NULL DEFAULT 'BOTH'")
    op.execute("""
        ALTER TABLE profit_allocation_rules
        DROP CONSTRAINT IF EXISTS ck_profit_allocation_rules_profit_rule_rates_valid,
        DROP CONSTRAINT IF EXISTS ck_profit_allocation_rules_profit_rule_direction_valid
    """)
    op.create_check_constraint("profit_rule_direction_valid", "profit_allocation_rules",
                               "direction IN ('BOTH', 'PROFIT', 'LOSS')")
    op.create_check_constraint("profit_rule_rates_valid", "profit_allocation_rules",
        "(rule_type = 'profit_allocation_rule_01' AND profit_rate IS NULL AND loss_rate IS NULL) OR "
        "(rule_type = 'profit_allocation_rule_02' "
        "AND (profit_rate IS NOT NULL) = (direction <> 'LOSS') "
        "AND (loss_rate IS NOT NULL) = (direction <> 'PROFIT') "
        "AND (profit_rate IS NULL OR profit_rate BETWEEN 0 AND 100) "
        "AND (loss_rate IS NULL OR loss_rate BETWEEN 0 AND 100))")


def downgrade() -> None:
    raise RuntimeError("0018 不能自动降级，盈利和亏损的独立有效期无法自动合并，请恢复迁移前备份")
