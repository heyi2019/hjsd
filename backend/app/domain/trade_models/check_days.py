"""独立对账日结。只从原流水重算，不依赖系统余额日额及其变动。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import BigInteger, Identity, Index, Numeric, event, text
from sqlalchemy.orm import Mapped, mapped_column

from app.domain.base import Base, TeamOwnershipMixin
from .cashflow import Cashflow


class CheckDay(Base, TeamOwnershipMixin):
    __tablename__ = "cashflow_check_days"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    pool_id: Mapped[int]
    day: Mapped[date]
    # 空笔数是失效标记。写入只追加，不争抢同一个日结行。
    entries: Mapped[int | None] = mapped_column(BigInteger)
    inflow: Mapped[Decimal | None] = mapped_column(Numeric())
    outflow: Mapped[Decimal | None] = mapped_column(Numeric())
    received: Mapped[Decimal | None] = mapped_column(Numeric())
    sent: Mapped[Decimal | None] = mapped_column(Numeric())
    __table_args__ = (
        Index("ix_check_dirty", "id", postgresql_where=text("entries IS NULL")),
        Index("ux_check_day", "pool_id", "day", "team_id", unique=True,
              postgresql_nulls_not_distinct=True, postgresql_where=text("entries IS NOT NULL")),
    )


CheckDay.__table__.add_is_dependent_on(Cashflow.__table__)
CHECK_READY = """to_regclass('cashflow_check_days') IS NOT NULL AND
    (SELECT count(*)=4 FROM pg_trigger WHERE tgrelid=to_regclass('cashflow')
     AND tgenabled IN ('O','A') AND tgname IN
     ('check_insert','check_update','check_delete','check_truncate'))"""


def rebuild_check_days(connection, *, changed=None):
    """调用方持有重建锁或归并锁。账户 ID 是全局主键，按团队分别落账。"""
    keys = ""
    if changed is not None:
        keys = "AND (pool_id,occurred_on) IN (SELECT * FROM unnest(:pools, :days))"
    connection.execute(text(f"""
        INSERT INTO cashflow_check_days(team_id,pool_id,day,entries,inflow,outflow,received,sent)
        SELECT team_id,pool_id,occurred_on,count(*),
            sum(amount) FILTER (WHERE direction='IN' AND source_type<>'TRANSFER'),
            sum(amount) FILTER (WHERE direction='OUT' AND source_type<>'TRANSFER'),
            sum(amount) FILTER (WHERE direction='IN' AND source_type='TRANSFER'),
            sum(amount) FILTER (WHERE direction='OUT' AND source_type='TRANSFER')
        FROM cashflow
        WHERE deleted_at IS NULL AND
            (accounting_attribute IS DISTINCT FROM 'DEPOSIT' OR direction='IN' OR category='DEPOSIT_HOLD')
            {keys}
        GROUP BY team_id,pool_id,occurred_on
    """), changed or {})


@event.listens_for(CheckDay.__table__, "after_create")
def _initialize(table, connection, **kwargs):
    if connection.dialect.name != "postgresql":
        return
    connection.exec_driver_sql("LOCK TABLE cashflow IN SHARE ROW EXCLUSIVE MODE")
    for op in ("insert", "update", "delete", "truncate"):
        refs, sources = [], []
        for name, operations in (("OLD", ("delete", "update")), ("NEW", ("insert", "update"))):
            if op in operations:
                refs.append(f"{name} TABLE AS rows_{name}")
                sources.append(f"SELECT DISTINCT team_id,pool_id,occurred_on FROM rows_{name}")
        body = "DELETE FROM cashflow_check_days"
        if sources:
            body = "INSERT INTO cashflow_check_days(team_id,pool_id,day) " + " UNION ".join(sources)
        connection.exec_driver_sql(f"""
            CREATE OR REPLACE FUNCTION check_{op}() RETURNS trigger LANGUAGE plpgsql
            SET search_path FROM CURRENT AS $$
            BEGIN {body}; RETURN NULL; END $$
        """)
        connection.exec_driver_sql(f"DROP TRIGGER IF EXISTS check_{op} ON cashflow")
        connection.exec_driver_sql(f"""
            CREATE TRIGGER check_{op} AFTER {op} ON cashflow
            {"REFERENCING " + " ".join(refs) if refs else ""}
            FOR EACH STATEMENT EXECUTE FUNCTION check_{op}()
        """)
    rebuild_check_days(connection)
