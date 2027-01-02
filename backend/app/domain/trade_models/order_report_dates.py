"""已售及分期订单的报表日期；取消单仍按完整的退出库存记录即时核算。"""
from datetime import date

from sqlalchemy import ForeignKey, Index, event, text
from sqlalchemy.orm import Mapped, mapped_column

from app.domain.base import Base, TeamOwnershipMixin
from app.domain.enums import SALE_RETURN_ORDER_TYPES
from .account import Account
from .installment import Installment
from .order import Order, OrderEvent


class OrderReportDate(Base, TeamOwnershipMixin):
    __tablename__ = "order_report_dates"

    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"), primary_key=True)
    profit_day: Mapped[date | None]
    allocation_day: Mapped[date | None]
    # 旧数据有跨工作室子记录时，绑定工作室的查询必须重新按可见记录核算。
    mixed_scope: Mapped[bool]
    __table_args__ = (Index("ix_order_report_profit_day", "profit_day", "order_id"),
                      Index("ix_order_report_allocation_day", "allocation_day", "order_id"))


_table = OrderReportDate.__table__
_sources = {"orders": "id", "stocks": "id", "installments": "order_id", "order_events": "order_id"}
for model in (Account, Installment, OrderEvent):
    _table.add_is_dependent_on(model.__table__)

# 来源表的主键、工作室及所有归期输入均可能在历史更正、完整导入中改变。
def _changed(source, transition):
    if source == "stocks":
        return f"SELECT o.id FROM orders o JOIN {transition} t ON o.account_id=t.id"
    condition = " WHERE event_type='SELL' AND is_posted" if source == "order_events" else ""
    return f"SELECT {_sources[source]} AS id FROM {transition}{condition}"


def _install(table, conn, **kw):
    kinds = ",".join(f"'{value}'" for value in sorted(SALE_RETURN_ORDER_TYPES))
    conn.exec_driver_sql(f"""
        CREATE OR REPLACE FUNCTION refresh_order_report_dates(ids integer[]) RETURNS void
        LANGUAGE plpgsql AS $$
        BEGIN
          IF cardinality(ids)=0 THEN RETURN; END IF;
          PERFORM id FROM orders WHERE ids IS NULL OR id=ANY(ids) ORDER BY id FOR NO KEY UPDATE;
          DELETE FROM order_report_dates r USING orders o WHERE r.order_id=o.id
            AND (ids IS NULL OR o.id=ANY(ids)) AND o.status NOT IN ('COMPLETED','INSTALLMENT');
          INSERT INTO order_report_dates(order_id,team_id,profit_day,allocation_day,mixed_scope)
          SELECT o.id,o.team_id,
            CASE WHEN NOT coalesce(c.unfinished,false)
                 AND (o.status<>'INSTALLMENT' OR c.active)
                 AND (o.order_type<>'DG' OR a.id IS NULL OR a.status='SOLD') THEN sale.day END,
            sale.day, coalesce(a.team_id IS DISTINCT FROM o.team_id AND a.id IS NOT NULL,false)
              OR coalesce(c.mixed,false) OR EXISTS(SELECT FROM order_events e WHERE e.order_id=o.id
                AND e.event_type='SELL' AND e.is_posted AND e.team_id IS DISTINCT FROM o.team_id)
          FROM orders o LEFT JOIN stocks a ON a.id=o.account_id
          LEFT JOIN LATERAL (SELECT e.occurred_on AS day FROM order_events e
             WHERE e.order_id=o.id AND e.event_type='SELL' AND e.is_posted
             ORDER BY CASE WHEN o.order_type IN ({kinds}) THEN e.id END DESC NULLS LAST,
                      e.occurred_on DESC,e.id DESC LIMIT 1) sale ON true
          LEFT JOIN LATERAL (SELECT bool_or(i.status<>'CANCELLED') active,
             bool_or(i.status NOT IN ('CANCELLED','CLOSED','SETTLED','DELIVERED')) unfinished,
             bool_or(i.team_id IS DISTINCT FROM o.team_id) mixed
             FROM installments i WHERE i.order_id=o.id) c ON true
          WHERE (ids IS NULL OR o.id=ANY(ids)) AND o.status IN ('COMPLETED','INSTALLMENT')
          ON CONFLICT(order_id) DO UPDATE SET team_id=excluded.team_id, profit_day=excluded.profit_day,
            allocation_day=excluded.allocation_day,mixed_scope=excluded.mixed_scope
          WHERE (order_report_dates.team_id, order_report_dates.profit_day, order_report_dates.allocation_day,
                 order_report_dates.mixed_scope) IS DISTINCT FROM
                (excluded.team_id, excluded.profit_day, excluded.allocation_day, excluded.mixed_scope);
        END $$""")
    for source in _sources:
        for op, refs in (("insert", ["new"]), ("delete", ["old"]), ("update", ["old", "new"]), ("truncate", [])):
            name = f"report_date_{source}_{op}"
            tables = " ".join(f"{r.upper()} TABLE AS {r}_rows" for r in refs)
            targets = " UNION ".join(_changed(source, r + "_rows") for r in refs)
            argument = f"ARRAY(SELECT DISTINCT id FROM ({targets}) changed WHERE id IS NOT NULL ORDER BY id)" if refs else "NULL"
            conn.exec_driver_sql(f"""CREATE OR REPLACE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN PERFORM refresh_order_report_dates({argument}); RETURN NULL; END $$""")
            conn.exec_driver_sql(f"DROP TRIGGER IF EXISTS {name} ON {source}")
            referencing = "REFERENCING " + tables if refs else ""
            conn.exec_driver_sql(f"CREATE TRIGGER {name} AFTER {op} ON {source} {referencing} "
                                 f"FOR EACH STATEMENT EXECUTE FUNCTION {name}()")
    conn.exec_driver_sql("SELECT refresh_order_report_dates(NULL)")


event.listen(_table, "after_create", _install)


def install_order_report_dates(conn):
    conn.exec_driver_sql("LOCK TABLE orders, stocks, installments, order_events IN SHARE ROW EXCLUSIVE MODE")
    if conn.dialect.has_table(conn, _table.name):
        _install(_table, conn)
    else:
        _table.create(conn)


def report_dates_ready(session):
    # 先校验旧库和维护期间的触发器，禁用或缺失时沿用明细。
    names = [(source, f"report_date_{source}_{op}") for source in _sources
             for op in ("insert", "delete", "update", "truncate")]
    pairs = ",".join(f"(to_regclass('{s}'),'{n}')" for s, n in names)
    return session.scalar(text(f"""SELECT to_regclass('order_report_dates') IS NOT NULL AND
        (SELECT count(*)=16 FROM pg_trigger WHERE tgenabled IN ('O','A')
        AND (tgrelid,tgname) IN ({pairs}))"""))
