"""EXPORT-01 主列表导出（/xxx/export.csv）：列配置口径 —— 可见列 + 中文表头 + 自定义列 + 值翻译。

口径：
- 导出列 = 「设置 → 列表字段」该 scope 的可见列（隐藏列不导，actions 等 UI 列不导）；
- 自定义列值从行扩展字段注入，SELECT 选项翻中文；
- 客户联系方式沿用列表原值口径；
- 每次导出写 LIST_EXPORT 审计。
"""
from __future__ import annotations

import csv
import io
import json
from datetime import date
from decimal import Decimal

import openpyxl
import pytest
from sqlalchemy import event as sqlalchemy_event, select

from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.trade_models.order import Order
from app.domain.trade_models.form_config import OrderFormField
from app.settings.lists.export import build_list_csv
from app.settings.lists.export_values import detail_json
from app.business.orders.exporting.fields import (
    _delivery_export_fields,
    _event_platform,
    _order_detail_export_fields,
)


def test_detail_export_keeps_text_that_matches_another_fields_code():
    labels = {"business_mode": {"SELF": "自营"}, "custom_choice": {"SELF": "选项"}}
    result = json.loads(detail_json({
        "note": "SELF", "custom_choice": "SELF", "event_type": "SELL",
        "delivery_direction": "BUY", "unknown_field": ["SELF"],
    }, labels))
    assert result == {"备注": "SELF", "custom_choice": "选项", "动作": "售出", "交付方向": "买号", "unknown_field": ["SELF"]}


def test_delivery_export_translates_stable_dictionary_codes():
    labels = {
        "intermediary_platform": {"intermediary_platform_01": "其他"},
        "intermediary_platform_behavior": {"intermediary_platform_01": "OTHER"},
        "intermediary_type": {"intermediary_type_01": "包赔"},
        "compensation_type": {"compensation_type_01": "首保"},
    }
    fields = _delivery_export_fields({}, labels, {
        "intermediary_platform": "intermediary_platform_01", "intermediary_platform_other": "某平台",
        "intermediary_type": "intermediary_type_01", "compensation_type": "compensation_type_01",
    })
    assert fields["detail_buy_delivery_platform"] == "其他（某平台）"
    assert fields["detail_buy_delivery_type"] == "包赔"
    assert fields["detail_buy_delivery_compensation"] == "首保"


















def _seed_select_field(db, *, field_key: str = "trade_role") -> OrderFormField:
    row = OrderFormField(
        order_type_code="CUSTOMER",
        field_key=field_key,
        label="交易角色",
        field_type="SELECT",
        options=[{"value": "BUYER", "label": "买家"}, {"value": "SELLER", "label": "卖家"}],
        flow_direction=None,
        required=False,
        required_when=None,
        is_active=True,
        sort_order=0,
        locked=False,
        is_custom=True,
        section="EXTRA",
        created_by="tester",
        updated_by="tester",
    )
    db.add(row)
    db.flush()
    return row


def _seed_order(
    db,
    *,
    order_no: str = "HS9901",
    form_extra: dict | None = None,
    order_type: str = "HS",
) -> Order:
    order = Order(
        order_no=order_no,
        order_type=order_type,
        trade_date=date(2026, 1, 1),
        form_extra=form_extra,
        created_by="tester",
        updated_by="tester",
    )
    db.add(order)
    db.flush()
    return order


def _headers(text: str) -> list[str]:
    # 导出带 UTF-8 BOM，表头首列实际是 "\ufeff行类型"；CSV 恒为单行表头
    return text.splitlines()[0].lstrip("\ufeff").split(",")


def test_orders_export_uses_chinese_visible_columns(seeded_client, headers, seeded_db):
    _seed_order(seeded_db, order_no="HS9801")
    response = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"})
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/csv")
    body = response.text
    assert body.startswith("\ufeff")  # BOM
    header = _headers(body)
    assert header[0] == "行类型"
    assert "订单号" in header
    assert "游戏/产品类型" in header
    assert "操作" not in header  # UI 列不导出
    assert "HS9801" in body  # 明细行带订单号
    template = '[{"key":"account_game_type","label":"产品"},{"key":"order_no","label":"单据号"}]'
    def export(raw, mode="visible"):
        return seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": mode, "column_template": raw})
    custom = export(template)
    assert custom.status_code == 200 and _headers(custom.text) == ["产品", "单据号"]
    assert "HS9801" in custom.text
    assert export(template, "full").status_code == 422
    for invalid in ('[]', '[{"key":"actions"}]', '[{"key":"order_no","label":"=BAD"}]',
                    '[{"key":"order_no"},{"key":"order_no"}]'):
        assert export(invalid).status_code == 422


@pytest.mark.parametrize("descending", [True, False])
@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_orders_export_follows_ledger_sort(seeded_client, headers, seeded_db, descending, extension):
    first = _seed_order(seeded_db, order_no="HS-SORT-1")
    second = _seed_order(seeded_db, order_no="HS-SORT-2")
    third = _seed_order(seeded_db, order_no="HS-SORT-3")
    first.trade_date, second.trade_date, third.trade_date = date(2026, 12, 1), date(2026, 1, 1), date(2026, 6, 1)
    seeded_db.flush()
    params = {"sort_desc": str(descending).lower()}
    listing = seeded_client.get("/api/orders", params=params, headers=headers)
    expected = [item["order_no"] for item in listing.json()["items"]]
    response = seeded_client.get(f"/api/orders/export.{extension}", params={"mode": "full", **params}, headers=headers)
    assert response.status_code == 200
    if extension == "csv":
        rows = csv.DictReader(io.StringIO(response.text.lstrip("\ufeff")))
        assert [row["订单号"] for row in rows] == expected
    else:
        workbook = openpyxl.load_workbook(io.BytesIO(response.content), read_only=True)
        for title in ("主订单信息", "详情信息"):
            actual = [value for row in workbook[title].values for value in row if value in expected]
            assert actual == expected


@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_orders_export_batches_detail_queries(seeded_client, headers, seeded_db, extension):
    from app.domain.trade_models.deposit_rebate import RebateRecord

    def seed_with_rebate(index: int) -> None:
        order = _seed_order(seeded_db, order_no=f"HS-BATCH-{index}")
        seeded_db.add(RebateRecord(rebate_no=f"RB-BATCH-{index}", source_order_id=order.id,
                                   rebate_type="BUY", amount=Decimal("10"), collected_on=date(2026, 1, 1),
                                   created_by="pytest", updated_by="pytest"))
        seeded_db.flush()

    seed_with_rebate(0)
    statements = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select") and any(f"from {name}" in sql for name in ("order_events", "cashflow", "rebate_records", "installments", "attachments", "audit_logs")):
            statements.append(sql)

    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        first = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full"})
        assert first.status_code == 200, first.text
        first_count = len(statements)
        statements.clear()
        for i in range(1, 5):
            seed_with_rebate(i)
        response = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full"})
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert response.status_code == 200, response.text
    if extension == "csv":
        assert all(f"HS-BATCH-{i}" in response.text for i in range(5))
    else:
        values = list(openpyxl.load_workbook(io.BytesIO(response.content), read_only=True).worksheets[0].values)
        assert all(any(f"HS-BATCH-{i}" in row for row in values) for i in range(5))
    assert len(statements) <= first_count + 1


def test_orders_export_mine_only_includes_my_orders(seeded_client, headers, seeded_db):
    """「我的订单」视图导出必须走 mine 过滤，不能借导出绕过视图拿全量。

    headers = X-Dev-User: admin → id=1；入库操作人是本人，另一单的入库操作人是他人。
    """
    mine = _seed_order(seeded_db, order_no="HSMINE01", form_extra={"business_responsible_ids": [1]})
    mine.account_snapshot = {"game_type": "王者荣耀"}
    _seed_order(seeded_db, order_no="HSFOREIGN01", form_extra={"business_responsible_ids": [2]})
    other_game = _seed_order(seeded_db, order_no="HSMINE02", form_extra={"business_responsible_ids": [1]})
    other_game.account_snapshot = {"game_type": "原神"}
    seeded_db.flush()

    full = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"}).text
    assert "HSMINE01" in full
    assert "HSFOREIGN01" in full  # 不带 mine 仍是全量

    scoped = seeded_client.get(
        "/api/orders/export.csv", headers=headers, params={"mode": "full", **{"mine": True}}
    ).text
    assert "HSMINE01" in scoped
    assert "HSFOREIGN01" not in scoped

    # XLSX 与 CSV 同口径
    xlsx = seeded_client.get(
        "/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"mine": True}}
    )
    assert xlsx.status_code == 200
    workbook = openpyxl.load_workbook(io.BytesIO(xlsx.content))
    cells = [
        str(cell.value)
        for row in workbook.worksheets[0].iter_rows()
        for cell in row
        if cell.value is not None
    ]
    assert "HSMINE01" in cells
    assert "HSFOREIGN01" not in cells

    filters = {
        "mine": True, "status": "IN_PROGRESS", "trade_date_from": "2026-01-01",
        "trade_date_to": "2026-01-01", "game_type": "王者荣耀", "inventory_operator_ids": [1],
    }
    filtered_csv = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **filters})
    assert filtered_csv.status_code == 200, filtered_csv.text
    assert "HSMINE01" in filtered_csv.text
    assert "HSMINE02" not in filtered_csv.text
    assert "HSFOREIGN01" not in filtered_csv.text
    filtered_xlsx = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **filters})
    assert filtered_xlsx.status_code == 200
    workbook = openpyxl.load_workbook(io.BytesIO(filtered_xlsx.content))
    cells = [str(cell.value) for row in workbook.worksheets[0].iter_rows() for cell in row if cell.value is not None]
    assert "HSMINE01" in cells
    assert "HSMINE02" not in cells
    assert "HSFOREIGN01" not in cells


def test_orders_export_keeps_single_row_header(seeded_client, headers, seeded_db):
    """CSV 必须单行表头：导入解析以首个非空行为表头，多行表头会让回流导入错位。"""
    _seed_order(seeded_db, order_no="HS9804")
    body = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"}).text
    first = body.splitlines()[0].lstrip("\ufeff").split(",")

    assert first[0] == "行类型"
    assert "订单号" in first
    row = next(csv.DictReader(io.StringIO(body.lstrip("\ufeff"))))
    assert row["订单状态"] == "进行中"
    workbook = openpyxl.load_workbook(io.BytesIO(seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full"}).content), data_only=True)
    sheet_rows = list(workbook["主订单信息"].values)
    assert sheet_rows[1][sheet_rows[0].index("订单状态")] == "进行中"
    for report in ("monthly-pnl", "order-profit"):
        report_export = seeded_client.get(f"/api/reports/{report}/export.csv", headers=headers)
        assert report_export.status_code == 200
        assert "其中：返点" in _headers(report_export.text)
    assert "台账信息" not in first  # 不存在分组行
    assert body.splitlines()[1].startswith("明细")  # 第二行即数据




def test_order_detail_export_does_not_include_account_password():
    fields = _order_detail_export_fields(
        {"account_snapshot": {"game_password": "secret-password"}},
        {},
    )

    assert "detail_account_password" not in fields
    assert "secret-password" not in str(fields)




def test_orders_export_respects_hidden_column(seeded_client, headers, seeded_db):
    columns = next(
        scope
        for scope in seeded_client.get("/api/list-columns", headers=headers).json()
        if scope["code"] == "LEDGER"
    )["columns"]
    items = [
        {
            "column_key": column["key"],
            "is_visible": column["key"] != "status",
            "sort_order": index * 10,
        }
        for index, column in enumerate(columns)
    ]
    assert seeded_client.put(
        "/api/list-columns/LEDGER", json={"items": items}, headers=headers
    ).status_code == 200

    body = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"}).text
    header = _headers(body)
    assert "状态" not in header
    assert "订单号" in header  # 其余可见列仍在

    seeded_client.delete("/api/list-columns/LEDGER", headers=headers)


def test_orders_export_includes_custom_column_with_translated_value(
    seeded_client, headers, seeded_db
):
    _seed_select_field(seeded_db)
    _seed_order(seeded_db, order_no="HS9802", form_extra={"trade_role": "BUYER"})
    assert seeded_client.post(
        "/api/list-columns/LEDGER/custom",
        json={"source_scope": "CUSTOMER", "field_key": "trade_role", "label": "交易角色"},
        headers=headers,
    ).status_code == 200

    body = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"}).text
    header = _headers(body)
    assert "交易角色" in header
    assert "买家" in body  # SELECT 码值翻译成中文
    assert "BUYER" not in body.replace("trade_role", "")  # 原码不出现（除字段键外）








def test_order_detail_export_can_skip_json_present_on_separate_sheets():
    detail = {"events": [{"event_no": "EV1"}], "cashflows": [{"flow_no": "SR1"}],
              "rebates": [{"rebate_no": "RB1"}], "note": "备注"}
    csv_fields = _order_detail_export_fields(detail, {})
    xlsx_fields = _order_detail_export_fields(detail, {}, include_separate_details=False)
    assert all(csv_fields[key] for key in ("detail_events", "detail_cashflows", "detail_rebates"))
    assert not {"detail_events", "detail_cashflows", "detail_rebates"} & xlsx_fields.keys()
    assert xlsx_fields["detail_order_note"] == "备注"






def test_event_platform_follows_unlist_scope():
    """操作明细「平台」列是寄售平台口径：普通事件记「-」，下架事件按下架方式区分系统/平台。

    账号自身平台概念已删除；寄售平台缺数据时记「-」，与库存执行明细同口径。
    """
    plain = {"event_type": "BUY"}
    assert _event_platform(plain, {}) == "-"

    canceled_system = {"event_type": "CANCEL"}
    assert (
        _event_platform(canceled_system, {"form_extra": {"platform_unlist_scope": "SYSTEM"}})
        == "本系统"
    )

    canceled_platform = {"event_type": "CANCEL"}
    detail = {"form_extra": {"platform_unlist_scope": "PLATFORM", "consignment_platforms": ["交易猫"]}}
    assert _event_platform(canceled_platform, detail) == "交易猫"

    # 平台下架但没填寄售平台时记「-」，不留空
    assert _event_platform(canceled_platform, {"form_extra": {}}) == "-"











def test_export_writes_list_export_audit(seeded_client, headers, seeded_db):
    seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"})
    actions = [
        row.action
        for row in seeded_db.scalars(
            select(AuditLog).where(AuditLog.entity_type == "list_export")
        ).all()
    ]
    assert AuditAction.LIST_EXPORT.value in actions


# 主列表导出上限与截断口径

def test_build_list_csv_does_not_truncate_rows(seeded_db):
    rows = [{"row_type": "明细", "title": f"第{i}行"} for i in range(10001)]
    csv_text, meta = build_list_csv(seeded_db, "CUSTOMER", rows)
    assert meta["row_count"] == 10001
    assert meta["truncated"] is False
    assert len([line for line in csv_text.splitlines() if line.strip()]) - 1 == 10001

def test_build_list_csv_under_limit_not_truncated(seeded_db):
    rows = [{"row_type": "明细", "title": "甲"}, {"row_type": "明细", "title": "乙"}]
    _csv_text, meta = build_list_csv(seeded_db, "CUSTOMER", rows)
    assert meta["row_count"] == 2
    assert meta["truncated"] is False

def test_order_exports_have_no_total_limit(seeded_client, headers, monkeypatch):
    from app.business.orders.querying.queries import list_orders
    seen = []
    def spy(db, **kwargs):
        seen.append(kwargs.get("limit"))
        return list_orders(db, **kwargs)
    monkeypatch.setattr("app.business.orders.exporting.router.orders_list_orders", spy)
    for suffix in ("csv", "xlsx"):
        response = seeded_client.get(f"/api/orders/export.{suffix}", headers=headers, params={"mode": "full"})
        assert response.status_code == 200, response.text
    assert seen == [None, None]


def test_order_list_and_exports_forward_the_same_filters(seeded_client, headers, monkeypatch):
    from app.business.orders.querying.queries import list_orders

    seen = []
    def spy(db, **kwargs):
        seen.append({key: value for key, value in kwargs.items() if key not in {"user", "limit", "offset"}})
        return list_orders(db, **kwargs)
    monkeypatch.setattr("app.business.orders.exporting.router.orders_list_orders", spy)
    monkeypatch.setattr("app.business.orders.routers.orders_router.orders_list_orders", spy)
    params = {
        "order_type": "HS", "status": "ACTIVE", "trade_date_from": "2026-01-01",
        "trade_date_to": "2026-12-31", "owner_id": 1, "pool_id": 1,
        "keyword": "example", "business_mode": "SELF", "game_type": "game_01",
        "account_status": "WAITING", "inventory_operator_ids": [1, 2],
        "sale_operator_ids": [2, 3], "sort_desc": False, "mine": True,
    }
    for path in ("/api/orders", "/api/orders/export.csv", "/api/orders/export.xlsx"):
        response = seeded_client.get(path, headers=headers, params={"mode": "full", **params})
        assert response.status_code == 200, response.text
    assert len(seen) == 3
    assert seen[0] == seen[1] == seen[2]
    assert seen[0]["inventory_operator_ids"] == [1, 2]
    assert seen[0]["sale_operator_ids"] == [2, 3]







@pytest.mark.parametrize("business_date", ["2026-01-02", "2026-01-01 12:30:00", "2026-01-01T00:00:00"])
def test_import_existing_order_rejects_changed_business_date(seeded_client, headers, seeded_db, business_date):
    from app.business.orders.creation.create import create_order

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 1, 1), actor="pytest")
    seeded_db.commit()
    content = f"订单号,业务日期,业务类型\n{order.order_no},{business_date},代挂\n".encode()
    response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 200
    assert "业务日期与系统当前值不一致" in " ".join(response.json()["rows"][0]["errors"])
