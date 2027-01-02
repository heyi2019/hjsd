"""在隔离副本补修已标记 0024 的旧微博键、11 项配置、六条冗余索引及账户日额。"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import re
from runpy import run_path

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

REVISION = Path(__file__).resolve().parents[2] / "alembic/squashed_versions/0024_order_operators.py"
DICTIONARIES = ("ALLOCATION_TYPE", "INSTALLMENT_CONTRACT_TYPE", "PROFIT_ROLE", "REPORT_NAME", "ROUTE_PORTION")


def repair(connection) -> None:
    """由调用方管理事务。只处理报告列出的范围，不改版本号。"""
    if not connection.in_transaction():
        raise RuntimeError("补修需要显式事务")
    connection.execute(text("SET LOCAL lock_timeout='5s'"))
    connection.execute(text("LOCK TABLE alembic_version IN SHARE ROW EXCLUSIVE MODE"))
    if connection.scalars(text("SELECT version_num FROM alembic_version")).all() != ["0024"]:
        raise RuntimeError("仅支持已处于 0024 的副本")
    migration = run_path(str(REVISION))
    with Operations.context(MigrationContext.configure(connection)):
        migration["_install_daily"]()
        migration["_repair_weibo_keys"]()
        migration["_drop_duplicate_indexes"]()
        connection.execute(text("LOCK TABLE option_sets, order_form_fields, document_sequences IN SHARE ROW EXCLUSIVE MODE"))
        migration["_retire_dictionaries"](DICTIONARIES)
        connection.execute(text("""DELETE FROM order_form_fields WHERE NOT is_custom AND (
            (order_type_code='FUNDLOCK' AND field_key IN ('period','note'))
            OR (order_type_code='INSTRESALE' AND field_key IN ('resale_order_id','occurred_on','note'))
            OR (order_type_code='REBATE' AND field_key IN ('source_order_id','rebate_type','base_amount','rate','collected_on'))
        )"""))
        connection.execute(text("""DELETE FROM document_sequences
            WHERE sequence_key IN ('ATTACHMENT','IMPORT','QUALITY_ISSUE') AND current_value=0"""))
        if connection.scalar(text("""SELECT EXISTS (SELECT FROM document_sequences
            WHERE sequence_key IN ('ATTACHMENT','IMPORT','QUALITY_ISSUE'))""")):
            raise RuntimeError("退役计数器与本次基线不符，请核对")


def drill_url(raw: str):
    url = make_url(raw)
    if (url.drivername != "postgresql+psycopg" or url.host != "127.0.0.1" or not url.port
            or url.query or not re.fullmatch(r"heijin_0024_drill_[0-9a-f]{24}", url.database or "")):
        raise RuntimeError("只允许指定名称的本机 0024 隔离演练库")
    return url


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", required=True)
    parser.parse_args()
    url = drill_url(os.environ["ERP_0024_DRILL_URL"])
    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            if connection.scalar(text("SELECT current_database()")) != url.database:
                raise RuntimeError("实际连接与目标库不符")
            repair(connection)
    finally:
        engine.dispose()
    print("隔离副本 0024 补修完成")


if __name__ == "__main__":
    main()
