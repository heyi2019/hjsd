"""工资核算日期及宜游轩自然月切换。"""
from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("ALTER TABLE payroll_items ADD COLUMN IF NOT EXISTS recognized_on DATE")
    op.execute("""
        DO $$
        BEGIN
            IF EXISTS (SELECT 1 FROM payroll_period_policies p JOIN teams t ON t.id=p.team_id
                       WHERE t.name='宜游轩' AND p.effective_from=DATE '2027-01-16' AND p.start_day=1) THEN
                IF EXISTS (SELECT 1 FROM payroll_statements s JOIN teams t ON t.id=s.team_id
                           WHERE t.name='宜游轩' AND s.month BETWEEN DATE '2027-01-01' AND DATE '2027-01-31') THEN
                    RAISE EXCEPTION '一月工资已有记录，请核对后再切换自然月';
                END IF;
                UPDATE payroll_period_policies p SET effective_from=DATE '2027-01-01'
                FROM teams t WHERE t.id=p.team_id AND t.name='宜游轩'
                    AND p.effective_from=DATE '2027-01-16' AND p.start_day=1;
            END IF;
        END $$;
    """)
    op.execute("""
        UPDATE payroll_items AS i SET recognized_on = CASE
            WHEN s.month=DATE '2026-12-16' AND EXISTS (
                SELECT 1 FROM payroll_period_policies p WHERE p.team_id=s.team_id
                AND p.effective_from=DATE '2027-01-01' AND p.start_day=1
            ) THEN DATE '2026-12-31'
            WHEN s.snapshot->>'period_end' IS NOT NULL THEN (s.snapshot->>'period_end')::date
            WHEN extract(day from s.month)=16 THEN (s.month + interval '1 month')::date - 1
            ELSE s.month END
        FROM payroll_statements AS s
        WHERE i.statement_id = s.id AND i.recognized_on IS NULL
    """)


def downgrade() -> None:
    raise RuntimeError("回退工资日期迁移须还原迁移前备份")
