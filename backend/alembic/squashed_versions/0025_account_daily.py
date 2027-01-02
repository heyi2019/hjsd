"""按科目汇总经营收支、账户日额及流水稳定分页，兼容已试装日额的 0024 副本。"""
from alembic import op
from sqlalchemy import text

from app.domain.trade_models.account_daily import install_daily
from app.domain.trade_models.cashflow_totals import install_totals
from app.domain.trade_models.check_days import CHECK_READY, CheckDay

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '5s'")
    _cashflow_page_index()
    bind = op.get_bind()
    install_daily(bind)
    CheckDay.__table__.create(bind, checkfirst=True)
    if not bind.scalar(text("SELECT " + CHECK_READY)):
        raise RuntimeError("独立对账日结结构不完整")
    install_totals(bind)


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
