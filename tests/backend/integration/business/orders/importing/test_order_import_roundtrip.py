"""ORDERIMPORT-04 订单完整导出与回流。"""
from __future__ import annotations

from uuid import uuid4

from io import BytesIO
import pytest
from openpyxl import Workbook
from openpyxl import load_workbook
from app.business.orders.importing.parsing.parser import parse_order_import


@pytest.mark.parametrize("has_platform", [False, True])
def test_existing_system_offsale_event_matches_full_export_without_duplicate(seeded_client, seeded_db, headers, has_platform):
    import json
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.creation.create import create_order
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.business.orders.event_processing.consignment import register_consignment
    from app.core.security import DEV_USERS
    from app.domain.trade_models.order import OrderEvent
    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"offsale-roundtrip-{has_platform}"})
    if has_platform:
        register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                             form_extra={"consignment_platforms": ["平台甲"]})
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1), actor="pytest",
                    direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="100")
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 12, 3),
                      unlisted_at="2026-12-03T12:00"), seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.commit()
    event_ids = seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all()
    exported = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", "keyword": order.order_no})
    assert exported.status_code == 200, exported.text
    files = {"file": ("订单.xlsx", exported.content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update", "sections": "events"}, files=files)
    assert preview.status_code == 200 and preview.json()["detail_errors"] == [], preview.text
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update", "sections": "events"}, files=files)
    assert imported.status_code == 200, imported.text
    assert imported.json()["events_created"] == 0 and imported.json()["events_matched"] == len(event_ids)
    assert seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all() == event_ids
    rows = order_profit_detail(seeded_db, from_date=date(2026, 12, 3), to_date=date(2026, 12, 3))["items"]
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, 100)]
    for change in ("different_time", "new_event"):
        book = load_workbook(BytesIO(exported.content))
        sheet = book["操作明细"]
        columns = {cell.value: cell.column for cell in sheet[1]}
        for row_number in range(2, sheet.max_row + 1):
            cell = sheet.cell(row_number, columns["运营详情(JSON)"])
            extra = json.loads(cell.value or "{}")
            if extra.get("platform_unlist_scope") != "SYSTEM":
                continue
            if change == "different_time":
                extra["platform_unlisted_at"] = "2027-01-04T09:00:00"
                cell.value = json.dumps(extra, ensure_ascii=False)
            else:
                sheet.cell(row_number, columns["事件号"]).value = f"{order.order_no}-EV-OPERATE-99999"
            break
        content = BytesIO()
        book.save(content)
        rejected = seeded_client.post("/api/order-imports/execute", headers=headers,
            data={"existing": "update", "sections": "events"},
            files={"file": ("订单.xlsx", content.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
        assert rejected.status_code == 422, rejected.text
        assert seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all() == event_ids


def test_cashflow_entry_source_survives_full_export(seeded_client, seeded_db, headers):
    import csv
    import json
    from datetime import date
    from io import StringIO
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.cashflow import Cashflow

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    seeded_db.commit()
    response = seeded_client.post(f"/api/orders/{order.id}/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "pool_id": 1, "occurred_on": "2026-10-17", "direction": "OUT",
        "category": "OTHER", "amount": "25", "note": "入口登记",
    })
    assert response.status_code == 201, response.text
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.flow_no == response.json()["flow_no"]))
    assert flow.entry_source == "ORDER_CASHFLOW"
    generic = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "pool_id": 1, "order_id": order.id, "occurred_on": "2026-10-17", "direction": "OUT",
        "category": "OTHER", "amount": "5", "note": "其他入口",
    })
    assert generic.status_code == 201, generic.text
    assert seeded_db.scalar(select(Cashflow).where(Cashflow.flow_no == generic.json()["flow_no"])).entry_source is None
    csv_export = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    csv_row = next(csv.DictReader(StringIO(csv_export.content.decode("utf-8-sig"))))
    csv_flows = json.loads(csv_row["资金明细"])
    assert next(item for item in csv_flows if item["流水号"] == flow.flow_no)["登记入口"] == "ORDER_CASHFLOW"
    exported = seeded_client.get("/api/orders/export.xlsx", headers=headers,
                                 params={"keyword": order.order_no, "mode": "full"})
    assert exported.status_code == 200, exported.text
    sheet = load_workbook(BytesIO(exported.content), read_only=True)["资金明细"]
    rows = list(sheet.values)
    assert rows[1][rows[0].index("登记入口")] == "ORDER_CASHFLOW"
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["DG0987", "2026-10-17", "代挂", "admin"])
    flows = book.create_sheet("资金明细")
    flows.append(list(rows[0]))
    imported_row = list(rows[1])
    imported_row[rows[0].index("订单号")] = "DG0987"
    imported_row[rows[0].index("流水号")] = "ZC100000"
    flows.append(imported_row)
    data = BytesIO()
    book.save(data)
    imported = seeded_client.post("/api/order-imports/execute", headers=headers,
                                  data={"existing": "skip", "sections": ["cashflows"]},
                                  files={"file": ("订单.xlsx", data.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert imported.status_code == 200, imported.text
    imported_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.flow_no == "ZC100000"))
    assert imported_flow.entry_source == "ORDER_CASHFLOW"
    from app.domain.enums import SequenceKey
    from app.shared.numbering import allocate_number
    assert allocate_number(seeded_db, SequenceKey.CASHFLOW_OUT) == "ZC100001"

def _without_business_operator_from_export(content: bytes, extension: str) -> bytes:
    if extension == "csv":
        import csv
        from io import StringIO

        rows = list(csv.reader(StringIO(content.decode("utf-8-sig"))))
        columns = {index for index, name in enumerate(rows[0]) if name in {"业务操作人", "业务日期"}}
        output = StringIO(newline="")
        csv.writer(output).writerows([[value for index, value in enumerate(row) if index not in columns] for row in rows])
        return output.getvalue().encode("utf-8-sig")
    book = load_workbook(BytesIO(content))
    sheet = book["主订单信息"]
    for name in ("业务操作人", "业务日期"):
        sheet.delete_cols([cell.value for cell in sheet[1]].index(name) + 1)
    output = BytesIO()
    book.save(output)
    return output.getvalue()


def test_unbound_order_export_keeps_business_operator_when_inventory_operator_is_visible(seeded_client, seeded_db, headers):
    import csv
    from io import StringIO
    from sqlalchemy import select
    from app.domain.trade_models.form_config import OrderFormField
    from app.domain.users import User
    from app.settings.field_definitions.catalog_seed import seed_business_responsible_fields

    seed_business_responsible_fields(seeded_db, actor="pytest")
    seeded_db.flush()
    field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "DG",
                                                          OrderFormField.field_key == "business_responsible_ids"))
    field.is_active = True
    field.required = True
    user = seeded_db.scalar(select(User).where(User.username == "admin"))
    seeded_db.commit()
    content = f"订单号,入库时间,业务类型,入库操作人\nDG0951,2026-10-17,代挂,{user.username}\n".encode()
    created = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert created.status_code == 200, created.text

    exported = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **{"keyword": "DG0951"}})
    assert exported.status_code == 200, exported.text
    row = next(csv.DictReader(StringIO(exported.content.decode("utf-8-sig"))))
    assert row["入库操作人"] == ""
    assert row["业务模式"] == "分销"
    assert row["业务操作人"] in {user.username, user.display_name}
    reimport = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update"},
                                   files={"file": ("订单.csv", exported.content, "text/csv")})
    assert reimport.status_code == 200, reimport.text
    xlsx = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": "DG0951"}})
    assert xlsx.status_code == 200, xlsx.text
    workbook = load_workbook(BytesIO(xlsx.content), read_only=True)
    values = list(workbook["主订单信息"].values)
    assert values[1][values[0].index("业务模式")] == "分销"
    assert values[1][values[0].index("业务操作人")] in {user.username, user.display_name}


def test_exported_ledger_updates_existing_order_without_rewriting_derived_columns(seeded_client, seeded_db, headers):
    import csv
    from datetime import date
    from io import StringIO
    from sqlalchemy import func, select
    from app.business.inventory.profile import update_account_profile
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import OrderEvent

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
                         account_snapshot={"game_account": "台账回流", "game_type": "手游"})
    update_account_profile(seeded_db, order.account_id, actor="pytest", game_account="已更新账号")
    seeded_db.commit()
    exported = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200, exported.text
    content = _without_business_operator_from_export(exported.content, "csv")

    def submit(path, content):
        return seeded_client.post(f"/api/order-imports/{path}", headers=headers, data={"existing": "update"},
                                  files={"file": ("订单.csv", content, "text/csv")})

    before_flows = seeded_db.scalar(select(func.count()).select_from(Cashflow))
    before_events = seeded_db.scalar(select(func.count()).select_from(OrderEvent))
    preview = submit("preview", content)
    assert preview.status_code == 200, preview.text
    assert preview.json()["rows"][0]["action"] == "update", preview.json()
    updated = submit("execute", content)
    assert updated.status_code == 200, updated.text
    assert seeded_db.scalar(select(func.count()).select_from(Cashflow)) == before_flows
    assert seeded_db.scalar(select(func.count()).select_from(OrderEvent)) == before_events
    xlsx = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert xlsx.status_code == 200, xlsx.text
    xlsx_content = _without_business_operator_from_export(xlsx.content, "xlsx")
    xlsx_preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update"},
                                      files={"file": ("订单.xlsx", xlsx_content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert xlsx_preview.status_code == 200, xlsx_preview.text
    assert xlsx_preview.json()["rows"][0]["action"] == "update", xlsx_preview.json()

    reader = csv.DictReader(StringIO(content.decode("utf-8-sig")))
    row = next(reader)
    row["成本"] = "999.00"
    out = StringIO(newline="")
    writer = csv.DictWriter(out, fieldnames=reader.fieldnames)
    writer.writeheader()
    writer.writerow(row)
    mismatch = submit("preview", out.getvalue().encode())
    assert mismatch.status_code == 200, mismatch.text
    assert any("成本" in error for error in mismatch.json()["rows"][0]["errors"])


@pytest.mark.parametrize("extension,mode,include_rule", [
    ("csv", "full", True), ("csv", "visible", False),
    ("xlsx", "full", True), ("xlsx", "readable", False),
])
def test_profit_rule_only_appears_in_full_order_exports(seeded_client, seeded_db, headers, extension, mode, include_rule):
    import csv
    from datetime import date
    from io import StringIO
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
                         account_snapshot={"game_account": "分润规则导出", "game_type": "手游"})
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="100", occurred_on=date(2026, 10, 17), actor="pytest")
    response = seeded_client.get(f"/api/orders/export.{extension}", headers=headers,
                                 params={"keyword": order.order_no, "mode": mode})
    assert response.status_code == 200, response.text
    if extension == "csv":
        row = next(csv.DictReader(StringIO(response.content.decode("utf-8-sig"))))
    else:
        sheet = load_workbook(BytesIO(response.content), read_only=True)["主订单信息"]
        values = list(sheet.values)
        row = dict(zip(values[0], values[1], strict=True))
    assert ("分润规则" in row) is include_rule
    if include_rule:
        assert row["分润规则"] == "规则二"


@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_exported_profit_rule_is_readonly_when_importing_existing_order(seeded_client, seeded_db, headers, extension):
    import csv
    from datetime import date
    from io import StringIO
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
                         account_snapshot={"game_account": "规则回流", "game_type": "手游"})
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="100", occurred_on=date(2026, 10, 17), actor="pytest")
    exported = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200, exported.text
    content = _without_business_operator_from_export(exported.content, extension)
    if extension == "csv":
        reader = csv.DictReader(StringIO(content.decode("utf-8-sig")))
        row = next(reader)
        assert row["分润规则"] == "规则二"
    else:
        sheet = load_workbook(BytesIO(content), read_only=True)["主订单信息"]
        values = list(sheet.values)
        assert dict(zip(values[0], values[1], strict=True))["分润规则"] == "规则二"

    def preview(value):
        if extension == "csv":
            row["分润规则"] = value
            output = StringIO(newline="")
            writer = csv.DictWriter(output, fieldnames=reader.fieldnames)
            writer.writeheader()
            writer.writerow(row)
            data = output.getvalue().encode()
            mime = "text/csv"
        else:
            workbook = load_workbook(BytesIO(content))
            sheet = workbook["主订单信息"]
            column = [cell.value for cell in sheet[1]].index("分润规则") + 1
            sheet.cell(2, column).value = value
            output = BytesIO()
            workbook.save(output)
            data = output.getvalue()
            mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        return seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update"},
                                  files={"file": (f"订单.{extension}", data, mime)})

    same = preview("规则二")
    assert same.status_code == 200 and same.json()["rows"][0]["action"] == "update", same.text
    changed = preview("规则一")
    assert changed.status_code == 200
    assert any("分润规则" in error for error in changed.json()["rows"][0]["errors"])


@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_exported_dictionary_labels_can_round_trip_into_existing_order(seeded_client, seeded_db, headers, extension):
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.settings.field_definitions.games.game_types import create_game_type, update_game_type

    game = create_game_type(seeded_db, name="原游戏", channel_regions=[{"label": "原渠道"}], actor="pytest")
    channel = game.channel_regions[0]["value"]
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
                         account_snapshot={"game_account": "编码回流", "game_type": game.value, "channel_region": channel})
    update_game_type(seeded_db, game.id, expected={"name": game.name, "sort_order": game.sort_order, "channel_regions": game.channel_regions}, name="现游戏", channel_regions=[{"value": channel, "label": "现渠道"}], actor="pytest")
    seeded_db.commit()
    exported = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200, exported.text
    mime = "text/csv" if extension == "csv" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    data = {"existing": "update", "sections": "details"}
    files = {"file": (f"订单.{extension}", _without_business_operator_from_export(exported.content, extension), mime)}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["detail_errors"] == []
    assert preview.json()["rows"][0]["action"] == "update"
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert result.status_code == 200, result.text
    seeded_db.refresh(order)
    assert order.account_snapshot["game_type"] == game.value
    assert order.account_snapshot["channel_region"] == channel
    assert order.account_snapshot["game_type_label"] == "原游戏"


@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_order_export_uses_current_linked_account_details(seeded_client, seeded_db, headers, extension):
    from datetime import date
    from app.business.inventory.profile import update_account_profile
    from app.business.orders.creation.create import create_order

    from app.settings.lists.services.configs import save_config

    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
        account_snapshot={"game_account": "导出账号", "channel_region": "旧区", "bound_phone": "旧手机号", "has_secondary": True},
    )
    update_account_profile(
        seeded_db, order.account_id, actor="pytest", channel_region="新区", bound_phone=None,
        has_secondary=False, account_description="最新账号描述",
        account_images=["data:image/png;base64,one", "data:image/png;base64,two"],
    )
    save_config(seeded_db, "LEDGER", [
        {"column_key": "order_no", "is_visible": False, "sort_order": 1},
        {"column_key": "inventory_type", "is_visible": False, "sort_order": 2},
    ], actor="pytest")
    seeded_db.commit()

    response = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert response.status_code == 200, response.text
    tables = parse_order_import(f"订单.{extension}", response.content)
    table = tables["main"]
    record = dict(zip(table.headers, table.rows[0].values))
    assert record["订单号"] == order.order_no
    assert record["业务日期"].startswith("2026-10-17")
    assert record["业务类型"] in {"代挂", "CONSIGNMENT", "DG"}
    table = tables["details"] if extension == "xlsx" else tables["main"]
    row = dict(zip(table.headers, table.rows[0].values))
    assert row["渠道 / 区服"] == "新区"
    assert row["绑定手机号"] == ""
    assert row["有无二次"] == "无"
    assert row["账号描述"] == "最新账号描述"
    assert row["账号图片"] == "2张"
    update_account_profile(seeded_db, order.account_id, actor="pytest", account_images=None)
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert response.status_code == 200, response.text
    tables = parse_order_import(f"订单.{extension}", response.content)
    table = tables["details"] if extension == "xlsx" else tables["main"]
    assert dict(zip(table.headers, table.rows[0].values))["账号图片"] == ""


def test_selected_order_details_imports_snapshot_and_note_without_binding_stock(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.games.game_types import create_game_type
    game = create_game_type(seeded_db, name="手游", channel_regions=[{"label": "一区"}], actor="pytest")
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型", "游戏账号/产品", "游戏/产品类型", "入库操作人"])
    main.append(["DG0960", "2026-10-17", "代挂", "历史账号", "手游", "admin"])
    details = book.create_sheet("详情信息")
    details.append(["订单标识", "账号详情", None, None, None, "订单信息"])
    details.append([None, None, None, None, None, None])
    details.append(["订单号", "渠道 / 区服", "绑定手机号", "有无二次", "账号描述", "订单备注"])
    details.append(["DG0960", "一区", "12345", "有", "历史账号描述", "历史订单备注"])
    output = BytesIO()
    book.save(output)
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip", "sections": "details"},
                                  files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 200, response.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0960"))
    assert order.account_id is None and order.note == "历史订单备注"
    assert order.account_snapshot["channel_region"] == game.channel_regions[0]["value"]
    assert order.account_snapshot["bound_phone"] == "12345" and order.account_snapshot["has_secondary"] is True
    assert order.account_snapshot["account_description"] == "历史账号描述"
    assert seeded_db.scalar(select(Account.id).where(Account.game_account == "历史账号")) is None
    fetched = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
    assert fetched.status_code == 200, fetched.text
    snapshot = fetched.json()["account_snapshot"]
    assert snapshot["bound_phone"] == "12345" and snapshot["has_secondary"] is True
    assert snapshot["account_description"] == "历史账号描述"
    exported = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200, exported.text
    details_table = parse_order_import("订单.xlsx", exported.content)["details"]
    detail = dict(zip(details_table.headers, details_table.rows[0].values))
    assert detail["渠道 / 区服"] == "一区" and detail["绑定手机号"] == "12345"
    assert detail["账号描述"] == "历史账号描述"
    repeated = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update", "sections": "details"},
                                  files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert repeated.status_code == 200, repeated.text
    details.cell(4, 5, "尝试覆盖描述")
    changed = BytesIO()
    book.save(changed)
    changed_preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update", "sections": "details"},
                                         files={"file": ("订单.xlsx", changed.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert changed_preview.status_code == 200, changed_preview.text
    assert any("账号描述" in item["message"] for item in changed_preview.json()["detail_errors"])
    rejected = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update", "sections": "details"},
                                  files={"file": ("订单.xlsx", changed.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert rejected.status_code == 422, rejected.text
    seeded_db.refresh(order)
    assert order.account_snapshot["account_description"] == "历史账号描述"
    main.cell(2, 1, "TH0960")
    main.cell(2, 3, "提号")
    details.cell(4, 1, "TH0960")
    invalid = BytesIO()
    book.save(invalid)
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip", "sections": "details"},
                                 files={"file": ("订单.xlsx", invalid.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert preview.status_code == 200, preview.text
    assert any("仅适用于回收或代挂" in item["message"] for item in preview.json()["detail_errors"])
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == "TH0960")) is None


@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_exported_details_can_update_the_same_order_without_rewriting_readonly_fields(seeded_client, seeded_db, headers, extension):
    import csv
    from datetime import date
    from io import StringIO
    from app.business.inventory.profile import update_account_profile
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.account import Account

    order = create_order(
        seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
        account_snapshot={"game_account": "详情回流", "channel_region": "一区", "account_description": "账号介绍"},
        form_extra={"business_responsible_ids": [1]},
    )
    update_account_profile(seeded_db, order.account_id, actor="pytest", account_images=["data:image/png;base64,one"])
    seeded_db.commit()
    exported = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200, exported.text
    content = _without_business_operator_from_export(exported.content, extension)
    mime = "text/csv" if extension == "csv" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    def submit(path):
        return seeded_client.post(f"/api/order-imports/{path}", headers=headers,
                                  data={"existing": "update", "sections": "details"},
                                  files={"file": (f"订单.{extension}", content, mime)})
    preview = submit("preview")
    assert preview.status_code == 200, preview.text
    assert preview.json()["rows"][0]["action"] == "update", preview.json()
    assert any("只读详情" in warning for warning in preview.json()["rows"][0]["warnings"])
    assert preview.json()["detail_errors"] == [], preview.json()
    if extension == "csv":
        reader = csv.DictReader(StringIO(content.decode("utf-8-sig")))
        rows = list(reader)
        rows[0]["订单扩展字段"] = '{"业务负责人":"错误人员"}'
        output = StringIO(newline="")
        writer = csv.DictWriter(output, fieldnames=reader.fieldnames)
        writer.writeheader()
        writer.writerows(rows)
        modified = output.getvalue().encode()
    else:
        book = load_workbook(BytesIO(content))
        sheet = book["详情信息"]
        headers_row = [cell.value for cell in sheet[3]]
        sheet.cell(4, headers_row.index("订单扩展字段") + 1, '{"业务负责人":"错误人员"}')
        output = BytesIO()
        book.save(output)
        modified = output.getvalue()
    rejected = seeded_client.post("/api/order-imports/preview", headers=headers,
                                  data={"existing": "update", "sections": "details"},
                                  files={"file": (f"订单.{extension}", modified, mime)})
    assert rejected.status_code == 200, rejected.text
    assert any("订单扩展字段" in item["message"] for item in rejected.json()["detail_errors"])
    result = submit("execute")
    assert result.status_code == 200, result.text
    assert result.json()["updated"] == 1
    seeded_db.refresh(order)
    assert order.form_extra["business_responsible_ids"] == [1]
    assert seeded_db.get(Account, order.account_id).account_images == ["data:image/png;base64,one"]


def test_detail_import_rechecks_readonly_values_after_preview(seeded_client, seeded_db, headers):
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.business.orders.editing.mutations import update_order

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
                         account_snapshot={"game_account": "并发详情回流"},
                         form_extra={"business_responsible_ids": [1]})
    seeded_db.commit()
    exported = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200, exported.text
    content = _without_business_operator_from_export(exported.content, "xlsx")
    def submit(path):
        return seeded_client.post(f"/api/order-imports/{path}", headers=headers,
                                  data={"existing": "update", "sections": "details"},
                                  files={"file": ("订单.xlsx", content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    preview = submit("preview")
    assert preview.status_code == 200 and not preview.json()["detail_errors"], preview.text
    update_order(seeded_db, order.id, actor="other", form_extra={"business_responsible_ids": [2]})
    seeded_db.commit()
    rejected = submit("execute")
    assert rejected.status_code == 422, rejected.text
    seeded_db.refresh(order)
    assert order.form_extra["business_responsible_ids"] == [2]


def test_rebate_event_and_cashflow_are_imported_once_together_from_export(seeded_client, seeded_db, headers):
    from datetime import date
    from decimal import Decimal
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.finance.rebates.rebate_create import create_rebate
    from app.shared.orders.order_amounts import order_cashflow_profit

    original = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    create_rebate(seeded_db, pool_id=1, source_order_id=original.id, rebate_type="SELL", amount="12.50",
                  collected_on=date(2026, 10, 18), actor="pytest", note="渠道返点")
    seeded_db.commit()
    response = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": original.order_no}})
    assert response.status_code == 200, response.text
    source = load_workbook(BytesIO(response.content))
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    main.append(["DG0985", "2026-10-17", "代挂", "admin"])
    for title in ("操作明细", "资金明细", "返点明细"):
        sheet = book.create_sheet(title)
        for cells in source[title].values:
            row = [cell.replace(original.order_no, "DG0985") if isinstance(cell, str) else cell for cell in cells]
            if title == "资金明细" and row[0] == "DG0985":
                row[1] = "SR09850"
            sheet.append(row)
    event_headers = [cell.value for cell in book["操作明细"][1]]
    assert "来源编号" in event_headers
    output = BytesIO()
    book.save(output)
    def submit(choice):
        return seeded_client.post("/api/order-imports/execute", headers=headers,
            data={"existing": choice, "sections": ["events", "cashflows", "rebates"]},
            files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    first = submit("skip")
    assert first.status_code == 200, first.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0985"))
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    rebates = seeded_db.scalars(select(RebateRecord).where(RebateRecord.source_order_id == order.id)).all()
    assert len(events) == len(flows) == len(rebates) == 1
    assert events[0].source_id == rebates[0].rebate_no and flows[0].source_id == events[0].event_no
    assert order_cashflow_profit(seeded_db, order.id) == Decimal("12.50")
    assert submit("update").status_code == 200
    assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()) == 1


def test_readable_order_export_classifies_rebate_as_finance(seeded_client, seeded_db, headers):
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.finance.rebates.rebate_create import create_rebate

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL", amount="12.50",
                  collected_on=date(2026, 10, 18), actor="pytest")
    seeded_db.commit()
    for mode in ("readable", "full"):
        response = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"keyword": order.order_no, "mode": mode})
        assert response.status_code == 200, response.text
        book = load_workbook(BytesIO(response.content), data_only=True)
        events = list(book["操作明细"].values)
        flows = list(book["资金明细"].values)
        event_rows = [dict(zip(events[0], row)) for row in events[1:]]
        finance_rows = [dict(zip(flows[0], row)) for row in flows[1:]]
        assert any(row["业务类别编码"] == "REBATE" for row in finance_rows)
        assert any(row["来源类型"] == "REBATE" for row in event_rows) is (mode == "full")


def test_csv_export_rebate_details_keep_machine_codes_for_import(seeded_client, seeded_db, headers):
    import csv
    import json
    from datetime import date
    from io import StringIO
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.finance.rebates.rebate_create import create_rebate

    original = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    create_rebate(seeded_db, pool_id=1, source_order_id=original.id, rebate_type="SELL", amount="12.50",
                  collected_on=date(2026, 10, 18), actor="pytest", note="SELF")
    seeded_db.commit()
    response = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **{"keyword": original.order_no}})
    assert response.status_code == 200, response.text
    record = next(csv.DictReader(StringIO(response.text.lstrip("\ufeff"))))
    event = json.loads(record["操作明细"])[0]
    flow = json.loads(record["资金明细"])[0]
    rebate = json.loads(record["返点明细"])[0]
    assert rebate["备注"] == "SELF"
    assert event["来源类型"] == "REBATE"
    assert event["来源编号"].startswith(original.order_no)
    assert flow["业务类别编码"] == "REBATE" and flow["来源类型"] == "ORDER_EVENT"
    columns = ["订单号", "入库时间", "业务类型", "操作明细", "资金明细", "返点明细", "入库操作人"]
    target = {key: record[key].replace(original.order_no, "DG0986") for key in columns}
    flows = json.loads(target["资金明细"])
    flows[0]["流水号"] = "SR09860"
    target["资金明细"] = json.dumps(flows, ensure_ascii=False)
    text = StringIO(newline="")
    writer = csv.DictWriter(text, fieldnames=columns)
    writer.writeheader()
    writer.writerow(target)
    imported = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["events", "cashflows", "rebates"]},
        files={"file": ("订单.csv", text.getvalue().encode(), "text/csv")})
    assert imported.status_code == 200, imported.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0986"))
    assert len(seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()) == 1
    assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()) == 1
    assert len(seeded_db.scalars(select(RebateRecord).where(RebateRecord.source_order_id == order.id)).all()) == 1
    assert seeded_db.scalar(select(RebateRecord).where(RebateRecord.source_order_id == order.id)).note == "SELF"


@pytest.mark.parametrize("legacy_header", [False, True])
def test_exported_sale_cancellation_imports_with_original_event_reference(seeded_client, seeded_db, headers, legacy_header):
    from datetime import date
    from decimal import Decimal
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.shared.orders.order_amounts import order_cashflow_profit

    original = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
                            account_snapshot={"game_account": "cancel-source"})
    sale, _ = post_event(seeded_db, original.id, pool_id=1, event_type="SELL", sale_mode="FULL", portion="GROSS", amount="50",
                         occurred_on=date(2026, 10, 18), actor="pytest")
    post_event(seeded_db, original.id, event_type="CANCEL", amount="50", offset_event_id=sale.id,
               occurred_on=date(2026, 10, 19), actor="pytest", reason="售出取消")
    seeded_db.commit()
    export = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": original.order_no}})
    assert export.status_code == 200, export.text
    source = load_workbook(BytesIO(export.content))
    event_header = [cell.value for cell in source["操作明细"][1]]
    assert "退款关联事件号" in event_header
    if legacy_header:
        source["操作明细"].cell(1, event_header.index("退款关联事件号") + 1).value = "冲销来源事件号"
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["DG0983", "2026-10-17", "代挂", "admin"])
    for title in ("操作明细", "资金明细"):
        sheet = book.create_sheet(title)
        for cells in source[title].values:
            row = [cell.replace(original.order_no, "DG0983") if isinstance(cell, str) else cell for cell in cells]
            if title == "资金明细" and row[0] == "DG0983":
                row[1] = ("SR" if str(row[1]).startswith("SR") else "ZC") + "09830"
            sheet.append(row)
    flows = book["资金明细"]
    amount_column = [cell.value for cell in flows[1]].index("金额") + 1
    refund = next(flows.cell(row, amount_column) for row in range(2, flows.max_row + 1)
                  if str(flows.cell(row, 2).value).startswith("ZC"))
    original_amount = refund.value
    refund.value = "49"
    failed = BytesIO()
    book.save(failed)
    rejected = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["events", "cashflows"]},
        files={"file": ("订单.xlsx", failed.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert rejected.status_code in (400, 422), rejected.text
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == "DG0983")) is None
    refund.value = original_amount
    output = BytesIO()
    book.save(output)
    result = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["events", "cashflows"]},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0983"))
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all()
    assert len(events) == 2 and events[1].offset_event_id == events[0].id
    assert order.account_id is None and order.status == "ACTIVE"
    assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()) == 2
    assert order_cashflow_profit(seeded_db, order.id) == Decimal("0.00")


@pytest.mark.parametrize("refund", ["0", "50"])
def test_zero_refund_sale_cancellation_survives_full_export_and_import(seeded_client, seeded_db, headers, refund):
    from datetime import date
    from decimal import Decimal
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.shared.orders.order_amounts import order_cashflow_profit

    original = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
                            account_snapshot={"game_account": "zero-refund-source"})
    sale, _ = post_event(seeded_db, original.id, pool_id=1, event_type="SELL", amount="200",
                         occurred_on=date(2026, 10, 18), actor="pytest")
    seeded_db.commit()
    cancelled = seeded_client.post(f"/api/orders/{original.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "CANCEL", "amount": refund, "occurred_on": "2026-10-19", "offset_event_id": sale.id,
        "reason": "客户不退款", "finalize_sale_cancel": True,
    })
    assert cancelled.status_code == 201, cancelled.text
    cancel_event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == original.id, OrderEvent.event_type == "CANCEL"))
    edited = seeded_client.patch(f"/api/orders/{original.id}/execution-edit", headers=headers, json={"events": [{
        "id": cancel_event.id, "amount": refund, "expected_amount": refund,
        "form_extra": {}, "expected": {"form_extra": cancel_event.form_extra},
    }]})
    assert edited.status_code == 200, edited.text
    seeded_db.expire_all()
    assert cancel_event.form_extra["sale_cancel_finalized"] is True
    altered = seeded_client.patch(f"/api/orders/{original.id}/execution-edit", headers=headers, json={"events": [{
        "id": cancel_event.id, "amount": refund, "expected_amount": refund,
        "form_extra": {"sale_cancel_finalized": False}, "expected": {"form_extra": cancel_event.form_extra},
    }]})
    assert altered.status_code == 422, altered.text
    export = seeded_client.get("/api/orders/export.xlsx", headers=headers,
                               params={"mode": "full", "keyword": original.order_no})
    assert export.status_code == 200, export.text
    if refund == "0":
        blank_book = load_workbook(BytesIO(export.content))
        sheet = blank_book["操作明细"]
        columns = [cell.value for cell in sheet[1]]
        for row in sheet.iter_rows(min_row=2):
            if row[columns.index("事件号")].value == cancel_event.event_no:
                row[columns.index("金额")].value = None
        blank_output = BytesIO()
        blank_book.save(blank_output)
        preview = seeded_client.post("/api/order-imports/preview", headers=headers,
            data={"existing": "update", "sections": ["events", "cashflows"]},
            files={"file": ("订单.xlsx", blank_output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
        assert preview.status_code == 200, preview.text
        assert any("退款金额" in error["message"] for error in preview.json()["detail_errors"])
        missing = seeded_client.post("/api/order-imports/execute", headers=headers,
            data={"existing": "update", "sections": ["events", "cashflows"]},
            files={"file": ("订单.xlsx", blank_output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
        assert missing.status_code == 422, missing.text
    repeated = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "update", "sections": ["events", "cashflows"]},
        files={"file": ("订单.xlsx", export.content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["events_matched"] == 2
    source = load_workbook(BytesIO(export.content))
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["DG0982", "2026-10-17", "代挂", "admin"])
    for title in ("操作明细", "资金明细"):
        sheet = book.create_sheet(title)
        for cells in source[title].values:
            row = [cell.replace(original.order_no, "DG0982") if isinstance(cell, str) else cell for cell in cells]
            if title == "资金明细" and row[0] == "DG0982":
                row[1] = "SR09820" if str(row[1]).startswith("SR") else "ZC09820"
            sheet.append(row)
    output = BytesIO()
    book.save(output)
    result = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["events", "cashflows"]},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0982"))
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all()
    assert len(events) == 2 and events[1].offset_event_id == events[0].id
    assert events[1].amount == Decimal(refund)
    assert (events[1].pool_id is None) == (refund == "0")
    assert order.status == "ACTIVE"
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert len(flows) == (1 if refund == "0" else 2)
    post_event(seeded_db, original.id, pool_id=1, event_type="SELL", amount="300", occurred_on=date(2026, 10, 20),
               actor="pytest")
    assert order_cashflow_profit(seeded_db, original.id) == Decimal("500") - Decimal(refund)


@pytest.mark.parametrize("employee", ["unassigned", "active", "inactive", "same_name", "same_name_inactive"])
def test_exported_delivery_import_restores_recorded_phone_and_order_details(seeded_client, seeded_db, headers, employee):
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event
    from app.domain.trade_models.order import Order, OrderEvent
    from app.domain.users import User

    person = User(username="delivery-agent", display_name="交付经办员工", password_hash="unused", role="OPERATOR")
    if employee.startswith("same_name"):
        seeded_db.add(User(username="delivery-other", display_name="交付经办员工", password_hash="unused", role="OPERATOR"))
    seeded_db.add(person)
    seeded_db.flush()
    operators = [person.id] if employee != "unassigned" else None
    original = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
                            account_snapshot={"game_account": "delivery-source"})
    post_event(seeded_db, original.id, pool_id=1, event_type="SELL", sale_mode="FULL", portion="GROSS", amount="50",
               occurred_on=date(2026, 10, 18), actor="pytest")
    post_event(seeded_db, original.id, event_type="DELIVER", delivery_direction="SELL", note="交接完成", operator_user_ids=operators,
               bound_phone="13900000001", bound_phone_owner="张三", occurred_on=date(2026, 10, 19), actor="pytest")
    seeded_db.commit()
    export = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": original.order_no}})
    assert export.status_code == 200, export.text
    source = load_workbook(BytesIO(export.content))
    operation_rows = list(source["操作明细"].values)
    delivery_rows = [dict(zip(operation_rows[0], row)) for row in operation_rows[1:]]
    assert next(row for row in delivery_rows if row["交付方向"])["交付方向"] == "卖号"
    if operators:
        assert "交付经办员工" in next(row for row in delivery_rows if row["交付方向"])["操作人"]
    sale = next(row for row in delivery_rows if row["结算方式"])
    assert sale["结算方式"] == "全款"
    assert sale["金额归属"] == "总额"
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "游戏账号/产品", "入库操作人"])
    book.active.append(["DG0984", "2026-10-17", "代挂", "delivery-target", "admin"])
    events = book.create_sheet("操作明细")
    for cells in source["操作明细"].values:
        events.append([cell.replace(original.order_no, "DG0984") if isinstance(cell, str) else cell for cell in cells])
    output = BytesIO()
    book.save(output)
    if employee in {"inactive", "same_name_inactive"}:
        person.is_active = False
        seeded_db.commit()
    result = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": "events"},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    if employee in {"inactive", "same_name_inactive"}:
        assert result.status_code == 422 and "在职员工" in result.text, result.text
        return
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0984"))
    delivery = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "DELIVER"))
    assert delivery.operator_user_ids == operators
    assert delivery.form_extra["delivery_direction"] == "SELL"
    assert order.form_extra["sell_bound_phone"] == "13900000001"
    assert order.account_snapshot["bound_phone_owner"] == "张三"


def test_corrected_rebate_full_export_round_trip(seeded_client, seeded_db, headers):
    """完整回流保留误登记和冲销，不能重新产生有效收入。"""
    from datetime import date, datetime
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.finance.rebates.rebate_create import create_rebate
    from app.finance.rebates.rebates import update_rebate

    original = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=original.id, rebate_type="SELL", amount="12.50",
                           collected_on=date(2026, 10, 18), actor="pytest", note="渠道返点")
    update_rebate(seeded_db, rebate.id, collected_at=datetime(2026, 10, 18, 14, 32), actor="pytest")
    from app.domain.trade_models.order import OrderEvent
    source_event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == rebate.rebate_no))
    source_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == source_event.event_no))
    source_flow.created_at = datetime(2026, 10, 18, 14, 33)
    seeded_db.flush()
    from integration.shared.historical_reversal import historical_reversal
    from app.domain.trade_models.order import OrderEvent
    from app.domain.trade_models.cashflow import Cashflow
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    linked_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    historical_reversal(seeded_db, linked_flow.id, reversed_on=date(2026, 10, 18), actor="pytest", reason="返点误登记撤销")
    seeded_db.commit()
    response = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": original.order_no}})
    assert response.status_code == 200, response.text
    source = load_workbook(BytesIO(response.content))

    def submit(target_no, choice):
        book = Workbook()
        main = book.active
        main.title = "主订单信息"
        main.append(["订单号", "入库时间", "业务类型"])
        main.append([target_no, "2026-10-17", "代挂"])
        for title in ("操作明细", "资金明细", "返点明细"):
            sheet = book.create_sheet(title)
            for cells in source[title].values:
                row = [cell.replace(original.order_no, target_no) if isinstance(cell, str) else cell for cell in cells]
                if target_no != original.order_no and title == "资金明细" and row[0] == target_no:
                    mapping = {"SR": "SR09851", "ZC": "ZC09851"}
                    old = row[1]
                    if isinstance(old, str) and old[:2] in mapping:
                        row = [value.replace(old, mapping[old[:2]]) if isinstance(value, str) else value for value in row]
                    # 冲销来源指向文件中的原收入编号。
                    row = [value if not isinstance(value, str) else __import__("re").sub(r"SR\d{5}", "SR09851", value) for value in row]
                sheet.append(row)
        output = BytesIO()
        book.save(output)
        return seeded_client.post("/api/order-imports/execute", headers=headers,
            data={"existing": choice, "sections": ["events", "cashflows", "rebates"]},
            files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})

    same = submit(original.order_no, "update")
    assert same.status_code == 422, same.text
    copied = submit("DG0986", "skip")
    assert copied.status_code == 422, copied.text
    assert seeded_db.scalar(select(Order).where(Order.order_no == "DG0986")) is None


def test_corrected_rebate_csv_export_round_trip(seeded_client, seeded_db, headers):
    import csv
    import json
    from datetime import date
    from io import StringIO
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.order import Order
    from app.finance.rebates.rebate_create import create_rebate

    original = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=original.id, rebate_type="SELL", amount="12.50",
                           collected_on=date(2026, 10, 18), actor="pytest")
    from integration.shared.historical_reversal import historical_reversal
    from app.domain.trade_models.order import OrderEvent
    from app.domain.trade_models.cashflow import Cashflow
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    linked_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    historical_reversal(seeded_db, linked_flow.id, reversed_on=date(2026, 10, 18), actor="pytest", reason="返点误登记撤销")
    seeded_db.commit()
    response = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **{"keyword": original.order_no}})
    assert response.status_code == 200, response.text
    record = next(csv.DictReader(StringIO(response.text.lstrip("\ufeff"))))
    columns = ["订单号", "入库时间", "业务类型", "操作明细", "资金明细", "返点明细"]
    target = {key: record[key].replace(original.order_no, "DG0987") for key in columns}
    flows = json.loads(target["资金明细"])
    original_flow = next(item for item in flows if item["来源类型"] == "ORDER_EVENT")
    reversal = next(item for item in flows if item["来源类型"] == "REVERSAL")
    old_no = original_flow["流水号"]
    original_flow["流水号"] = "SR09870"
    reversal["来源编号"] = "SR09870"
    reversal["流水号"] = "ZC09870"
    reversal["备注"] = reversal["备注"].replace(old_no, "SR09870")
    target["资金明细"] = json.dumps(flows, ensure_ascii=False)
    text = StringIO(newline="")
    writer = csv.DictWriter(text, fieldnames=columns)
    writer.writeheader()
    writer.writerow(target)
    imported = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["events", "cashflows", "rebates"]},
        files={"file": ("订单.csv", text.getvalue().encode(), "text/csv")})
    assert imported.status_code == 422, imported.text
    assert seeded_db.scalar(select(Order).where(Order.order_no == "DG0987")) is None


def test_manual_cashflow_correction_export_round_trip(seeded_client, seeded_db, headers):
    """误登记的手工收支及撤销凭证完整回流，业务时间不丢失。"""
    from datetime import date, datetime
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.order import Order
    from app.finance.cashflow.writes.create import create_cashflow

    original = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    flow = create_cashflow(seeded_db, pool_id=1, order_id=original.id, occurred_on=date(2026, 10, 18),
                           direction="OUT", category="OTHER", amount="12.50", note="修图费", actor="admin")
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{original.id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    edited = seeded_client.patch(f"/api/orders/{original.id}/cashflow-details/{flow.id}", headers=headers,
        json={"amount": "12.50", "created_at": "2026-10-18T14:32:00", "operator_user_ids": [], "note": "修图费", "expected": expected})
    assert edited.status_code == 200, edited.text
    expected = {key: edited.json()[key] for key in expected}
    removed = seeded_client.request("DELETE", f"/api/orders/{original.id}/cashflow-details/{flow.id}", headers=headers, json={"expected": expected})
    assert removed.status_code == 405, removed.text
    from integration.shared.historical_reversal import historical_reversal
    historical_reversal(seeded_db, flow.id, reversed_on=date(2026, 10, 18), actor="pytest", reason="资金收支误登记撤销")
    seeded_db.commit()
    exported = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": original.order_no}})
    assert exported.status_code == 200, exported.text
    source = load_workbook(BytesIO(exported.content))
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型"])
    main.append(["DG0988", "2026-10-17", "代挂"])
    sheet = book.create_sheet("资金明细")
    source_rows = list(source["资金明细"].values)
    headers_row = list(source_rows[0])
    assert "创建时间" in headers_row
    rows = [dict(zip(headers_row, cells)) for cells in source_rows[1:]]
    assert next(item for item in rows if item["来源类型"] == "MANUAL")["创建时间"] in ("2026-10-18 14:32:00", "2026-10-18T14:32:00", datetime(2026, 10, 18, 14, 32))
    sheet.append(headers_row)
    mapping = {flow.flow_no: "ZC09880"}
    for row in rows:
        old = row["流水号"]
        if row["来源类型"] == "REVERSAL":
            mapping[old] = "SR09880"
    for row in rows:
        row["订单号"] = "DG0988"
        row["来源编号"] = mapping.get(row["来源编号"], row["来源编号"])
        row["备注"] = (row["备注"] or "").replace(flow.flow_no, mapping[flow.flow_no])
        row["流水号"] = mapping[row["流水号"]]
        sheet.append([row[column] for column in headers_row])
    output = BytesIO()
    book.save(output)
    response = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["cashflows"]},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 422, response.text
    assert seeded_db.scalar(select(Order).where(Order.order_no == "DG0988")) is None


def test_manual_cashflow_correction_csv_export_round_trip(seeded_client, seeded_db, headers):
    import csv
    import json
    from datetime import date, datetime
    from io import StringIO
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.order import Order
    from app.finance.cashflow.writes.create import create_cashflow

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    flow = create_cashflow(seeded_db, pool_id=1, order_id=order.id, occurred_on=date(2026, 10, 18),
                           direction="OUT", category="OTHER", amount="12.50", note="修图费", actor="admin")
    flow.created_at = datetime(2026, 10, 18, 14, 32)
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{order.id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note", "pool_id", "direction")}
    removed = seeded_client.request("DELETE", f"/api/orders/{order.id}/cashflow-details/{flow.id}", headers=headers, json={"expected": expected})
    assert removed.status_code == 405, removed.text
    from integration.shared.historical_reversal import historical_reversal
    historical_reversal(seeded_db, flow.id, reversed_on=date(2026, 10, 18), actor="pytest", reason="资金收支误登记撤销")
    seeded_db.commit()
    exported = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200, exported.text
    record = next(csv.DictReader(StringIO(exported.text.lstrip("\ufeff"))))
    columns = ["订单号", "入库时间", "业务类型", "资金明细"]
    target = {key: record[key].replace(order.order_no, "DG0989") for key in columns}
    flows = json.loads(target["资金明细"])
    original = next(item for item in flows if item["来源类型"] == "MANUAL")
    reversal = next(item for item in flows if item["来源类型"] == "REVERSAL")
    assert original["创建时间"].startswith("2026-10-18T14:32")
    previous_no = original["流水号"]
    original["流水号"] = "ZC09890"
    reversal["来源编号"] = "ZC09890"
    reversal["流水号"] = "SR09890"
    reversal["备注"] = reversal["备注"].replace(previous_no, "ZC09890")
    target["资金明细"] = json.dumps(flows, ensure_ascii=False)
    text = StringIO(newline="")
    writer = csv.DictWriter(text, fieldnames=columns)
    writer.writeheader()
    writer.writerow(target)
    imported = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["cashflows"]},
        files={"file": ("订单.csv", text.getvalue().encode(), "text/csv")})
    assert imported.status_code == 422, imported.text
    assert seeded_db.scalar(select(Order).where(Order.order_no == "DG0989")) is None


def test_rebate_cashflow_export_uses_rebate_business_time(seeded_client, seeded_db, headers):
    import csv
    import json
    from datetime import date, datetime
    from io import StringIO
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import OrderEvent
    from app.finance.rebates.rebate_create import create_rebate

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL", amount="12.50", collected_on=date(2026, 10, 18), actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == event.event_no))
    event.posted_at = datetime(2026, 10, 18, 14, 32)
    flow.created_at = datetime(2026, 10, 18, 14, 33)
    seeded_db.commit()
    xlsx = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    book = load_workbook(BytesIO(xlsx.content), data_only=True)
    cells = list(book["资金明细"].values)
    xlsx_row = dict(zip(cells[0], cells[1]))
    assert str(xlsx_row["创建时间"]).replace(" ", "T").startswith("2026-10-18T14:32")
    csv_response = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    csv_row = next(csv.DictReader(StringIO(csv_response.text.lstrip("\ufeff"))))
    flow_json = json.loads(csv_row["资金明细"])[0]
    assert flow_json["创建时间"].startswith("2026-10-18T14:32")


def test_extended_numbers_and_large_cashflow_survive_order_roundtrip(seeded_client, seeded_db, headers):
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.foundation import DocumentSequence

    for key, current in (("ORDER_DG", 9999), ("CASHFLOW_IN", 99999)):
        seeded_db.scalar(select(DocumentSequence).where(DocumentSequence.sequence_key == key)).current_value = current
    seeded_db.flush()
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    seeded_db.commit()
    assert order.order_no == "DG10000"
    response = seeded_client.post(f"/api/orders/{order.id}/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "pool_id": 1, "occurred_on": "2026-10-17", "direction": "IN", "category": "OTHER", "amount": "9999999999999999.98",
    })
    assert response.status_code == 201, response.text
    assert response.json()["flow_no"] == "SR100000"
    exported = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", "keyword": order.order_no})
    assert exported.status_code == 200, exported.text
    table = parse_order_import("订单.xlsx", exported.content)["cashflows"]
    row = dict(zip(table.headers, table.rows[0].values))
    assert row["流水号"] == "SR100000"
    assert row["金额"] == "9999999999999999.98"
    file = {"file": ("订单.xlsx", exported.content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update", "sections": "cashflows"}, files=file)
    assert preview.status_code == 200, preview.text
    assert not preview.json()["rows"][0]["errors"]
    assert not preview.json()["detail_errors"]
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update", "sections": "cashflows"}, files=file)
    assert imported.status_code == 200, imported.text
    assert imported.json()["cashflows_matched"] == 1


@pytest.mark.parametrize(("pattern_name", "number"), [
    ("ORDER_NUMBER_PATTERN", "DG9223372036854775807"),
    ("STOCK_NUMBER_PATTERN", "KU_9223372036854775807"),
    ("CASHFLOW_NUMBER_PATTERN", "SR9223372036854775807"),
])
def test_import_sequence_limit_matches_database_bigint(pattern_name, number):
    from app.shared import numbering
    pattern = getattr(numbering, pattern_name)
    prefix = number[:-19]
    zero = prefix + ("0000" if prefix == "DG" else "00000")
    assert pattern.fullmatch(zero) is None
    assert pattern.fullmatch(zero + "1") is None
    assert numbering.match_sequence_number(pattern, number) is not None
    assert numbering.match_sequence_number(pattern, number[:-1] + "8") is None
    assert numbering.match_sequence_number(pattern, number + "0" * 5000) is None


def test_existing_events_match_in_one_batch(seeded_db):
    """回流已过账的运营事件时批量核对编号，不重复创建或逐行查询。"""
    from datetime import date

    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.parsing.parser import ImportRow, ImportTable
    from app.business.orders.importing.writes.events import import_events
    from app.core.security import DEV_USERS
    from app.domain.trade_models.order import OrderEvent
    from integration.shared.query_counts import count_selects

    day = date(2026, 11, 1)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=day, actor="pytest")
    rows = []
    for index in range(1, 11):
        number = f"{order.order_no}-EV-OPERATE-{index:02d}"
        seeded_db.add(OrderEvent(
            order_id=order.id, event_no=number, event_type="OPERATE", occurred_on=day,
            form_extra={"operation_type": "IMAGE"}, is_posted=True, created_by="pytest", updated_by="pytest",
        ))
        rows.append(ImportRow("操作明细", index + 1, (order.order_no, number, "运营", "更新图片", day.isoformat(), "0")))
    seeded_db.flush()
    table = ImportTable(("订单号", "事件号", "动作", "运营动作", "动作时间", "金额"), tuple(rows))
    with count_selects(seeded_db) as queries:
        result = import_events(seeded_db, {"events": table}, [], {}, DEV_USERS["admin"])
    assert result == (0, len(rows), set())
    assert sum(n for (sql, _), n in queries.items() if "from order_events" in sql.lower()) == 1


@pytest.mark.parametrize("profit", ["0", "30"])
@pytest.mark.parametrize("extension", ["xlsx", "csv"])
def test_missing_consignment_sale_price_roundtrip_keeps_actual_receipts(seeded_client, seeded_db, headers, profit, extension):
    """历史代挂未填售价时，完整回流保留未知售价和实际收入，不能凭占位零重复记账。"""
    from decimal import Decimal
    from sqlalchemy import select
    from app.business.orders.querying.amount_summaries import sale_amount
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent

    content = ("库存编号,订单号,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,库存状态,代挂利润\n"
               f"KU_00985,DG0985,代挂,admin,2026-10-01,,,2026-10-03 15:30:00,admin,,已售,{profit}\n").encode()
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                  files={"file": ("历史代挂.csv", content, "text/csv")})
    assert imported.status_code == 200, imported.text
    exported = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", "keyword": "DG0985"})
    assert exported.status_code == 200, exported.text
    files = {"file": (f"订单.{extension}", exported.content)}
    data = {"existing": "update", "sections": ["events", "cashflows"]}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200 and not preview.json()["detail_errors"], preview.text
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert result.status_code == 200, result.text
    assert result.json()["events_matched"] == 1 and result.json()["cashflows_created"] == 0
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0985"))
    sale = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).one()
    assert sale_amount("DG", [sale]) is None
    assert sale.form_extra["historical_sale_at"] == "2026-10-03T15:30:00"
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert [flow.amount for flow in flows] == ([Decimal("30")] if profit == "30" else [])
    if extension == "xlsx":
        source = load_workbook(BytesIO(exported.content))
        book = Workbook()
        book.active.title = "主订单信息"
        book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
        book.active.append(["DG0986", "2026-10-01", "代挂", "admin"])
        for name in ("操作明细", "资金明细"):
            sheet = book.create_sheet(name)
            for row in source[name].values:
                sheet.append([item.replace("DG0985", "DG0986") if isinstance(item, str) else item for item in row])
        output = BytesIO()
        book.save(output)
        restored = seeded_client.post("/api/order-imports/execute", headers=headers,
                                      data={"existing": "skip", "sections": ["events", "cashflows"]},
                                      files={"file": ("恢复.xlsx", output.getvalue())})
        assert restored.status_code == 200, restored.text
        copy = seeded_db.scalar(select(Order).where(Order.order_no == "DG0986"))
        copied_sale = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == copy.id)).one()
        assert sale_amount("DG", [copied_sale]) is None
        assert copied_sale.form_extra["historical_sale_at"] == "2026-10-03T15:30:00"
        copied_flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == copy.id)).all()
        assert [flow.amount for flow in copied_flows] == [flow.amount for flow in flows]



@pytest.mark.parametrize("day", ["2026-10-04", "2026-10-12"])
def test_imported_repurchase_starts_new_inventory_period_after_sale(seeded_client, seeded_db, headers, day):
    """已有库存的订单通过操作明细重新买入，校验上次出库日并重置库存计时。"""
    from datetime import date
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.order import Order, OrderEvent

    content = ("库存编号,订单号,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,库存状态\n"
               "KU_00985,HS0985,回收,admin,2026-10-01,80,,2026-10-10,admin,100,已售\n").encode()
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                  files={"file": ("历史回收.csv", content, "text/csv")})
    assert imported.status_code == 200, imported.text
    exported = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", "keyword": "HS0985"})
    book = load_workbook(BytesIO(exported.content))
    sheet = book["操作明细"]
    purchase = {"订单号": "HS0985", "事件号": "HS0985-EV-BUY-02", "事件顺序": 99, "动作": "BUY", "金额": 90,
                "资金账户编码": seeded_db.get(Pool, 1).code, "金额归属": "PRINCIPAL", "动作时间": day}
    sheet.append([purchase.get(cell.value) for cell in sheet[1]])
    output = BytesIO()
    book.save(output)
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update", "sections": "events"},
                                files={"file": ("订单.xlsx", output.getvalue())})
    seeded_db.expire_all()
    order = seeded_db.scalar(select(Order).where(Order.order_no == "HS0985"))
    account = seeded_db.get(Account, order.account_id)
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    if day == "2026-10-04":
        assert result.status_code == 422, result.text
        assert order.status == "COMPLETED" and account.status == "SOLD" and len(events) == 2
    else:
        assert result.status_code == 200, result.text
        assert order.status == "ACTIVE" and account.status == "WAITING" and len(events) == 3
        assert account.buy_date == account.inventory_entry_at.date() == date(2026, 10, 12)


@pytest.mark.parametrize("extension", ["xlsx", "csv"])
def test_same_name_inventory_and_cashflow_operators_keep_identity_on_export(seeded_client, seeded_db, headers, extension):
    """主表和分笔流水从各自经办人生成可回流的姓名，停用的同名者也不能替代原人。"""
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.users import User

    buyer, payer = [User(username=name, display_name="同名员工", password_hash="unused", role="OPERATOR")
                    for name in ("buy-agent", "pay-agent")]
    seeded_db.add_all([buyer, payer])
    seeded_db.flush()
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest",
                         account_snapshot={"game_account": "operator-stock"}, form_extra={"business_responsible_ids": [buyer.id]})
    _, flow = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", portion="PRINCIPAL", amount="50",
                         occurred_on=date(2026, 10, 17), actor="pytest", operator_user_ids=[buyer.id])
    flow.operator_user_ids = [payer.id]
    seeded_db.commit()
    exported = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", "keyword": order.order_no})
    assert exported.status_code == 200, exported.text
    files = {"file": (f"订单.{extension}", exported.content)}
    data = {"existing": "update", "sections": ["events", "cashflows"]}
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert result.status_code == 200, result.text
    assert result.json()["cashflows_matched"] == result.json()["events_matched"] == 1
    seeded_db.expire_all()
    assert order.form_extra["business_responsible_ids"] == [buyer.id]
    assert seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).one().operator_user_ids == [payer.id]
    if extension == "xlsx":
        readable = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "readable", "keyword": order.order_no})
        assert readable.status_code == 200, readable.text
        book = load_workbook(BytesIO(readable.content))
        for name in ("资金明细", "操作明细"):
            header, row = book[name].values
            assert row[header.index("操作人")] == "同名员工"


def test_legacy_operator_name_cannot_be_reassigned_to_an_active_namesake(seeded_db):
    from app.business.orders.importing.references.operator_reference import resolve_operators
    from app.business.orders.importing.templates.template_choices import active_template_options
    from app.core.errors import Validation
    from app.domain.users import User

    active = User(username="current-agent", display_name="同名经办人", password_hash="unused", role="OPERATOR")
    former = User(username="former-agent", display_name="同名经办人", password_hash="unused", role="OPERATOR", is_active=False)
    seeded_db.add_all([active, former])
    seeded_db.flush()
    with pytest.raises(Validation, match="在职员工"):
        resolve_operators(seeded_db, "同名经办人", {})
    options, _ = active_template_options(seeded_db)
    assert "同名经办人（current-agent）" in options and "同名经办人（former-agent）" not in options
    assert resolve_operators(seeded_db, "同名经办人（current-agent）", {}) == [active.id]


@pytest.mark.parametrize(("field", "value"), [
    ("金额", "-1"), ("金额", "1"), ("金额", ""), ("订单号", "TH0982"), ("金额归属", "利润"),
    ("结算方式", "分期"), ("historical_sale_amount_missing", "true"), ("historical_sale_amount_missing", False),
    ("historical_sale_at", None), ("historical_sale_at", "2026-10-19T00:00:00"),
    ("historical_sale_at", "2026-10-18T14:00:00+08:00"),
])
def test_missing_sale_price_marker_only_accepts_historical_consignment_zero(field, value):
    import json
    from app.business.orders.importing.parsing.event_amounts import parse_event_values
    from app.core.errors import Validation

    row = {"订单号": "DG0982", "金额": "0", "动作时间": "2026-10-18", "金额归属": "总额", "结算方式": "全款"}
    extra = {"sale_mode": "FULL", "historical_sale_amount_missing": True, "historical_sale_at": "2026-10-18T14:00:00"}
    if field in extra:
        extra[field] = value
    else:
        row[field] = value
    row["运营详情(JSON)"] = json.dumps(extra)
    with pytest.raises(Validation):
        parse_event_values("SELL", row)


@pytest.mark.parametrize("refund", ["20", "21"])
def test_imported_consignment_refunds_use_total_commission_not_sale_price(seeded_client, seeded_db, headers, refund):
    """同批退款按实际回款累计校验，不可把代挂售价当成可退金额。"""
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.order import Order
    from app.shared.orders.order_amounts import order_cashflow_profit

    code = seeded_db.get(Pool, 1).code
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["DG0982", "2026-10-17", "代挂", "admin"])
    events = book.create_sheet("操作明细")
    events.append(["订单号", "事件号", "动作", "动作时间", "金额", "金额归属", "资金账户编码", "退款关联事件号", "原因", "运营详情(JSON)"])
    sale = "DG0982-EV-SELL-01"
    events.append(["DG0982", sale, "SELL", "2026-10-18", "1000", "GROSS", code, None, None,
                   '{"sale_mode":"FULL","historical_sale_at":"2026-10-18T14:00:00"}'])
    flows = book.create_sheet("资金明细")
    flows.append(["订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型", "来源编号"])
    flows.append(["DG0982", "SR07890", "SELL", "收入", "30", "2026-10-18", code, "DG_REVENUE", "ORDER_EVENT", sale])
    for index, amount in enumerate(("10", refund), 1):
        cancel = f"DG0982-EV-CANCEL-0{index}"
        events.append(["DG0982", cancel, "CANCEL", "2026-10-19", amount, "GROSS", code, sale, "代挂退回"])
        flows.append(["DG0982", f"ZC0789{index}", "CANCEL", "支出", amount, "2026-10-19", code, "REFUND", "ORDER_EVENT", cancel])
    output = BytesIO()
    book.save(output)
    files = {"file": ("订单.xlsx", output.getvalue())}
    data = {"existing": "skip", "sections": ["events", "cashflows"]}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0982"))
    if refund == "21":
        assert any("退款" in error["message"] for error in preview.json()["detail_errors"]), preview.text
        assert result.status_code == 422 and order is None, result.text
    else:
        assert not preview.json()["detail_errors"]
        assert result.status_code == 200 and order.status == "ACTIVE", result.text
        assert order_cashflow_profit(seeded_db, order.id) == 0


def _check_funding_import(client, headers, content, *, existing="update", valid=True, rebates=True):
    files = {"file": ("订单.xlsx", content)}
    data = {"existing": existing, "sections": ["events", "cashflows"] + (["rebates"] if rebates else [])}
    preview = client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    result = client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    if valid:
        assert not preview.json()["detail_errors"], preview.text
        assert result.status_code == 200, result.text
    else:
        assert any("手工流水" in item["message"] for item in preview.json()["detail_errors"]), preview.text
        assert result.status_code == 422, result.text
    return result.json()


@pytest.mark.parametrize("scenario", ["initial", "category", "rebate_first", "manual_first", "inactive"])
def test_full_import_preserves_cost_category_pool_and_manual_number(seeded_client, seeded_db, headers, scenario):
    """完整回流匹配建单费用、小写类别和历史停用账户，同批返点不得占用指定手工号。"""
    from datetime import date
    from sqlalchemy import select
    from app.domain.foundation import Pool, DocumentSequence
    from app.domain.enums import SequenceKey
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.finance.rebates.rebate_create import create_rebate

    pack = {"form_extra": {"business_responsible_ids": [1]}, "order_type": "HS", "trade_date": "2026-10-17", "account_snapshot": {"game_account": "initial-expense"},
            "initial_buy": {"amount": "100", "occurred_on": "2026-10-17", "pool_id": 1}}
    if scenario == "initial":
        pack.update(initial_costs=[{"amount": "15", "occurred_on": "2026-10-17", "pool_id": 1}])
    response = seeded_client.post("/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex}, json=pack)
    assert response.status_code == 201, response.text
    order = seeded_db.get(Order, response.json()["id"])

    def rebate():
        create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL", amount="12.50",
                      collected_on=date(2026, 10, 18), actor="pytest", note="渠道返点")
        seeded_db.commit()

    if scenario == "rebate_first":
        rebate()
    if scenario != "initial":
        manual = seeded_client.post(f"/api/orders/{order.id}/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"pool_id": 1, "occurred_on": "2026-10-17", "direction": "IN", "amount": "10",
                  "category": "tip_01" if scenario == "category" else "OTHER", "note": "手工收入"})
        assert manual.status_code == 201, manual.text
    if scenario == "manual_first":
        rebate()
    if scenario == "inactive":
        seeded_db.get(Pool, 1).status = "DISABLED"
        seeded_db.commit()
    exp = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", "keyword": order.order_no})
    assert exp.status_code == 200
    if scenario not in ("manual_first", "rebate_first"):
        result = _check_funding_import(seeded_client, headers, exp.content)
        assert result["cashflows_matched"] == 2 and result["cashflows_created"] == 0
        if scenario in {"initial", "inactive"}:
            modified = load_workbook(BytesIO(exp.content))
            sheet = modified["资金明细"]
            columns = {cell.value: cell.column for cell in sheet[1]}
            target_type = "ORDER" if scenario == "initial" else "MANUAL"
            row = next(idx for idx in range(2, sheet.max_row + 1)
                       if sheet.cell(idx, columns["来源类型"]).value == target_type)
            sheet.cell(row, columns["流水号"]).value = "ZC09899" if scenario == "initial" else "SR09899"
            output = BytesIO()
            modified.save(output)
            rejected = seeded_client.post("/api/order-imports/execute", headers=headers,
                data={"existing": "update", "sections": ["events", "cashflows", "rebates"]},
                files={"file": ("订单.xlsx", output.getvalue())})
            assert rejected.status_code == 422 and ("建单费用" if scenario == "initial" else "停用") in rejected.text
            assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()) == 2
        return

    current = seeded_db.scalar(select(DocumentSequence.current_value).where(
        DocumentSequence.sequence_key == SequenceKey.CASHFLOW_IN.value))
    wb = load_workbook(BytesIO(exp.content))
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["HS0985", "2026-10-17", "回收", "admin"])
    for title in ("操作明细", "资金明细", "返点明细"):
        sheet = book.create_sheet(title)
        for cells in wb[title].values:
            row = [cell.replace(order.order_no, "HS0985") if isinstance(cell, str) else cell for cell in cells]
            if title == "资金明细" and row[0] == "HS0985":
                row[1] = f"SR{current + int(row[1][2:]):05d}" if row[1].startswith("SR") else "ZC09850"
            sheet.append(row)
    out = BytesIO()
    book.save(out)
    _check_funding_import(seeded_client, headers, out.getvalue(), existing="skip")
    target = seeded_db.scalar(select(Order).where(Order.order_no == "HS0985"))
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == target.id)).all()
    assert len(flows) == 3
    assert next(f for f in flows if f.source_type == "MANUAL").flow_no == f"SR{current + int(manual.json()['flow_no'][2:]):05d}"


@pytest.mark.parametrize("source", ["manual", "event", "manual_fake_rebate"])
def test_import_rejects_manual_sale_and_rebate_without_source(seeded_client, seeded_db, headers, source):
    """交易和返点不能伪装手工收入重复计利，预检和执行一致，非法整单回滚。"""
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.order import Order
    from app.shared.orders.order_amounts import order_cashflow_profit

    pool = seeded_db.get(Pool, 1)
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["TH0986", "2026-10-01", "提号", "admin"])
    events = book.create_sheet("操作明细")
    events.append(["订单号", "事件号", "动作", "动作时间", "金额", "金额归属", "资金账户编码"])
    events.append(["TH0986", "TH0986-EV-BUY-01", "BUY", "2026-10-01", "80", "本金", pool.code])
    events.append(["TH0986", "TH0986-EV-SELL-01", "SELL", "2026-10-03", "100", "总额", pool.code])
    flows = book.create_sheet("资金明细")
    flows.append(["订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型", "来源编号"])
    flows.append(["TH0986", "ZC09860", "BUY", "支出", "80", "2026-10-01", pool.code,
                  "TH_DIRECT_COST", "ORDER_EVENT", "TH0986-EV-BUY-01"])
    flows.append(["TH0986", "SR09860", "SELL", "收入", "100", "2026-10-03", pool.code, "TH_REVENUE",
                  "MANUAL" if source == "manual" else "ORDER_EVENT", "" if source == "manual" else "TH0986-EV-SELL-01"])
    if source == "manual_fake_rebate":
        flows.append(["TH0986", "SR09861", "REBATE", "收入", "20", "2026-10-03", pool.code, "REBATE_INCOME", "MANUAL", ""])
    out = BytesIO()
    book.save(out)
    _check_funding_import(seeded_client, headers, out.getvalue(), existing="skip", valid=source == "event", rebates=False)
    order = seeded_db.scalar(select(Order).where(Order.order_no == "TH0986"))
    if source == "event":
        assert order_cashflow_profit(seeded_db, order.id) == 20
    else:
        assert order is None
