"""经营报表现金汇总。仅登记可由单笔流水确定的值，归期与非现金项仍在读时处理。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import BigInteger, Identity, Index, Numeric, String, event, inspect, text
from sqlalchemy.orm import Mapped, mapped_column

from app.domain.base import Base, TeamOwnershipMixin
from .account_daily import _TRANSITIONS
from .cashflow import Cashflow, ORDINARY_STUDIO_SQL


class OrderCashflowTotal(Base, TeamOwnershipMixin):
    __tablename__ = "order_cashflow_totals"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    order_id: Mapped[int]
    income: Mapped[Decimal] = mapped_column(Numeric())
    expense: Mapped[Decimal] = mapped_column(Numeric())
    cost: Mapped[Decimal] = mapped_column(Numeric())
    entries: Mapped[int] = mapped_column(BigInteger)
    __table_args__ = (
        Index("ux_order_cashflow_total", "team_id", "order_id", unique=True, postgresql_nulls_not_distinct=True),
    )


class StudioDailyTotal(Base, TeamOwnershipMixin):
    __tablename__ = "studio_daily_totals"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    pool_id: Mapped[int]
    day: Mapped[date]
    direction: Mapped[str] = mapped_column(String(8))
    category: Mapped[str] = mapped_column(String(32))
    amount: Mapped[Decimal] = mapped_column(Numeric())
    entries: Mapped[int] = mapped_column(BigInteger)
    __table_args__ = (
        Index("ux_studio_daily_total", "team_id", "pool_id", "day", "direction", "category",
              unique=True, postgresql_nulls_not_distinct=True),
    )


_ORDER = OrderCashflowTotal.__table__
_STUDIO = StudioDailyTotal.__table__
_NAMES = ",".join(f"'{table.name}_{op}'" for table in (_ORDER, _STUDIO) for op in _TRANSITIONS)
TOTALS_READY = f"""to_regclass('order_cashflow_totals') IS NOT NULL AND
    EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('studio_daily_totals')
            AND attname='category' AND NOT attisdropped) AND
    (SELECT count(*) = 8 FROM pg_trigger WHERE tgrelid = to_regclass('cashflow')
     AND tgenabled IN ('O','A') AND tgname IN ({_NAMES}))"""


def _aggregate(table, source):
    if table is _ORDER:
        keys = columns = "team_id,order_id"
        predicate = """order_id IS NOT NULL AND (accounting_attribute IS DISTINCT FROM 'DEPOSIT'
                       OR direction='IN' OR category='DEPOSIT_HOLD')"""
        values = {
            "income": "sum(CASE WHEN direction='IN' THEN n*amount ELSE 0 END)",
            "expense": "sum(CASE WHEN direction='OUT' THEN n*amount ELSE 0 END)",
            "cost": "sum(CASE WHEN direction='OUT' AND category='BUY' THEN n*amount ELSE 0 END)",
        }
    else:
        keys = "team_id,pool_id,day,direction,category"
        columns = "team_id,pool_id,occurred_on,direction,category"
        predicate = ORDINARY_STUDIO_SQL
        values = {"amount": "sum(n*amount)"}
    values["entries"] = "sum(n)"
    assignments = ",".join(f"{k}=d.{k}+excluded.{k}" for k in values)
    changed = " OR ".join(f"{v}<>0" for v in values.values())
    return f"""
        INSERT INTO {table.name} AS d ({keys},{','.join(values)})
        SELECT {columns},{','.join(values.values())} FROM ({source}) changes
        WHERE deleted_at IS NULL AND {predicate}
        GROUP BY {columns} HAVING {changed} ORDER BY {columns}
        ON CONFLICT ({keys}) DO UPDATE SET {assignments}
    """


def _rebuild(table, connection, **kwargs):
    if connection.dialect.name != "postgresql":
        return
    connection.exec_driver_sql(f"LOCK TABLE cashflow, {table.name} IN SHARE ROW EXCLUSIVE MODE")
    for op, (refs, source) in _TRANSITIONS.items():
        name = f"{table.name}_{op}"
        body = _aggregate(table, source) if source else f"DELETE FROM {table.name}"
        connection.exec_driver_sql(f"""
            CREATE OR REPLACE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql
            SET search_path FROM CURRENT AS $$
            BEGIN {body}; RETURN NULL; END $$
        """)
        connection.exec_driver_sql(f"DROP TRIGGER IF EXISTS {name} ON cashflow")
        connection.exec_driver_sql(f"""
            CREATE TRIGGER {name} AFTER {op} ON cashflow {refs}
            FOR EACH STATEMENT EXECUTE FUNCTION {name}()
        """)
    connection.exec_driver_sql(f"DELETE FROM {table.name}")
    connection.exec_driver_sql(_aggregate(table, "SELECT 1 AS n, * FROM cashflow"))


for _table in (_ORDER, _STUDIO):
    _table.add_is_dependent_on(Cashflow.__table__)
    event.listen(_table, "after_create", _rebuild)


def install_totals(connection):
    connection.exec_driver_sql("LOCK TABLE cashflow IN SHARE ROW EXCLUSIVE MODE")
    for index in Cashflow.__table__.indexes:
        if index.name in {"ix_cashflow_report_special", "ix_cashflow_studio_special"}:
            index.create(connection, checkfirst=True)
    schema = inspect(connection)
    for table in (_ORDER, _STUDIO):
        if not schema.has_table(table.name):
            table.create(connection)
            continue
        columns = {c["name"]: (str(c["type"]), c["nullable"]) for c in schema.get_columns(table.name)}
        expected = {c.name: (str(c.type.compile(dialect=connection.dialect)), c.nullable) for c in table.c}
        unique = next(i for i in table.indexes if i.unique)
        # 只识别原版 0025 无科目的派生日额，原始流水不改写。
        legacy = table is _STUDIO and "category" not in columns
        keys = list(unique.columns.keys())
        if legacy:
            expected.pop("category")
            keys.remove("category")
        indexes = {i["name"]: i for i in schema.get_indexes(table.name)}
        actual = indexes.get(unique.name, {})
        options = actual.get("dialect_options", {})
        if (columns != expected or schema.get_pk_constraint(table.name)["constrained_columns"] != ["id"]
                or not actual.get("unique") or actual["column_names"] != keys
                or not options.get("postgresql_nulls_not_distinct") or "postgresql_where" in options):
            raise RuntimeError(f"经营汇总表结构异常 {table.name}")
        if legacy:
            connection.exec_driver_sql("DELETE FROM studio_daily_totals")
            unique.drop(connection)
            connection.exec_driver_sql("ALTER TABLE studio_daily_totals ADD COLUMN category varchar(32) NOT NULL")
            unique.create(connection)
        _rebuild(table, connection)
    if not connection.scalar(text("SELECT " + TOTALS_READY)):
        raise RuntimeError("经营汇总触发器不完整")
