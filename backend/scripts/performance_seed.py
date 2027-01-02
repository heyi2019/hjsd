"""为本次巡检独占的空库建立合成数据，不读取开发库。"""
import os
from datetime import date, datetime, timedelta

from sqlalchemy import create_engine, insert
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from scripts.e2e_db import Base, reset


def seed_notification(session):
    from app.domain.enums import SequenceKey
    from app.domain.notifications import Notification
    from app.shared.numbering import allocate_number

    session.add(Notification(
        notification_no=allocate_number(session, SequenceKey.NOTIFICATION),
        recipient_user_id=1, notification_type="SYSTEM", title="巡检", message="隔离样本",
        entity_type="order", entity_id="HS0001", created_by="seeduser1", updated_by="seeduser1",
    ))


def populate(conn, today):
    def put(name, rows):
        table = Base.metadata.tables[name]
        for start in range(0, len(rows), 500):
            conn.execute(insert(table).returning(table.c.id), rows[start:start + 500]).all()

    put("customers", [dict(id=i, customer_no=f"KH{i:05}", display_name=f"样本{i}",
                           owner_id=1, source="customer_source_02") for i in range(1, 3001)])
    stocks, orders, roles, events, flows = [], [], [], [], []
    contracts, periods, allocations = [], [], []
    for i in range(1, 10001):
        sold = i % 5 != 0
        hs = i <= 8000
        kind = "HS" if hs else "TH"
        day = today - timedelta(days=(i * 37) % 78)
        buy = day - timedelta(days=2)
        uid = 1 + i % 7
        stocks.append(dict(id=i, game_type="game_01", business_mode="SELF",
                           inventory_type="RECOVERY" if hs else "TRANSFER", stock_no=f"KU_{i:05}",
                           game_account=f"demo{i}", status="SOLD" if sold else "WAITING",
                           inventory_status="OUT_OF_STOCK" if sold else "IN_STOCK",
                           inventory_entry_at=datetime.combine(buy, datetime.min.time()), buy_date=buy, cost_amount=100))
        orders.append(dict(id=i, order_no=kind + str(i if hs else i - 8000).zfill(4), order_type=kind,
                           trade_date=buy, account_id=i, status="COMPLETED" if sold else "ACTIVE",
                           form_extra={"business_responsible_ids": [uid]}, profit_rule_id=2))
        roles.append(dict(order_id=i, customer_id=1 + i % 3000, role="SELLER" if hs else "BUYER"))
        for sale in range(1 + int(sold)):
            n = len(events) + 1
            action, amount, occurred = ("SELL", 150, day) if sale else ("BUY", 100, buy)
            no = f"EV{n:06}"
            events.append(dict(id=n, event_no=no, order_id=i, event_type=action, occurred_on=occurred,
                               amount=amount, pool_id=1, is_posted=True, operator_user_ids=[uid],
                               posted_at=datetime.combine(occurred, datetime.min.time())))
            flows.append(dict(flow_no=("SR" if sale else "ZC") + str(n).zfill(5), pool_id=1,
                              occurred_on=occurred, ledger_type="BUSINESS", direction="IN" if sale else "OUT",
                              accounting_attribute=("SELF_" if hs else "TH_") + ("REVENUE" if sale else "DIRECT_COST"),
                              amount=amount, source_type="ORDER_EVENT", source_id=no, order_id=i, category=action))
        if sold and hs:
            j = len(contracts) + 1
            code = f"FQ{j:05}"
            contracts.append(dict(id=j, inst_no=code, order_id=i, contract_type="STOCK_SALE", principal=150,
                                  periods=6, per_period=25, paid_amount=25, first_due_on=day,
                                  status="ACTIVE", created_by="admin"))
            for t in range(6):
                periods.append(dict(installment_id=j, period_no=t + 1, due_on=day + timedelta(days=30 * t),
                                    due_amount=25, received_amount=0 if t else 25, received_on=None if t else day,
                                    status="PENDING" if t else "PAID"))
            flows[-1].update(amount=25, source_type="INSTALLMENT", source_id=code, category="INSTALLMENT_PAYMENT")
        elif sold:
            for user, role, category, rate in [(None, "OWNER", "COMPANY", 40), (uid, "SALES", "SELL", 60)]:
                allocations.append(dict(order_id=i, user_id=user, role=role, allocation_type=category,
                                        allocation_rate=rate, allocation_amount=rate // 2))
    for name, rows in (("stocks", stocks), ("orders", orders), ("order_customer_roles", roles),
                       ("order_events", events), ("cashflow", flows), ("order_profit_allocations", allocations),
                       ("installments", contracts), ("installment_schedules", periods)):
        put(name, rows)
    with Session(bind=conn) as session, session.begin():
        seed_notification(session)
    conn.exec_driver_sql("ANALYZE")


if __name__ == "__main__":
    url = make_url(os.environ["DATABASE_URL"])
    if (url.database != "heijin_perf_e2e" or url.host != "127.0.0.1" or url.query
            or str(url.port) != os.environ["ERP_PERF_PORT"] or os.environ["E2E_DATABASE_URL"] != os.environ["DATABASE_URL"]):
        raise SystemExit("仅允许门禁临时库")
    engine = create_engine(url)
    with engine.connect() as connection:
        if connection.exec_driver_sql("select count(*) from pg_tables where schemaname='public'").scalar():
            raise SystemExit("巡检库必须为空")
    reset(reset_only=True, keep=True)
    with engine.begin() as connection:
        populate(connection, date.today())
