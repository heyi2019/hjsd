"""ORDERIMPORT-01 订单导入模板与文件解析。"""
from __future__ import annotations

from io import BytesIO
from zipfile import ZipFile
import pytest
from openpyxl import Workbook
from openpyxl import load_workbook
from app.business.orders.importing.parsing import parser
from app.business.orders.importing.parsing.parser import parse_order_import
from app.business.orders.importing.templates.template import build_order_import_template
from app.core.errors import Validation

def test_import_mapping_rejects_collisions_and_unsafe_defaults():
    from app.business.orders.importing.preview.editing import read_edited_tables

    for mapping in ('{"defaults":{"业务模式":"自营"}}', '{"aliases":{"业务模式":"外部类型"}}',
                    '{"aliases":{"业务类型":"业务模式"}}', '{"aliases":{"业务类型":"订单号"}}', '{"defaults":{"回收价":"100"}}',
                    '{"aliases":{"业务类型":"外部类型"}}', '{"aliases":{"业务类型":"=SUM(1)"}}'):
        with pytest.raises(Validation):
            read_edited_tables("订单.csv", "业务类型,外部类型\n回收,提号".encode(), "", mapping)


def test_import_template_uses_inventory_entry_date():
    workbook = load_workbook(BytesIO(build_order_import_template(set())))
    headers = [cell.value for cell in workbook["主订单信息"][1]]
    assert "业务日期" not in headers
    assert "入库时间" in headers


def test_parse_csv_uses_visible_export_columns_and_restores_escaped_text():
    content = "\ufeff订单号,入库时间,业务类型,游戏账号/产品,成本\r\nHS0001,2026-10-17,回收,'=example,100.00\r\n".encode()
    result = parse_order_import("订单.csv", content)
    assert result["main"].headers == ("订单号", "入库时间", "业务类型", "游戏账号/产品", "成本")
    assert result["main"].rows[0].row == 2
    assert result["main"].rows[0].values == ("HS0001", "2026-10-17", "回收", "=example", "100.00")


def test_parse_xlsx_reads_export_sheets_and_three_row_detail_header():
    workbook = Workbook()
    main = workbook.active
    main.title = "主订单信息"
    main.append(["订单号", "业务类型"])
    main.append(["HS0001", "回收"])
    detail = workbook.create_sheet("详情信息")
    detail.append(["订单标识", "订单信息"])
    detail.append([None, None])
    detail.append(["订单号", "订单备注"])
    detail.append(["HS0001", "历史备注"])
    events = workbook.create_sheet("操作明细")
    events.append(["订单号", "动作", "金额"])
    events.append(["HS0001", "买号", 100])
    continued = workbook.create_sheet("操作明细（10）")
    continued.append(["订单号", "动作", "金额"])
    continued.append(["HS0002", "售出", 200])
    output = BytesIO()
    workbook.save(output)
    result = parse_order_import("订单.xlsx", output.getvalue())
    assert result["main"].rows[0].values == ("HS0001", "回收")
    assert result["details"].headers == ("订单号", "订单备注")
    assert result["events"].rows[0].values == ("HS0001", "买号", "100")
    assert result["events"].rows[1].sheet == "操作明细（10）"
    assert result["events"].rows[1].values == ("HS0002", "售出", "200")


def test_parse_rejects_duplicate_headers_and_formula_cells():
    with pytest.raises(Validation, match="重复列名"):
        parse_order_import("订单.csv", "订单号,订单号\nHS0001,HS0002\n".encode())
    workbook = Workbook()
    workbook.active.title = "主订单信息"
    workbook.active.append(["订单号"])
    workbook.active.append(["=1+1"])
    output = BytesIO()
    workbook.save(output)
    with pytest.raises(Validation, match="公式"):
        parse_order_import("订单.xlsx", output.getvalue())


def test_parse_keeps_custom_column_named_like_internal_options():
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "主订单信息"
    sheet.append(["订单号", "__import_options_2__"])
    sheet.append(["HS0001", "00123456"])
    output = BytesIO()
    workbook.save(output)

    table = parse_order_import("订单.xlsx", output.getvalue())["main"]
    assert table.headers == ("订单号", "__import_options_2__")
    assert table.rows[0].values == ("HS0001", "00123456")


def test_template_reads_game_account_as_text():
    workbook = load_workbook(BytesIO(build_order_import_template(set(), operators=["admin"])))
    sheet = workbook["主订单信息"]
    headers = [cell.value for cell in sheet[1]]
    sheet.cell(2, headers.index("业务类型") + 1, "回收")
    sheet.cell(2, headers.index("游戏账号/产品") + 1, "00123456")
    output = BytesIO()
    workbook.save(output)

    table = parse_order_import("模板.xlsx", output.getvalue())["main"]
    assert dict(zip(table.headers, table.rows[0].values))["游戏账号/产品"] == "00123456"


def test_parse_rejects_unsupported_or_excessively_large_files():
    with pytest.raises(Validation, match="格式"):
        parse_order_import("订单.txt", b"no")
    with pytest.raises(Validation, match="过大"):
        parse_order_import("订单.csv", b"x" * (10 * 1024 * 1024 + 1))


def test_csv_line_numbers_and_row_limit_include_multiline_fields(monkeypatch):
    content = '订单号,备注\nHS0001,"第一行\n第二行"\nHS0002,其他\n'.encode()
    result = parse_order_import("订单.csv", content)
    assert [row.row for row in result["main"].rows] == [2, 4]
    monkeypatch.setattr(parser, "MAX_ROWS", 1)
    with pytest.raises(Validation, match="行数过多"):
        parse_order_import("订单.csv", content)


def test_template_dropdowns_use_supported_values_and_current_authorized_pools(seeded_client, seeded_db, headers):
    from app.domain.foundation import Pool

    seeded_db.add(Pool(code="TEMPLATE_POOL", name="模板测试账户", pool_type="OTHER", status="ACTIVE"))
    seeded_db.commit()
    response = seeded_client.get("/api/order-imports/template.xlsx", params=[("sections", "events"), ("sections", "cashflows"), ("sections", "rebates")], headers=headers)
    assert response.status_code == 200
    workbook = load_workbook(BytesIO(response.content))
    assert "填写说明" not in workbook and "下拉选项" not in workbook
    for sheet, label, expected in [("主订单信息", "业务类型", "回收"), ("资金明细", "资金账户编码", "TEMPLATE_POOL"), ("返点明细", "返点类型", "买号返点"), ("操作明细", "动作", "运营")]:
        ws = workbook[sheet]
        index = next(cell.column for cell in ws[1] if cell.value == label)
        cell = ws.cell(row=2, column=index)
        validation = next(rule for rule in ws.data_validations.dataValidation if cell.coordinate in rule.sqref)
        reference = workbook.defined_names[validation.formula1].attr_text
        assert reference.startswith("'主订单信息'!")
        assert expected in [item.value for row in workbook["主订单信息"][reference.split("!")[1].replace("$", "")] for item in row]
    assert parse_order_import("模板.xlsx", response.content)["main"].rows == ()


def test_template_includes_key_fields_and_selected_details():
    content = build_order_import_template({"details", "events", "cashflows", "rebates"}, operators=["admin"])
    workbook = load_workbook(BytesIO(content))
    assert workbook.sheetnames == ["主订单信息", "详情信息", "操作明细", "资金明细", "返点明细"]
    headers = [cell.value for cell in workbook["主订单信息"][1]
               if not str(cell.value).startswith("__import_options_")]
    assert headers == ["参考示例（只读）", "业务类型", "游戏/产品类型", "游戏账号/产品",
                       "入库时间", "入库操作人", "回收价", "提号价", "售卖时间", "售卖操作人", "售出金额", "代挂利润", "收入", "收入时间", "支出", "支出时间", "买号返点", "买号返点时间", "卖号返点", "卖号返点时间"]
    assert parse_order_import("模板.xlsx", content)["main"].rows == ()
    secondary_col = next(cell.column for cell in workbook["详情信息"][3] if cell.value == "有无二次")
    assert any(workbook["详情信息"].cell(4, secondary_col).coordinate in rule.sqref for rule in workbook["详情信息"].data_validations.dataValidation)
    assert any(workbook["主订单信息"].cell(2, headers.index("入库操作人") + 1).coordinate in rule.sqref for rule in workbook["主订单信息"].data_validations.dataValidation)
    for name in ("详情信息", "操作明细", "资金明细", "返点明细"):
        labels = [cell.value for cell in workbook[name][3 if name == "详情信息" else 1]]
        assert "主表行号" in labels
        assert not {"订单号", "库存编号"}.intersection(labels)
    assert {"事件号", "运营动作", "运营详情(JSON)", "关联上架事件号"}.issubset({cell.value for cell in workbook["操作明细"][1]})
    assert "返点单号" in [cell.value for cell in workbook["返点明细"][1]]
    assert "资金账户编码" in [cell.value for cell in workbook["返点明细"][1]]
    assert {"流水号", "核算属性", "来源类型", "资金账户编码"}.issubset({cell.value for cell in workbook["资金明细"][1]})
    for sheet_name, column_name, retired in (("资金明细", "核算属性", "REVERSAL"),
                                              ("资金明细", "来源类型", "REVERSAL"),
                                              ("返点明细", "返点状态", "REVERSED")):
        sheet = workbook[sheet_name]
        column = next(cell.column for cell in sheet[1] if cell.value == column_name)
        validation = next(rule for rule in sheet.data_validations.dataValidation if sheet.cell(2, column).coordinate in rule.sqref)
        reference = workbook.defined_names[validation.formula1].attr_text
        option_sheet, address = reference.rsplit("!", 1)
        choices = [cell.value for row in workbook[option_sheet.strip("'")][address.replace("$", "")] for cell in row]
        assert retired not in choices
    assert parse_order_import("模板.xlsx", content)["main"].headers == tuple(headers[1:])


def test_template_includes_purchase_and_sale_fields():
    content = build_order_import_template(set())
    workbook = load_workbook(BytesIO(content))
    headers = {cell.value for cell in workbook["主订单信息"][1]}
    assert {"入库时间", "回收价", "提号价"} <= headers
    assert {"售卖时间", "售卖操作人", "售出金额", "代挂利润"} <= headers
    assert "利润" not in headers


def test_default_template_is_one_sheet_and_long_operator_dropdown_does_not_create_orders():
    operators = [f"operator_{index:03d}" for index in range(80)]
    content = build_order_import_template(set(), operators=operators)
    workbook = load_workbook(BytesIO(content))
    assert workbook.sheetnames == ["主订单信息"]
    sheet = workbook.active
    header = [cell.value for cell in sheet[1]]
    operator_cell = sheet.cell(2, header.index("入库操作人") + 1)
    validation = next(rule for rule in sheet.data_validations.dataValidation if operator_cell.coordinate in rule.sqref)
    reference = workbook.defined_names[validation.formula1].attr_text
    sheet_name, address = reference.rsplit("!", 1)
    assert sheet_name.strip("'") == "主订单信息"
    choices = [cell.value for row in sheet[address.replace("$", "")] for cell in row]
    assert choices == operators
    assert sheet.column_dimensions[sheet[address.replace("$", "")][0][0].column_letter].hidden
    table = parse_order_import("模板.xlsx", content)["main"]
    assert table.rows == ()
    assert all(not label.startswith("__import_options_") for label in table.headers)
    sheet.cell(2, header.index("业务类型") + 1, "回收")
    output = BytesIO()
    workbook.save(output)
    filled = parse_order_import("模板.xlsx", output.getvalue())["main"]
    assert len(filled.rows) == 1
    assert dict(zip(filled.headers, filled.rows[0].values))["业务类型"] == "回收"


def test_template_places_inventory_and_business_columns():
    workbook = load_workbook(BytesIO(build_order_import_template(set())))
    headers = [cell.value for cell in workbook["主订单信息"][1]]
    assert headers[1:3] == ["业务类型", "游戏/产品类型"]
    assert "业务模式" not in headers
    assert not {"库存编号", "订单号"}.intersection(headers)
    assert "库存状态" not in headers


def test_parse_legacy_workbook_reads_all_order_numbers_and_costs():
    """历史工作簿的范围记录未更新时，按实际单元格读取全部订单和成本。"""
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "主订单信息"
    sheet.append(["订单号", "业务类型", "成本"])
    sheet.append(["HS0001", "回收", 100])
    sheet.append(["HS0002", "回收", 200])
    original, legacy = BytesIO(), BytesIO()
    workbook.save(original)
    with ZipFile(original) as source, ZipFile(legacy, "w") as target:
        for name in source.namelist():
            data = source.read(name)
            if name == "xl/worksheets/sheet1.xml":
                assert b'dimension ref="A1:C3"' in data
                data = data.replace(b'dimension ref="A1:C3"', b'dimension ref="A1:B2"')
            target.writestr(name, data)

    table = parse_order_import("历史订单.xlsx", legacy.getvalue())["main"]
    assert table.headers == ("订单号", "业务类型", "成本")
    assert [(row.row, row.values) for row in table.rows] == [
        (2, ("HS0001", "回收", "100")),
        (3, ("HS0002", "回收", "200")),
    ]


def test_template_preview_assigns_order_and_inventory_numbers_and_reuses_them(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="导入资金账户", actor="pytest", is_default=True)
    seeded_db.commit()
    sections = ["details", "events", "cashflows", "rebates"]
    mapping = '{"aliases":{"入库时间":"采购日期"},"defaults":{}}'
    download = seeded_client.get("/api/order-imports/template.xlsx", params={"sections": sections, "mapping": mapping}, headers=headers)
    assert download.status_code == 200
    book = load_workbook(BytesIO(download.content))
    sheet = book["主订单信息"]
    assert "采购日期" in [cell.value for cell in sheet[1]]
    for row, values in enumerate([{"业务类型": "回收", "回收价": 100,
                                   "售卖时间": "2026-10-03 14:00", "售卖操作人": "admin", "售出金额": 180},
                                  {"业务类型": "提号", "提号价": 200},
                                  {"业务类型": "代挂"}], 2):
        for cell in sheet[1]:
            value = {**values, "采购日期": "2026-10-01", "入库操作人": "admin"}.get(cell.value)
            if value is not None:
                sheet.cell(row, cell.column, value)
    detail = book["详情信息"]
    for cell in detail[3]:
        if cell.value in {"主表行号", "订单备注"}:
            detail.cell(4, cell.column, 3 if cell.value == "主表行号" else "第二笔备注")
    stream = BytesIO()
    book.save(stream)
    files = {"file": ("订单.xlsx", stream.getvalue())}
    data = {"pool_id": 1, "existing": "skip", "sections": sections, "mapping": mapping}

    def post(action):
        return seeded_client.post(f"/api/order-imports/{action}", headers=headers, data=data, files=files)

    response = post("preview")
    assert response.status_code == 200, response.text
    preview = response.json()
    assert [row["action"] for row in preview["rows"]] == ["create"] * 3, str(preview)
    assert not preview["detail_errors"]
    assert post("preview").json() == preview
    assert [row["order_no"][:2] for row in preview["rows"]] == ["HS", "TH", "DG"]
    assert len({row["stock_no"] for row in preview["rows"]}) == 3
    data["numbering_token"] = preview["numbering_token"]
    for target, header, label, row_number, replacement in (
        (sheet, 1, "售出金额", 2, 280),
        (sheet, 1, "游戏账号/产品", 2, "00123456"),
        (detail, 3, "订单备注", 4, "修改后的备注"),
    ):
        column = next(cell.column for cell in target[header] if cell.value == label)
        cell = target.cell(row_number, column)
        original = cell.value
        cell.value = replacement
        changed = BytesIO()
        book.save(changed)
        cell.value = original
        rejected = seeded_client.post("/api/order-imports/execute", headers=headers, data=data,
                                      files={"file": ("订单.xlsx", changed.getvalue())})
        assert rejected.status_code == 422 and "重新预检" in rejected.text, rejected.text
    for options in ({"sections": ["details"]}, {"existing": "update"}, {"pool_id": 2}):
        rejected = seeded_client.post("/api/order-imports/execute", headers=headers,
                                      data={**data, **options}, files=files)
        assert rejected.status_code == 422 and "重新预检" in rejected.text, rejected.text
    assert seeded_db.scalar(select(Order.id)) is None
    result = post("execute")
    assert result.status_code == 200, result.text
    assert result.json()["inventories_created"] == 3
    for row in preview["rows"]:
        order = seeded_db.scalar(select(Order).where(Order.order_no == row["order_no"]))
        assert seeded_db.get(Account, order.account_id).stock_no == row["stock_no"]
        if row["row"] == 2:
            flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
            assert sorted((f.occurred_on.isoformat(), f.amount) for f in flows) == [
                ("2026-10-01", 100), ("2026-10-03", 180),
            ]
        if row["row"] == 3:
            assert order.note == "第二笔备注"
    assert post("execute").status_code == 422


@pytest.mark.parametrize(("content", "field"), [
    ("业务模式,业务类型,入库操作人,回收价\n自营,回收,admin,100", "业务模式"),
    ("业务模式,业务类型,入库操作人,回收价\n,回收,admin,100", "业务模式"),
    ("入库操作人,回收价\nadmin,100", "业务类型"),
    ("业务类型,入库操作人\n回收,admin", "回收价"),
    ("业务类型,入库操作人,提号价\n提号,admin,", "提号价"),
])
def test_new_order_preview_identifies_missing_template_fields(seeded_client, headers, content, field):
    response = seeded_client.post(
        "/api/order-imports/preview", headers=headers, data={"existing": "skip"},
        files={"file": ("订单.csv", content.encode(), "text/csv")},
    )
    assert response.status_code == 422, response.text
    assert response.json()["details"]["field"] == field


def test_template_protects_examples_and_filters_editable_order_columns():
    content = build_order_import_template(set(), games=["王者荣耀"], operators=["admin"])
    sheet = load_workbook(BytesIO(content)).active
    assert sheet.protection.sheet and not sheet.protection.autoFilter
    assert sheet.freeze_panes == "B2" and sheet.auto_filter.ref == "B1:T5001"
    assert sheet["A2"].value == "业务类型：回收"
    assert sheet["A3"].value == "游戏/产品类型：王者荣耀"
    assert sheet["A2"].protection.locked and sheet["B1"].protection.locked
    assert not sheet["B2"].protection.locked and not sheet.column_dimensions["L"].protection.locked
    assert sheet["D2"].number_format == "@"
    rules = sheet.data_validations.dataValidation
    assert {str(rule.sqref) for rule in rules} == {f"{col}2:{col}5001" for col in "BCFJ"}
    assert {str(rule.sqref) for rule in rules if rule.allow_blank} == {"C2:C5001", "J2:J5001"}
    assert all(rule.type == "list" and rule.showErrorMessage and rule.errorStyle == "stop" for rule in rules)
    assert parse_order_import("模板.xlsx", content)["main"].rows == ()


@pytest.mark.parametrize(("field", "value"), [
    ("业务类型", "HS"), ("游戏/产品类型", "未配置游戏"),
    ("入库操作人", "admin、admin"), ("售卖操作人", "—"),
])
def test_template_preview_checks_pasted_dropdown_values(seeded_client, headers, field, value):
    response = seeded_client.get("/api/order-imports/template.xlsx", headers=headers)
    book = load_workbook(BytesIO(response.content))
    sheet = book.active
    values = {"业务类型": "回收", "入库操作人": "admin", "入库时间": "2026-10-01",
              "回收价": 100, "售卖时间": "2026-10-03", "售出金额": 180, "售卖操作人": "admin", field: value}
    for cell in sheet[1]:
        if cell.value in values:
            sheet.cell(2, cell.column, values[cell.value])
    stream = BytesIO()
    book.save(stream)
    result = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                files={"file": ("订单.xlsx", stream.getvalue())})
    assert result.status_code == 422, result.text
    assert result.json()["details"] == {"sheet": "主订单信息", "row": 2, "field": field}


def test_edit_preview_corrects_prices_and_posts_reviewed_amounts(seeded_client, seeded_db, headers):
    import json
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="预览修改账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = ("业务类型,入库操作人,入库时间,回收价,售卖时间,售卖操作人,售出金额\n"
               "回收,admin,2026-10-01,,2026-10-03,admin,180\n"
               "回收,admin,2026-10-02,90,,,\n").encode()

    def send(action, edits, token=""):
        return seeded_client.post(f"/api/order-imports/{action}", headers=headers,
                                  data={"pool_id": 1, "existing": "skip", "editable": "true", "edits": json.dumps(edits),
                                        "numbering_token": token},
                                  files={"file": ("订单.csv", content)})

    first = send("preview", {})
    assert first.status_code == 200, first.text
    assert first.json()["rows"][0]["errors"] and first.json()["rows"][0]["values"]["回收价"] == ""
    assert "回收" in first.json()["choices"]["业务类型"]
    assert send("preview", {"0": {"订单号": "HS8888"}}).status_code == 422
    edits = {"0": {"回收价": "100", "售出金额": "230"}, "1": {"回收价": "80"}}
    reviewed = send("preview", edits).json()
    assert [row["values"]["回收价"] for row in reviewed["rows"]] == ["100", "80"]
    token = reviewed["numbering_token"]
    assert send("execute", {"0": {"回收价": "110"}}, token).status_code == 422
    saved = send("execute", edits, token)
    assert saved.status_code == 200, saved.text
    assert sorted(seeded_db.execute(select(Cashflow.direction, Cashflow.amount)).all()) == [
        ("IN", 230), ("OUT", 80), ("OUT", 100),
    ]


def test_preview_links_detail_to_correct_order_and_saves_edited_note(seeded_client, seeded_db, headers):
    import json
    from sqlalchemy import select
    from app.domain.trade_models.order import Order

    book = load_workbook(BytesIO(build_order_import_template({"details"}, operators=["admin"])))
    for row in (2, 3):
        for cell in book["主订单信息"][1]:
            value = {"业务类型": "代挂", "入库操作人": "admin", "入库时间": "2026-10-01"}.get(cell.value)
            if value:
                book["主订单信息"].cell(row, cell.column, value)
    detail = book["详情信息"]
    for cell in detail[3]:
        if cell.value in {"主表行号", "订单备注"}:
            detail.cell(4, cell.column, "9" if cell.value == "主表行号" else "原备注")
    stream = BytesIO()
    book.save(stream)
    data = {"existing": "skip", "editable": "true", "sections": ["details"]}

    def send(action):
        result = seeded_client.post(f"/api/order-imports/{action}", headers=headers, data=data,
                                    files={"file": ("关联.xlsx", stream.getvalue())})
        assert result.status_code == 200, result.text
        return result.json()

    preview = send("preview")
    assert preview["detail_errors"][0]["row"] == 4
    assert preview["editable_details"][0]["values"]["订单备注"] == "原备注"
    assert preview["choices"]["主表行号"] == ["2", "3"]
    data["edits"] = json.dumps({"details:0": {"主表行号": "3", "订单备注": "第二笔确认"}})
    corrected = send("preview")
    assert corrected["detail_errors"] == []
    data["numbering_token"] = corrected["numbering_token"]
    assert send("execute")["created"] == 2
    orders = seeded_db.scalars(select(Order).order_by(Order.order_no)).all()
    assert not orders[0].note and orders[1].note == "第二笔确认"


def test_event_preview_corrects_operation_date_and_note_without_posting_cash(seeded_client, seeded_db, headers):
    import json
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.order import OrderEvent
    from app.domain.trade_models.cashflow import Cashflow

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    seeded_db.commit()
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "业务类型"])
    book.active.append([order.order_no, "代挂"])
    events = book.create_sheet("操作明细")
    number = f"{order.order_no}-EV-OPERATE-01"
    events.append(["订单号", "事件号", "动作", "运营动作", "动作时间", "运营详情(JSON)", "备注", "金额"])
    events.append([order.order_no, number, "运营", "寄售", "无效日期", '{"consignment_platforms":["千寻"]}', "待修改", 0])
    output = BytesIO()
    book.save(output)
    data = {"existing": "update", "sections": "events", "editable": "true"}

    def send(action):
        return seeded_client.post(f"/api/order-imports/{action}", headers=headers, data=data,
                                  files={"file": ("操作.xlsx", output.getvalue())})

    first = send("preview").json()
    assert first["detail_errors"]
    assert first["editable_events"][0]["values"] == {"动作时间": "无效日期", "备注": "待修改"}
    data["edits"] = json.dumps({"events:0": {"金额": "100"}})
    assert send("preview").status_code == 422
    data["edits"] = json.dumps({"events:0": {"动作时间": "2026-10-18", "备注": "确认寄售"}})
    checked = send("preview").json()
    assert not checked["detail_errors"]
    assert send("execute").status_code == 422
    data["numbering_token"] = checked["numbering_token"]
    result = send("execute")
    assert result.status_code == 200, result.text
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.event_no == number))
    assert (event.occurred_on, event.note) == (date(2026, 10, 18), "确认寄售")
    assert seeded_db.scalar(select(Cashflow.id)) is None
