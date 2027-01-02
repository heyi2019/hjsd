"""按科目汇总经营收支、账户日额及流水稳定分页，兼容已试装日额的 0024 副本。"""
from alembic import op
from sqlalchemy import text

from app.domain.trade_models.account_daily import install_daily
from app.domain.trade_models.cashflow_totals import install_totals
from app.domain.trade_models.order_report_dates import install_order_report_dates
from app.domain.trade_models.check_days import CHECK_READY, CheckDay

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
    _cashflow_page_index()
    bind = op.get_bind()
    install_daily(bind)
    CheckDay.__table__.create(bind, checkfirst=True)
    if not bind.scalar(text("SELECT " + CHECK_READY)):
        raise RuntimeError("独立对账日结结构不完整")
    install_totals(bind)
    install_order_report_dates(bind)


def _cashflow_page_index():
    """沿用日期前缀，并按流水主键稳定分页。只替换原定义一致的索引。"""
    op.execute("LOCK TABLE cashflow IN SHARE UPDATE EXCLUSIVE MODE")
    op.execute("CREATE INDEX IF NOT EXISTS ix_cashflow_day_id ON cashflow (occurred_on, id)")
    bind = op.get_bind()
    for name, keys in (("ix_cashflow_day_id", "occurred_on, id"), ("ix_cashflow_occurred_on", "occurred_on")):
        found = bind.execute(text("""
            SELECT pg_get_indexdef(i.indexrelid), n.nspname, i.indisvalid AND i.indisready
                AND NOT i.indisclustered AND NOT i.indisreplident
            FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid
            JOIN pg_namespace n ON n.oid=t.relnamespace
            JOIN pg_class idx ON idx.oid=i.indexrelid
            WHERE t.oid=to_regclass('cashflow') AND idx.relname=:name
        """), {"name": name}).first()
        if found is None and name == "ix_cashflow_occurred_on":
            return
        if not found or not found[2] or found[0] != f"CREATE INDEX {name} ON {found[1]}.cashflow USING btree ({keys})":
            raise RuntimeError(f"资金明细索引定义异常，停止替换 {name}")
    op.drop_index("ix_cashflow_occurred_on", table_name="cashflow")


def downgrade() -> None:
    raise RuntimeError("回退账户日额与分页索引须还原迁移前备份")
