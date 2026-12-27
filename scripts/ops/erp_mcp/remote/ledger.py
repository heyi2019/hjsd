"""远程 MCP 的固定字段目录与只读分页查询。"""
import json
from datetime import timedelta
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

FIELDS = {k: v.split() for k, v in json.loads(Path(__file__).with_name("fields.json").read_text()).items()}
IDENT = sql.Identifier


def connect():
    return psycopg.connect(host="db", dbname="heijin_erp", user="erp_mcp_reader",
                           password=Path("/run/erp/password").read_text().strip(),
                           application_name="erp-mcp", connect_timeout=4, row_factory=dict_row,
                           options="-c default_transaction_read_only=on -c statement_timeout=3500 "
                                   "-c timezone=Asia/Shanghai -c search_path=pg_catalog")


def read_page(dataset, filters, date_field, start, end, limit, offset, include_history):
    if dataset not in FIELDS:
        raise ValueError("请先通过 erp_catalog 选择数据集")
    fields = FIELDS[dataset]
    if len(filters) > 10 or not set(filters).issubset(fields):
        raise ValueError("只允许按目录中的字段筛选，最多 10 项")
    conditions, values = [], []
    for key, value in filters.items():
        if len(str(value)) > 128:
            raise ValueError("筛选值过长")
        conditions.append(sql.SQL("{}::text = %s").format(IDENT(key)))
        values.append(str(value))
    if start or end:
        if date_field not in fields or not date_field.endswith(("_at", "_on", "_date", "_from")):
            raise ValueError("请指定目录中的日期字段")
        if start and end and start > end:
            raise ValueError("起始日期不能晚于结束日期")
        if start:
            conditions.append(sql.SQL("{} >= %s").format(IDENT(date_field)))
            values.append(start)
        if end:
            conditions.append(sql.SQL("{} < %s").format(IDENT(date_field)))
            values.append(end + timedelta(days=1))
    if not include_history:
        for key in ("deleted_at", "voided_at"):
            if key in fields:
                conditions.append(sql.SQL("{} IS NULL").format(IDENT(key)))
    where = sql.SQL(" AND ").join(conditions) if conditions else sql.SQL("TRUE")
    sort_key = next(k for k in ("id", "row_id", "code") if k in fields)
    table = IDENT("public", dataset)
    count = sql.SQL("SELECT count(*) AS total FROM {} WHERE {}").format(table, where)
    page = sql.SQL("SELECT {} FROM {} WHERE {} ORDER BY {} DESC LIMIT %s OFFSET %s").format(
        sql.SQL(",").join(map(IDENT, fields)), table, where, IDENT(sort_key))
    try:
        with connect() as db:
            db.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            total = db.execute(count, values).fetchone()["total"]
            rows = db.execute(page, [*values, limit, offset]).fetchall()
    except psycopg.Error:
        raise RuntimeError("查询不可用或超时，请缩小范围后重试") from None
    payload = json.dumps(rows, ensure_ascii=False, default=str)
    if len(payload.encode()) > 90000:
        raise ValueError("返回内容过大，请减少每页条数")
    return dict(dataset=dataset, total=total, offset=offset, items=json.loads(payload))
