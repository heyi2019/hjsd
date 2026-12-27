"""EXPORT-01 主列表导出（/xxx/export.csv）：列配置口径 —— 可见列 + 中文表头 + 自定义列 + 值翻译。

口径：
- 导出列 = 「设置 → 列表字段」该 scope 的可见列（隐藏列不导，actions 等 UI 列不导）；
- 自定义列值从行扩展字段注入，SELECT 选项翻中文；
- 客户联系方式沿用列表原值口径；
- 每次导出写 LIST_EXPORT 审计。
"""

from __future__ import annotations

import csv
import json

import io


from datetime import date

from decimal import Decimal

import openpyxl

import pytest

from sqlalchemy import select

from app.domain.enums import AuditAction

from app.domain.foundation import AuditLog

from app.domain.trade_models.order import Order

from app.domain.trade_models.form_config import OrderFormField

from app.domain.trade_models.deposit_rebate import RebateRecord

from app.domain.users import User



from app.business.orders.exporting.columns import (
    CASHFLOW_EXPORT_COLUMNS,
    ORDER_EVENT_EXPORT_COLUMNS,
    REBATE_EXPORT_COLUMNS,
)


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

def test_orders_export_appends_full_detail_in_the_same_csv_table(seeded_client, headers, seeded_db):
    _seed_order(seeded_db, order_no="HS9803", form_extra={"delivery_note": "已交付"})
    body = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"}).text
    header = _headers(body)
    assert "详情" not in header
    assert "账号密码" not in header
    assert "操作明细" in header
    assert "delivery_note" in body
    assert "HS9803" in body
    visible = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "visible"}).text
    assert "HS9803" in visible
    assert "行类型" not in _headers(visible)
    assert "操作明细" not in _headers(visible)
    assert "delivery_note" not in visible

def test_installments_export_appends_full_detail_in_the_same_csv_table(seeded_client, headers):
    body = seeded_client.get("/api/installments/export.csv", headers=headers).text
    header = _headers(body)
    assert "详情" not in header
    assert "期次明细" in header
    assert "处置记录" in header

def test_orders_full_xlsx_reports_oversized_cell_without_export_audit(seeded_client, headers, seeded_db, monkeypatch):
    from app.settings.lists import xlsx

    _seed_order(seeded_db, order_no="HS9805")
    seeded_db.flush()
    monkeypatch.setattr(xlsx, "EXCEL_CELL_LIMIT", 3)
    response = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full"})
    assert response.status_code == 422
    assert "Excel 单元格长度限制" in response.json()["message"]
    assert not seeded_db.scalars(select(AuditLog).where(AuditLog.action == AuditAction.LIST_EXPORT.value)).all()

def test_orders_export_xlsx_has_five_sheets(seeded_client, headers, seeded_db):
    """xlsx 导出：主订单 + 详情 + 操作/资金/返点三类明细，详情表头三级且一级为真合并。"""
    order = _seed_order(seeded_db, order_no="HS9805", form_extra={"delivery_note": "已交付"})
    seeded_db.add(RebateRecord(
        rebate_no="HS9805-REB01", source_order_id=order.id, rebate_type="BUY",
        amount=Decimal("26.50"), collected_on=date(2026, 1, 2),
        created_by="tester", updated_by="tester",
    ))
    seeded_db.flush()
    response = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full"})
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )

    workbook = openpyxl.load_workbook(io.BytesIO(response.content))
    assert workbook.sheetnames == ["主订单信息", "详情信息", "操作明细", "资金明细", "返点明细"]
    rebate_sheet = workbook["返点明细"]
    rebate_headers = {rebate_sheet.cell(row=1, column=i).value: i for i in range(1, rebate_sheet.max_column + 1)}
    assert rebate_sheet.cell(row=2, column=rebate_headers["订单号"]).value == "HS9805"
    assert rebate_sheet.cell(row=2, column=rebate_headers["返点单号"]).value == "HS9805-REB01"
    assert rebate_sheet.cell(row=2, column=rebate_headers["返点类型"]).value in ("BUY", "买号返点")
    assert Decimal(str(rebate_sheet.cell(row=2, column=rebate_headers["返点金额"]).value)) == Decimal("26.50")

    csv_response = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"})
    assert csv_response.status_code == 200, csv_response.text
    csv_rows = csv.DictReader(io.StringIO(csv_response.content.decode("utf-8-sig")))
    csv_order = next(row for row in csv_rows if row["订单号"] == "HS9805")
    rebate, = json.loads(csv_order["返点明细"])
    assert Decimal(str(rebate["金额"])) == Decimal(str(rebate_sheet.cell(row=2, column=rebate_headers["返点金额"]).value))

    main_sheet = workbook["主订单信息"]
    main_headers = [cell.value for cell in main_sheet[1]]
    assert main_headers[0] == "订单号"
    assert main_sheet.cell(row=2, column=1).value == "HS9805"
    assert main_sheet.cell(row=2, column=main_headers.index("库存编号") + 1).value is None
    assert "操作" not in main_headers

    detail_sheet = workbook["详情信息"]
    # 三级表头：一级板块 / 二级分组（交付信息下分买号·卖号）/ 列名，数据从第 4 行起
    assert detail_sheet.cell(row=1, column=1).value == "订单标识"
    assert detail_sheet.cell(row=2, column=1).value is None
    assert detail_sheet.cell(row=3, column=1).value == "订单号"
    assert detail_sheet.cell(row=4, column=1).value == "HS9805"
    assert detail_sheet.freeze_panes == "B4"
    # 板块单元格被真合并（CSV 做不到的部分）
    merged = {str(cell_range) for cell_range in detail_sheet.merged_cells.ranges}
    assert any(cell_range.startswith("B1:") for cell_range in merged)

@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_orders_full_export_converts_details_in_bounded_batches(seeded_client, headers, seeded_db, monkeypatch, extension):
    from app.business.orders.exporting import references as orders_export

    for index in range(3):
        _seed_order(seeded_db, order_no=f"HS-BATCH-XLSX-{index}")
    actual = orders_export.load_detail_batch
    batch_sizes = []

    def collect_batch(db, orders, user, **kwargs):
        batch_sizes.append(len(orders))
        return actual(db, orders, user, **kwargs)

    monkeypatch.setattr(orders_export, "_DETAIL_BATCH_SIZE", 2, raising=False)
    monkeypatch.setattr(orders_export, "load_detail_batch", collect_batch)
    response = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full"})
    assert response.status_code == 200, response.text
    if extension == "csv":
        order_numbers = {row["订单号"] for row in csv.DictReader(io.StringIO(response.content.decode("utf-8-sig")))}
    else:
        sheet = openpyxl.load_workbook(io.BytesIO(response.content))["详情信息"]
        order_numbers = {sheet.cell(row=index, column=1).value for index in range(4, 7)}
    assert order_numbers == {
        "HS-BATCH-XLSX-0", "HS-BATCH-XLSX-1", "HS-BATCH-XLSX-2",
    }
    assert batch_sizes == [2, 1]

def test_orders_export_xlsx_splits_delivery_into_buy_and_sell_groups(seeded_client, headers, seeded_db):
    """同一订单的买号和卖号交付分别导出，只有卖号资料的订单买号列留空。"""
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from scripts.test_example_seed import seed_example_catalog

    seed_catalog(seeded_db, actor="pytest")
    seed_example_catalog(seeded_db)
    _seed_order(
        seeded_db,
        order_no="HS9806",
        form_extra={"bound_phone": "13800000001", "intermediary_platform": "intermediary_platform_06", "intermediary_platform_other": "星河平台", "delivery_responsible_ids": [1], "sell_bound_phone": "13900000003", "sell_intermediary_platform": "intermediary_platform_02", "sell_delivery_responsible_ids": [2]},
    )
    _seed_order(
        seeded_db,
        order_no="DG9801",
        order_type="DG",
        form_extra={"sell_bound_phone": "13800000002", "sell_intermediary_platform": "intermediary_platform_06", "sell_intermediary_platform_other": "分期平台"},
    )

    response = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full"})
    workbook = openpyxl.load_workbook(io.BytesIO(response.content))
    sheet = workbook["详情信息"]

    # 二级表头（第 2 行）能定位两组
    sub_by_column = {
        index: sheet.cell(row=2, column=index).value
        for index in range(1, sheet.max_column + 1)
    }
    assert "买号交付" in sub_by_column.values()
    assert "卖号交付" in sub_by_column.values()

    labels = {
        index: sheet.cell(row=3, column=index).value
        for index in range(1, sheet.max_column + 1)
    }
    buy_phone_column = next(
        index for index, label in labels.items() if label == "买号交付-换绑手机号"
    )
    sell_phone_column = next(
        index for index, label in labels.items() if label == "卖号交付-换绑手机号"
    )
    assert sub_by_column[buy_phone_column] == "买号交付"
    assert sub_by_column[sell_phone_column] == "卖号交付"
    buy_platform_column = next(index for index, label in labels.items() if label == "买号交付-交易平台")
    sell_platform_column = next(index for index, label in labels.items() if label == "卖号交付-交易平台")

    rows = {
        sheet.cell(row=row, column=1).value: {
            "buy": sheet.cell(row=row, column=buy_phone_column).value,
            "sell": sheet.cell(row=row, column=sell_phone_column).value,
        }
        for row in range(4, sheet.max_row + 1)
    }
    assert rows["HS9806"] == {"buy": "13800000001", "sell": "13900000003"}
    assert rows["DG9801"] == {"buy": None, "sell": "13800000002"}
    platform_rows = {sheet.cell(row=row, column=1).value: (
        sheet.cell(row=row, column=buy_platform_column).value,
        sheet.cell(row=row, column=sell_platform_column).value,
    ) for row in range(4, sheet.max_row + 1)}
    assert platform_rows["HS9806"] == ("其他（星河平台）", "盼之")
    assert platform_rows["DG9801"] == (None, "其他（分期平台）")
    responsible_columns = [next(index for index, label in labels.items() if label == f"{direction}交付-交付操作人") for direction in ("买号", "卖号")]
    first_order_row = next(row for row in range(4, sheet.max_row + 1) if sheet.cell(row=row, column=1).value == "HS9806")
    users = [seeded_db.get(User, user_id) for user_id in (1, 2)]
    assert [sheet.cell(row=first_order_row, column=column).value for column in responsible_columns] == [user.display_name or user.username for user in users]

def test_orders_export_xlsx_splits_detail_json_into_columns(seeded_client, headers, seeded_db):
    """操作 / 资金 / 返点明细拆成独立 sheet 的列，不再塞成单个 JSON 单元格。"""
    _seed_order(seeded_db, order_no="HS9807")

    response = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full"})
    workbook = openpyxl.load_workbook(io.BytesIO(response.content))

    # 详情 sheet 不再承载这三类 JSON 列
    detail_labels = [
        workbook["详情信息"].cell(row=3, column=index).value
        for index in range(1, workbook["详情信息"].max_column + 1)
    ]
    for moved in ("操作明细", "资金明细", "返点明细"):
        assert moved not in detail_labels

    # 期望直接派生自导出列定义，避免源加列后测试停在旧清单而误报。
    expected = {
        "操作明细": [label for _, label, _ in ORDER_EVENT_EXPORT_COLUMNS],
        "资金明细": [label for _, label, _ in CASHFLOW_EXPORT_COLUMNS],
        "返点明细": [label for _, label, _ in REBATE_EXPORT_COLUMNS],
    }
    for title, columns in expected.items():
        sheet = workbook[title]
        header = [sheet.cell(row=1, column=index).value for index in range(1, sheet.max_column + 1)]
        assert header == columns
        # 明细 sheet 单行表头，数据从第 2 行起
        assert sheet.freeze_panes == "B2"

    # 事件号与流水号用于回流去重和来源关联；无导入用途的内部字段仍不输出。
    system_only = {"是否过账", "比例", "portion"}
    for title in ("操作明细", "资金明细"):
        header = {
            workbook[title].cell(row=1, column=index).value
            for index in range(1, workbook[title].max_column + 1)
        }
        assert not (header & system_only), f"{title} 出现系统内部字段：{header & system_only}"


def test_readable_order_workbook_splits_structured_details(seeded_client, headers, seeded_db):
    _seed_order(seeded_db, order_no="HS9876", form_extra={"delivery_note": "交付完成"})
    response = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "readable", "keyword": "HS9876"})
    assert response.status_code == 200
    workbook = openpyxl.load_workbook(io.BytesIO(response.content), data_only=True)
    assert "补充明细" in workbook.sheetnames
    supplement = list(workbook["补充明细"].values)
    assert any("交付完成" in str(row) for row in supplement)
    assert "运营详情(JSON)" not in [cell.value for cell in workbook["操作明细"][1]]
    for sheet in workbook:
        for row in sheet.values:
            for value in row:
                assert not (isinstance(value, str) and (value.startswith('{"') or value in ("{}", "[]", "null")))


def test_export_reuses_ledger_rules_operator_labels_and_pool_names(seeded_db):
    """完整工作簿复用台账分润和员工字典，按流水账户显示名称与编码，无需扫描全部资金账户。"""
    from integration.shared.query_counts import count_selects
    from app.business.orders.exporting.workbook import build_order_workbook
    from app.business.orders.router_outputs.list_payload import order_list_payload
    from app.core.security import DEV_USERS
    from app.domain.foundation import Pool
    from app.finance.rebates.rebate_create import create_rebate

    order = _seed_order(seeded_db, order_no="DG9978", order_type="DG")
    admin = DEV_USERS["admin"]
    first = seeded_db.get(User, 1)
    first.display_name = seeded_db.get(User, 2).display_name = "同名员工"
    pool = seeded_db.get(Pool, 1)
    create_rebate(seeded_db, source_order_id=order.id, amount="25", collected_on=order.trade_date,
                  actor="pytest", pool_id=pool.id, rebate_type="SELL", operator_user_ids=[1])
    rows = order_list_payload(seeded_db, [order], user=admin)
    with count_selects(seeded_db) as queries:
        content, _ = build_order_workbook(seeded_db, [order], rows, admin, "full")
    workbook = openpyxl.load_workbook(io.BytesIO(content))
    headings, values = list(workbook["资金明细"].values)
    flow = dict(zip(headings, values, strict=True))
    assert (flow["资金账户"], flow["资金账户编码"]) == (pool.name, pool.code)
    assert flow["操作人"] == f"同名员工（{first.username}）"
    assert "分润规则" in next(workbook["主订单信息"].values)
    reads = [sum(n for (sql, _), n in queries.items() if sql.startswith(prefix))
             for prefix in ("SELECT users.id,", "SELECT profit_allocation_rules.", "SELECT pools.id,")]
    assert reads == [1, 0, 1]
