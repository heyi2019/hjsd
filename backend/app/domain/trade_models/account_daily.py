"""账户日额与未合并变动。流水为唯一事实来源，派生表可在同一事务内重建。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import BigInteger, Identity, Index, Numeric, String, event, inspect, text
from sqlalchemy.orm import Mapped, mapped_column

from app.domain.base import Base, TeamOwnershipMixin
from .cashflow import Cashflow


class AccountDailyPart(Base, TeamOwnershipMixin):
    __tablename__ = "account_daily_parts"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    pool_id: Mapped[int]
    day: Mapped[date]
    direction: Mapped[str] = mapped_column(String(8))
    is_transfer: Mapped[bool]
    amount: Mapped[Decimal] = mapped_column(Numeric())
    entries: Mapped[int] = mapped_column(BigInteger)
    pending: Mapped[bool]
    __table_args__ = (
        Index("ux_account_daily_total", "team_id", "pool_id", "day", "direction", "is_transfer",
              unique=True, postgresql_nulls_not_distinct=True, postgresql_where=text("NOT pending")),
        Index("ix_account_daily_pending", "id", postgresql_where=text("pending")),
    )


AccountDailyPart.__table__.add_is_dependent_on(Cashflow.__table__)
_TRANSITIONS = {
    "insert": ("REFERENCING NEW TABLE AS curr", "SELECT 1 AS n, * FROM curr"),
    "delete": ("REFERENCING OLD TABLE AS prev", "SELECT -1 AS n, * FROM prev"),
    "update": ("REFERENCING OLD TABLE AS prev NEW TABLE AS curr",
               "SELECT -1 AS n, * FROM prev UNION ALL SELECT 1 AS n, * FROM curr"),
    "truncate": ("", ""),
}
READY_SQL = """to_regclass('account_daily_parts') IS NOT NULL AND
    (SELECT count(*) = 4 FROM pg_trigger WHERE tgrelid = to_regclass('cashflow')
     AND tgenabled IN ('O','A') AND tgname IN
     ('daily_insert','daily_update','daily_delete','daily_truncate'))"""


def _aggregate(source: str, pending: bool) -> str:
    # 与 business_cashflow_filter 同口径。更正使用新旧行之差，保留零笔数的金额变动。
    return f"""
        INSERT INTO account_daily_parts(team_id,pool_id,day,direction,is_transfer,amount,entries,pending)
        SELECT team_id,pool_id,occurred_on,direction,source_type='TRANSFER',sum(n*amount),sum(n),{pending}
        FROM ({source}) AS changes
        WHERE deleted_at IS NULL AND
          (accounting_attribute IS DISTINCT FROM 'DEPOSIT' OR direction='IN' OR category='DEPOSIT_HOLD')
        GROUP BY 1,2,3,4,5 HAVING sum(n)<>0 OR sum(n*amount)<>0
    """


@event.listens_for(AccountDailyPart.__table__, "after_create")
def _initialize(table, connection, **kwargs):
    if connection.dialect.name == "postgresql":
        rebuild_daily(connection)


def rebuild_daily(connection):
    """调用方管理事务。锁顺序固定，读者仍可看到重建前的完整快照。"""
    connection.exec_driver_sql("LOCK TABLE cashflow, account_daily_parts IN SHARE ROW EXCLUSIVE MODE")
    for op, (refs, source) in _TRANSITIONS.items():
        body = _aggregate(source, True) if source else "DELETE FROM account_daily_parts"
        connection.exec_driver_sql(f"""
            CREATE OR REPLACE FUNCTION daily_{op}() RETURNS trigger LANGUAGE plpgsql
            SET search_path FROM CURRENT AS $$
            BEGIN {body}; RETURN NULL; END $$
        """)
        connection.exec_driver_sql(f"DROP TRIGGER IF EXISTS daily_{op} ON cashflow")
        connection.exec_driver_sql(f"""
            CREATE TRIGGER daily_{op} AFTER {op} ON cashflow {refs}
            FOR EACH STATEMENT EXECUTE FUNCTION daily_{op}()
        """)
    connection.exec_driver_sql("DELETE FROM account_daily_parts")
    connection.exec_driver_sql(_aggregate("SELECT 1 AS n, * FROM cashflow", False))


def install_daily(connection):
    """升级时仅覆盖已识别的派生结构，不信任旧副本的触发器状态和累计值。"""
    connection.exec_driver_sql("LOCK TABLE cashflow IN SHARE ROW EXCLUSIVE MODE")
    table = AccountDailyPart.__table__
    if connection.scalar(text("SELECT to_regclass('account_daily_parts') IS NULL")):
        table.create(connection)
        return
    schema = inspect(connection)
    columns = {col["name"]: (str(col["type"]), col["nullable"]) for col in schema.get_columns(table.name)}
    expected = {col.name: (str(col.type.compile(dialect=connection.dialect)), col.nullable) for col in table.c}
    if columns != expected or schema.get_pk_constraint(table.name)["constrained_columns"] != ["id"]:
        raise RuntimeError("账户日额结构异常，停止重建")
    indexes = {idx["name"]: idx for idx in schema.get_indexes(table.name)}
    for index in table.indexes:
        actual = indexes.get(index.name)
        if not actual or actual["column_names"] != [c.name for c in index.columns] or actual["unique"] != index.unique:
            raise RuntimeError(f"账户日额索引异常 {index.name}")
    rebuild_daily(connection)
