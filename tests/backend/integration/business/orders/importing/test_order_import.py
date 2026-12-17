"""ORDERIMPORT-06 订单导入创建与更新。"""
from __future__ import annotations

from uuid import uuid4

from io import BytesIO
import pytest
from integration.shared.execution_snapshot import event_original
from openpyxl import Workbook
from openpyxl import load_workbook
from app.business.orders.importing.parsing.parser import parse_order_import


def test_batch_import_reuses_locked_orders(seeded_db):
    from datetime import date
    from sqlalchemy import event, select
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.execute import execute_order_import
    from app.core.security import CurrentUser
    from app.domain.users import User

    orders = [create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest") for _ in range(3)]
    seeded_db.commit()
    admin = seeded_db.scalar(select(User).where(User.username == "admin"))
    user = CurrentUser.build(id=admin.id, username="admin", roles=["ADMIN"], owner_scope="ALL")
    content = ("订单号,业务类型,订单备注\n" + "".join(f"{order.order_no},代挂,批量备注\n" for order in orders)).encode()
    single_order_queries = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if "from orders where orders.order_no = " in sql:
            single_order_queries.append(sql)
    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", capture)
    try:
        result = execute_order_import(seeded_db, parse_order_import("订单.csv", content), existing="update", sections=set(), user=user)
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert result["updated"] == 3
    assert all(order.note == "批量备注" for order in orders)
    assert not single_order_queries


def test_batch_import_resolves_repeated_operator_once_per_stage(seeded_db):
    from datetime import date
    from sqlalchemy import event, select
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.execute import execute_order_import
    from app.core.security import CurrentUser
    from app.domain.users import User

    orders = [create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest") for _ in range(3)]
    seeded_db.commit()
    admin = seeded_db.scalar(select(User).where(User.username == "admin"))
    user = CurrentUser.build(id=admin.id, username="admin", roles=["ADMIN"], owner_scope="ALL")
    content = ("订单号,业务类型,入库操作人\n" + "".join(f"{order.order_no},代挂,admin\n" for order in orders)).encode()
    lookups = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if "from users" in sql and "users.username in" in sql and "users.display_name in" in sql:
            lookups.append(sql)
    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", capture)
    try:
        result = execute_order_import(seeded_db, parse_order_import("订单.csv", content), existing="update", sections=set(), user=user)
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert result["updated"] == 3
    assert all(order.form_extra["business_responsible_ids"] == [admin.id] for order in orders)
    assert len(lookups) <= 4


def test_import_result_requires_inventory_count():
    from pydantic import ValidationError
    from app.business.orders.importing.schemas import ImportResultOut

    result = {
        "batch_id": 1, "created": 0, "updated": 0, "skipped": 0,
        "events_created": 0, "events_matched": 0, "cashflows_created": 0,
        "cashflows_matched": 0, "cashflows_renumbered": [],
        "rebates_created": 0, "rebates_updated": 0, "rows": [],
    }
    with pytest.raises(ValidationError, match="inventories_created"):
        ImportResultOut.model_validate(result)


def test_import_derives_order_date_from_inventory_entry_without_shifting_financial_dates(seeded_client, seeded_db, headers):
    from datetime import date
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="自动业务日期账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "库存编号,订单号,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售出金额\n"
        "KU_00951,HS0951,回收,admin,2026-07-30 10:25:00,100,,2026-08-03,150\n"
    ).encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "skip"}, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["rows"][0]["action"] == "create", preview.text
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"}, files=files)
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "HS0951"))
    assert order.trade_date == date(2026, 7, 30)
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id).order_by(Cashflow.occurred_on)).all()
    assert [(flow.direction, flow.occurred_on, int(flow.amount)) for flow in flows] == [
        ("OUT", date(2026, 7, 30), 100), ("IN", date(2026, 8, 3), 150),
    ]


def test_import_without_inventory_entry_uses_order_creation_date(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.order import Order

    content = (
        "库存编号,订单号,业务类型,入库操作人,入库时间,回收价,提号价\n"
        "KU_00952,DG0952,代挂,admin,,,\n"
    ).encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"}, files=files)
    assert preview.status_code == 200, preview.text
    row = preview.json()["rows"][0]
    assert row["action"] == "create" and any("入库时间" in warning for warning in row["warnings"])
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"}, files=files)
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0952"))
    account = seeded_db.get(Account, order.account_id)
    assert order.trade_date == account.inventory_entry_at.date() == order.created_at.date()


def test_new_order_import_rejects_removed_business_date_column(seeded_client, headers):
    content = "订单号,业务日期,业务类型,入库时间\nDG0955,2026-07-29,代挂,2026-07-30\n".encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert preview.status_code == 200, preview.text
    assert any("业务日期" in error for error in preview.json()["rows"][0]["errors"])


def test_import_rejects_time_suffix_in_custom_date(seeded_client, seeded_db, headers):
    from datetime import date, datetime
    from app.domain.lists import ListCustomColumn
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(order_type_code="DG", field_key="handover_date", label="交接日期",
                                 field_type="DATE", options=[], section="BUSINESS",
                                 is_custom=True, is_active=True, required=False, sort_order=950))
    seeded_db.add(ListCustomColumn(scope="LEDGER", column_key="extra:handover_date", source_key="handover_date",
                                  label="交接日期", field_type="DATE", value_labels={}))
    seeded_db.commit()
    content = "订单号,业务类型,交接日期\nDG0950,代挂,2026-10-17 12:30:00\n".encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert preview.status_code == 200
    assert any("交接日期" in error for error in preview.json()["rows"][0]["errors"])
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "主订单信息"
    sheet.append(["订单号", "业务类型", "交接日期"])
    sheet.append(["DG0951", "代挂", date(2026, 10, 17)])
    sheet.append(["DG0952", "代挂", datetime(2026, 10, 17, 12, 30)])
    sheet.append(["DG0953", "代挂", datetime(2026, 10, 17, 0, 0)])
    sheet.append(["DG0954", "代挂", datetime(2026, 10, 17, 12, 30)])
    sheet["C5"].number_format = "yyyy-mm-dd"
    output = BytesIO()
    workbook.save(output)
    result = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert result.status_code == 200
    assert not result.json()["rows"][0]["errors"]
    for row in result.json()["rows"][1:]:
        assert any("交接日期" in error for error in row["errors"])


def test_imports_and_updates_configured_order_columns_with_typed_values(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.foundation import AuditLog
    from app.domain.lists import ListCustomColumn
    from app.domain.trade_models.order import Order
    from app.domain.trade_models.form_config import OrderFormField

    for key, label, kind, options, section in (
        ("priority_note", "备注级别", "TEXT", [], "BUSINESS"),
        ("priority_level", "优先等级", "SELECT", [{"value": "HIGH", "label": "高"}, {"value": "LOW", "label": "低"}], "BUSINESS"),
        ("account_tag", "账号标签", "TEXT", [], "ACCOUNT_PRODUCT"),
    ):
        seeded_db.add(OrderFormField(order_type_code="DG", field_key=key, label=label,
                                     field_type=kind, options=options, section=section,
                                     is_custom=True, is_active=True, required=False, sort_order=950))
        seeded_db.add(ListCustomColumn(scope="LEDGER", column_key=f"extra:{key}", source_key=key,
                                      label=label, field_type=kind,
                                      value_labels={item["value"]: item["label"] for item in options}))
    seeded_db.commit()

    def submit(choice, note, level):
        content = f"订单号,入库时间,业务类型,游戏账号/产品,备注级别,优先等级,账号标签\nDG0950,2026-10-17,代挂,历史账号,{note},{level},账号历史标签\n".encode()
        return seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": choice},
                                  files={"file": ("订单.csv", content, "text/csv")})

    created = submit("skip", "普通", "高")
    assert created.status_code == 200, created.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0950"))
    seeded_db.refresh(order)
    assert order.form_extra["priority_note"] == "普通"
    assert order.form_extra["priority_level"] == "HIGH"
    fetched = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["form_extra"]["priority_level"] == "HIGH"
    assert "extra_values" not in fetched.json()
    assert fetched.json()["account_snapshot"]["extra_values"]["account_tag"] == "账号历史标签"

    updated = submit("update", "已复核", "低")
    assert updated.status_code == 200, updated.text
    seeded_db.refresh(order)
    assert order.form_extra["priority_note"] == "已复核"
    assert order.form_extra["priority_level"] == "LOW"
    listed = seeded_client.get("/api/orders", headers=headers, params={"keyword": "DG0950"})
    assert listed.status_code == 200, listed.text
    assert listed.json()["items"][0]["extra_values"]["account_tag"] == "账号历史标签"
    assert listed.json()["items"][0]["extra_values"]["priority_level"] == "LOW"
    assert "form_extra" not in listed.json()["items"][0]
    for extension in ("csv", "xlsx"):
        exported = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", **{"keyword": "DG0950"}})
        assert exported.status_code == 200, exported.text
        table = parse_order_import(f"订单.{extension}", exported.content)["main"]
        row = dict(zip(table.headers, table.rows[0].values))
        assert row["账号标签"] == "账号历史标签"
        assert row["优先等级"] == "低"
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "order", AuditLog.entity_id == order.order_no,
                                                    AuditLog.action == "ORDER_UPDATE").order_by(AuditLog.id.desc()))
    assert audit.before_json["form_extra"] == {"priority_note": "普通", "priority_level": "HIGH"}
    assert audit.after_json["form_extra"] == {"priority_note": "已复核", "priority_level": "LOW"}


def test_ledger_custom_account_field_uses_current_inventory_value(seeded_client, seeded_db, headers):
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.domain.lists import ListCustomColumn
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(order_type_code="DG", field_key="account_tag", label="账号标签",
                                 field_type="TEXT", options=[], section="ACCOUNT_PRODUCT",
                                 is_custom=True, is_active=True, required=False, sort_order=950))
    seeded_db.add(ListCustomColumn(scope="LEDGER", column_key="extra:account_tag", source_key="account_tag",
                                  label="账号标签", field_type="TEXT"))
    seeded_db.flush()
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest",
                         account_snapshot={"game_account": "库存自定义字段", "extra_values": {"account_tag": "旧标签"}})
    account = seeded_db.get(Account, order.account_id)
    account.form_extra = {"account_tag": "库存当前标签"}
    seeded_db.commit()

    listed = seeded_client.get("/api/orders", headers=headers, params={"keyword": order.order_no})
    assert listed.status_code == 200, listed.text
    assert listed.json()["items"][0]["extra_values"]["account_tag"] == "库存当前标签"
    inventory = seeded_client.get("/api/stocks/inventory/ledger", headers=headers, params={"keyword": "库存自定义字段", "include_images": False})
    assert inventory.status_code == 200, inventory.text
    assert inventory.json()["items"][0]["order"]["extra_values"]["account_tag"] == "库存当前标签"
    exported = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200, exported.text
    table = parse_order_import("订单.csv", exported.content)["main"]
    assert dict(zip(table.headers, table.rows[0].values))["账号标签"] == "库存当前标签"


def test_import_uses_actual_dates_for_elapsed_time(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="在手时间测试账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润\n"
        "KU_00888,HS0988,自营,回收,admin,2026-10-01 08:30:00,100,,2026-10-03,admin,150,\n"
    ).encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "skip"}, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["rows"][0]["action"] == "create"
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"}, files=files)
    assert result.status_code == 200, result.text
    listed = seeded_client.get("/api/orders", headers=headers, params={"keyword": "HS0988"})
    assert listed.status_code == 200
    assert listed.json()["items"][0]["in_hand_time"] == "1天15小时30分"


def test_import_preserves_sale_clock_time_for_elapsed_time(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="精确售卖时间账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润\n"
        "KU_00881,HS0981,自营,回收,admin,2026-10-01 08:30:00,0,,2026-10-01 14:35:45,admin,150,\n"
        "KU_00882,TH0982,分销,提号,admin,2026-10-01 08:30:00,,0,2026-10-01 08:30:00,admin,100,\n"
        "KU_00883,DG0983,分销,代挂,admin,2026-10-01 08:30:00,,,2026-10-01 09:30:00,admin,100,0\n"
    ).encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"}, files=files)
    assert result.status_code == 200, result.text
    listed = seeded_client.get("/api/orders", headers=headers, params={"limit": 500})
    assert listed.status_code == 200
    orders = {item["order_no"]: item for item in listed.json()["items"]}
    assert (orders["HS0981"]["sale_at"], orders["HS0981"]["in_hand_time"]) == ("2026-10-01T14:35:45", "6小时5分")
    assert (orders["TH0982"]["sale_at"], orders["TH0982"]["in_hand_time"]) == ("2026-10-01T08:30:00", "0分")
    assert (orders["DG0983"]["sale_at"], orders["DG0983"]["in_hand_time"]) == ("2026-10-01T09:30:00", "1小时")

    from datetime import date
    from sqlalchemy import select
    from app.business.orders.editing.mutations import update_order
    from app.domain.trade_models.order import Order

    order = seeded_db.scalar(select(Order).where(Order.order_no == "HS0981"))
    update_order(seeded_db, order.id, actor="pytest", trade_date=date(2026, 10, 2))
    seeded_db.commit()
    shifted = seeded_client.get("/api/orders", headers=headers, params={"keyword": "HS0981"})
    assert shifted.json()["items"][0]["sale_at"] == "2026-10-02T14:35:45"


@pytest.mark.parametrize(("selected", "duration", "edit_extra"), [
    ("2026-10-02T15:10:00", "1天6小时40分", False),
    ("2026-10-01T15:10:00", "6小时40分", True),
])
def test_editing_imported_sale_time_updates_order_elapsed_time(seeded_client, seeded_db, headers, selected, duration, edit_extra):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order, OrderEvent
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="修改售卖时间账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "库存编号,订单号,业务类型,入库操作人,入库时间,回收价,售卖时间,售出金额\n"
        "KU_00884,HS0984,回收,admin,2026-10-01 08:30:00,100,2026-10-01 14:35:00,150\n"
    ).encode()
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert imported.status_code == 200, imported.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "HS0984"))
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
    edit = {"id": event.id, "expected_amount": "150", "amount": "150", "occurred_at": selected,
            "expected": event_original(seeded_db, event.id, "occurred_at")}
    if edit_extra:
        edit["expected"].update(event_original(seeded_db, event.id, "form_extra"))
        edit["form_extra"] = {**event.form_extra, "bound_phone_owner": "新绑定人"}
    edited = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [edit]})
    assert edited.status_code == 200, edited.text
    listed = seeded_client.get("/api/orders", headers=headers, params={"keyword": "HS0984"})
    item = listed.json()["items"][0]
    assert (item["sale_at"], item["in_hand_time"]) == (selected, duration)
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    assert detail["detail_view"]["lifecycle"]["sold_at"] == selected


def test_import_preserves_required_business_operator_instead_of_guessing(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order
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
    def submit(path, operator):
        content = f"订单号,入库时间,业务类型,入库操作人\nDG0982,2026-10-17,代挂,{operator}\n".encode()
        return seeded_client.post(f"/api/order-imports/{path}", headers=headers, data={"existing": "skip"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    missing = submit("preview", "")
    assert missing.status_code == 200
    assert any("操作人" in error for error in missing.json()["rows"][0]["errors"])
    response = submit("execute", user.username)
    assert response.status_code == 200, response.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0982"))
    assert order.form_extra["business_responsible_ids"] == [user.id]


def test_import_maps_inventory_operators_to_each_order_type(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order
    from app.domain.users import User
    from app.settings.field_definitions.catalog_seed import seed_business_responsible_fields

    seed_business_responsible_fields(seeded_db, actor="pytest")
    first = seeded_db.scalar(select(User).where(User.username == "admin"))
    second = User(username="import_employee", display_name="导入员工", password_hash="test", role="OPERATOR")
    seeded_db.add(second)
    seeded_db.commit()
    content = (
        "订单号,入库时间,业务类型,入库操作人\n"
        "HS0983,2026-10-17,回收,admin、导入员工\n"
        "TH0983,2026-10-17,提号,admin、导入员工\n"
        "DG0983,2026-10-17,代挂,admin、导入员工\n"
    ).encode()
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 3
    orders = seeded_db.scalars(select(Order).where(Order.order_no.in_(["HS0983", "TH0983", "DG0983"]))).all()
    assert len(orders) == 3
    assert all(order.form_extra["business_responsible_ids"] == [first.id, second.id] for order in orders)


@pytest.mark.parametrize("value", ["原操作人", ""])
@pytest.mark.parametrize("existing", ["skip", "update"])
def test_new_order_import_rejects_readonly_business_operator_column(seeded_client, seeded_db, headers, value, existing):
    content = (
        "订单号,入库时间,业务类型,业务操作人,入库操作人\n"
        f"DG0984,2026-10-17,代挂,{value},admin\n"
    ).encode()
    response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": existing},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    assert response.json()["rows"][0]["action"] == "error"
    assert any("仅可用于更新已有订单" in error and "业务操作人" in error for error in response.json()["rows"][0]["errors"])


@pytest.mark.parametrize("value", ["9999天", ""])
@pytest.mark.parametrize("existing", ["skip", "update"])
def test_new_order_import_rejects_readonly_elapsed_time_column(seeded_client, headers, value, existing):
    content = (
        "订单号,入库时间,业务类型,入库操作人,在手时间\n"
        f"DG0984,2026-10-17,代挂,admin,{value}\n"
    ).encode()
    response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": existing},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    assert response.json()["rows"][0]["action"] == "error"
    assert any("在手时间" in error for error in response.json()["rows"][0]["errors"])


def test_historical_import_handles_zero_cost_and_unsold_orders(seeded_client, seeded_db, headers):
    from decimal import Decimal
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order

    create_pool(seeded_db, name="零成本默认账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "订单号,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润\n"
        "HS0964,回收,admin,2026-10-01,0,,2026-10-03,admin,100,\n"
        "HS0965,回收,admin,2026-10-01,45,,,,,\n"
    ).encode()
    result = seeded_client.post("/api/order-imports/execute", headers=headers,
                                data={"pool_id": 1, "existing": "skip"}, files={"file": ("订单.csv", content, "text/csv")})
    assert result.status_code == 200, result.text
    sold = seeded_db.scalar(select(Order).where(Order.order_no == "HS0964"))
    unsold = seeded_db.scalar(select(Order).where(Order.order_no == "HS0965"))
    assert sold.status == "COMPLETED" and unsold.status == "ACTIVE"
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[sold.id, unsold.id]) == {
        sold.id: Decimal("100"), unsold.id: Decimal("-45"),
    }
    unsold_flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == unsold.id)).all()
    assert [(flow.direction, flow.amount) for flow in unsold_flows] == [("OUT", Decimal("45"))]


def test_historical_import_verifies_order_status_against_sale(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="状态核验默认账户", actor="pytest", is_default=True)
    seeded_db.commit()
    header = "订单号,业务类型,入库操作人,入库时间,回收价,售卖时间,售卖操作人,售出金额,代挂利润,订单状态\n"
    good = (header + "HS0968,回收,admin,2026-10-01,100,2026-10-03,admin,150,,已完成\n"
                     "HS0969,回收,admin,2026-10-01,45,,,,,进行中\n").encode()
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                files={"file": ("订单.csv", good, "text/csv")})
    assert result.status_code == 200, result.text
    statuses = dict(seeded_db.execute(select(Order.order_no, Order.status).where(
        Order.order_no.in_(["HS0968", "HS0969"]))).all())
    assert statuses == {"HS0968": "COMPLETED", "HS0969": "ACTIVE"}
    bad = (header + "HS0970,回收,admin,2026-10-01,100,2026-10-03,admin,150,,进行中\n").encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                 files={"file": ("订单.csv", bad, "text/csv")})
    assert preview.status_code == 200
    assert any("订单状态" in error for error in preview.json()["rows"][0]["errors"])


def test_historical_inventory_is_created_and_business_references_are_audited(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.foundation import AuditLog
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="历史业务核验账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,库存状态,代挂利润\n"
        "KU_00123,TH0972,分销,提号,admin,2026-10-01,,100,2026-10-03,admin,150,已售,\n"
    ).encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "skip"}, files=files)
    assert preview.status_code == 200, preview.text
    row = preview.json()["rows"][0]
    assert row["action"] == "create" and any("库存" in warning for warning in row["warnings"])
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"}, files=files)
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "TH0972"))
    account = seeded_db.get(Account, order.account_id)
    assert (account.stock_no, account.business_mode, account.inventory_type) == ("KU_00123", "DISTRIBUTION", "PICKUP")
    assert (account.status, account.inventory_status, account.game_account) == ("SOLD", "OUT_OF_STOCK", None)
    assert account.cost_amount == 100
    assert account.inventory_entry_at.isoformat() == "2026-10-01T00:00:00"
    listed = seeded_client.get("/api/orders", headers=headers, params={"keyword": "TH0972"})
    assert listed.status_code == 200
    assert listed.json()["items"][0]["business_operator"] == "admin"
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "order", AuditLog.entity_id == "TH0972",
                                                    AuditLog.action == "ORDER_CREATE"))
    assert audit.after_json["historical_import_reference"] == {
        "库存编号": "KU_00123", "业务模式": "分销", "库存状态": "已售",
    }
    inconsistent = content.replace(b"TH0972", b"TH0973").replace("已售,".encode(), "在库,".encode())
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                 files={"file": ("订单.csv", inconsistent, "text/csv")})
    assert preview.status_code == 200
    assert any("库存状态" in error for error in preview.json()["rows"][0]["errors"])
    wrong_mode = content.replace(b"TH0972", b"TH0974").replace("分销,提号".encode(), "自营,提号".encode())
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                 files={"file": ("订单.csv", wrong_mode, "text/csv")})
    assert preview.status_code == 200
    assert any("业务模式" in error for error in preview.json()["rows"][0]["errors"])


def test_historical_inventory_state_is_derived_from_sale_and_preserves_entry_time(seeded_client, seeded_db, headers):
    from datetime import datetime
    from sqlalchemy import select
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="库存状态测试账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,游戏账号/产品,售卖时间,售卖操作人,售出金额,库存状态,代挂利润\n"
        "KU_00321,HS0971,自营,回收,admin,2026-10-02 08:30:00,100,,在库账号,,,,,\n"
        "KU_00322,DG0971,分销,代挂,admin,2026-10-02 09:45:00,0,0,,2026-10-03,admin,100,,20\n"
    ).encode()
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                files={"file": ("订单.csv", content, "text/csv")})
    assert result.status_code == 200, result.text
    orders = {item.order_no: item for item in seeded_db.scalars(select(Order).where(Order.order_no.in_(["HS0971", "DG0971"]))).all()}
    hs, dg = (seeded_db.get(Account, orders[number].account_id) for number in ("HS0971", "DG0971"))
    assert (hs.status, hs.inventory_status, hs.inventory_entry_at, hs.cost_amount) == ("WAITING", "IN_STOCK", datetime(2026, 10, 2, 8, 30), 100)
    assert (dg.status, dg.inventory_status, dg.inventory_entry_at, dg.cost_amount) == ("SOLD", "OUT_OF_STOCK", datetime(2026, 10, 2, 9, 45), 0)
    assert dg.game_account is None


def test_inventory_import_rejects_changed_action_after_lock(seeded_client, seeded_db, headers, monkeypatch):
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing import execute
    from app.business.orders.importing.inventory import create_order_inventory

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest", imported_order_no="DG9999", bind_inventory=False)
    seeded_db.commit()
    original_preview = execute.preview_order_import
    calls = 0

    def preview_with_interleaving(session, *args, **kwargs):
        nonlocal calls
        result = original_preview(session, *args, **kwargs)
        calls += 1
        if calls == 2:
            current = session.get(type(order), order.id)
            create_order_inventory(session, current, {}, actor="other", finance=None, existing_order=True)
            session.flush()
        return result

    monkeypatch.setattr(execute, "preview_order_import", preview_with_interleaving)
    content = f"库存编号,订单号,业务类型,业务模式,入库时间,回收价,提号价\n,{order.order_no},代挂,分销,2026-10-17,,\n".encode()
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "inventory"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 422, response.text
    assert "导入期间订单状态发生变化" in response.text


def test_add_inventory_to_existing_orders_without_recreating_financial_records(seeded_client, seeded_db, headers):
    from decimal import Decimal
    from sqlalchemy import func, select
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.settings.field_definitions.pools import create_pool
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order

    create_pool(seeded_db, name="补库存测试账户", actor="pytest", is_default=True)
    seeded_db.commit()
    data = ("订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润\n"
            "TH0976,分销,提号,admin,2026-10-01,,100,2026-10-03,admin,150,\n").encode()
    assert seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"},
                              files={"file": ("订单.csv", data, "text/csv")}).status_code == 200
    order = seeded_db.scalar(select(Order).where(Order.order_no == "TH0976"))
    assert order.account_id is None
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == Decimal("50")
    events_before = seeded_db.scalar(select(func.count()).select_from(OrderEvent))
    flows_before = seeded_db.scalar(select(func.count()).select_from(Cashflow))
    enriched = data.replace("订单号,".encode(), "库存编号,订单号,".encode(), 1).replace(b"TH0976,", b"KU_00421,TH0976,", 1)
    files = {"file": ("订单.csv", enriched, "text/csv")}
    changed = enriched.replace(b",150,", b",151,")
    mismatch = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "inventory"},
                                  files={"file": ("订单.csv", changed, "text/csv")})
    assert mismatch.status_code == 200
    assert any("事件与原表不一致" in error for error in mismatch.json()["rows"][0]["errors"])
    assert order.account_id is None
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "inventory"}, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["rows"][0]["action"] == "inventory"
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "inventory"}, files=files)
    assert result.status_code == 200, result.text
    assert result.json()["inventories_created"] == 1
    seeded_db.refresh(order)
    account = seeded_db.get(Account, order.account_id)
    assert (account.stock_no, account.status, account.inventory_status, account.cost_amount) == ("KU_00421", "SOLD", "OUT_OF_STOCK", 100)
    assert seeded_db.scalar(select(func.count()).select_from(OrderEvent)) == events_before
    assert seeded_db.scalar(select(func.count()).select_from(Cashflow)) == flows_before
    repeat = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "inventory"}, files=files)
    assert repeat.status_code == 200, repeat.text
    assert repeat.json()["inventories_created"] == 0 and repeat.json()["skipped"] == 1


def test_inventory_import_rejects_duplicate_stock_numbers_before_any_writes(seeded_client, seeded_db, headers):
    from sqlalchemy import func, select
    from app.domain.trade_models.account import Account
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="库存编号冲突账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = ("库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价\n"
               "KU_00333,HS0977,自营,回收,admin,2026-10-01,100,\n"
               "KU_00333,TH0977,分销,提号,admin,2026-10-01,,200\n").encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"}, files=files)
    assert preview.status_code == 200
    assert all(any("库存编号" in error for error in row["errors"]) for row in preview.json()["rows"])
    execute = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"}, files=files)
    assert execute.status_code == 422
    assert seeded_db.scalar(select(func.count()).select_from(Account)) == 0


def test_inventory_import_rejects_duplicate_unsold_game_accounts(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="重复在库账号测试账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = ("库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,游戏账号/产品\n"
               "KU_00334,HS0978,自营,回收,admin,2026-10-01,100,,相同账号\n"
               "KU_00335,TH0978,分销,提号,admin,2026-10-01,,200,相同账号\n").encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert preview.status_code == 200
    assert all(any("账号" in error and "在库" in error for error in row["errors"]) for row in preview.json()["rows"])


def test_inventory_import_rejects_an_account_already_in_stock(seeded_client, seeded_db, headers):
    from app.business.inventory.account_create import create_account
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="已有库存测试账户", actor="pytest", is_default=True)
    create_account(seeded_db, game_account="已有未售账号", actor="pytest", business_mode="SELF", inventory_type="RECOVERY")
    seeded_db.commit()
    content = ("库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,游戏账号/产品\n"
               "KU_00999,HS0979,自营,回收,admin,2026-10-01,100,,已有未售账号\n").encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert preview.status_code == 200
    assert any("账号" in error and "在库" in error for error in preview.json()["rows"][0]["errors"])


def test_existing_order_import_checks_current_account_instead_of_old_snapshot(seeded_client, seeded_db, headers):
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.account import Account
    from app.settings.field_definitions.game_types import create_game_type

    game = create_game_type(seeded_db, name="历史游戏", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest",
                         account_snapshot={"game_account": "快照账号", "game_type": game.value})
    seeded_db.get(Account, order.account_id).game_type = None
    seeded_db.commit()
    content = (f"订单号,业务类型,游戏账号/产品,游戏/产品类型,订单备注\n"
               f"{order.order_no},回收,快照账号,{game.value},导入备注\n").encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update"},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert preview.status_code == 200
    assert any("游戏/产品类型" in message for message in preview.json()["rows"][0]["errors"])
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update"},
                                files={"file": ("订单.csv", content, "text/csv")})
    assert result.status_code == 422
    seeded_db.refresh(order)
    assert order.note is None


def test_new_order_import_resolves_game_and_channel_labels_to_codes(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.game_types import create_game_type

    game = create_game_type(seeded_db, name="导入游戏", channel_regions=[{"label": "安卓一区"}], actor="pytest")
    content = ("订单号,入库时间,业务类型,游戏账号/产品,游戏/产品类型,渠道 / 区服\n"
               "DG0955,2026-10-17,代挂,导入账号,导入游戏,安卓一区\n").encode()
    result = seeded_client.post("/api/order-imports/execute", headers=headers,
                                data={"existing": "skip", "sections": "details"},
                                files={"file": ("订单.csv", content, "text/csv")})
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0955"))
    assert order.account_snapshot["game_type"] == game.value
    assert order.account_snapshot["channel_region"] == game.channel_regions[0]["value"]
    assert order.account_snapshot["game_type_label"] == "导入游戏"
    assert order.account_snapshot["channel_region_label"] == "安卓一区"


def test_execute_creates_unbound_orders_reserves_numbers_and_is_idempotent_on_skip(seeded_client, seeded_db, headers):
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.game_types import create_game_type

    game = create_game_type(seeded_db, name="手游", actor="pytest")
    content = ("订单号,入库时间,业务类型,游戏账号/产品,游戏/产品类型,订单备注\n"
               "HS0998,2026-10-17,回收,导入账号,手游,历史备注\n").encode()
    def submit(choice):
        return seeded_client.post("/api/order-imports/execute", headers=headers,
                                  data={"existing": choice}, files={"file": ("订单.csv", content, "text/csv")})
    response = submit("skip")
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 1 and response.json()["skipped"] == 0
    order = seeded_db.scalar(select(Order).where(Order.order_no == "HS0998"))
    assert order is not None and order.account_id is None
    assert order.account_snapshot["game_account"] == "导入账号"
    assert order.account_snapshot["game_type"] == game.value
    assert order.trade_date == date(2026, 10, 17) and order.note == "历史备注"
    assert seeded_db.scalar(select(Account.id).where(Account.game_account == "导入账号")) is None
    repeated = submit("skip")
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["created"] == 0 and repeated.json()["skipped"] == 1
    next_order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 18), actor="pytest")
    assert next_order.order_no == "HS0999"


def test_import_without_game_account_preserves_game_type(seeded_client, seeded_db, headers):
    from sqlalchemy import func, select
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.game_types import create_game_type

    game = create_game_type(seeded_db, name="缺少账号的历史游戏", actor="pytest")
    seeded_db.commit()
    content = (
        "订单号,入库时间,业务类型,入库操作人,游戏账号/产品,游戏/产品类型\n"
        "HS0986,2026-10-17,回收,admin,,缺少账号的历史游戏\n"
        "TH0986,2026-10-17,提号,admin,,缺少账号的历史游戏\n"
        "DG0986,2026-10-17,代挂,admin,,缺少账号的历史游戏\n"
    ).encode()
    data = {"existing": "skip"}
    files = {"file": ("订单.csv", content, "text/csv")}

    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    assert [row["action"] for row in preview.json()["rows"]] == ["create"] * 3
    accounts_before = seeded_db.scalar(select(func.count()).select_from(Account))
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert result.status_code == 200, result.text
    assert result.json()["created"] == 3

    orders = seeded_db.scalars(select(Order).where(Order.order_no.in_(["HS0986", "TH0986", "DG0986"]))).all()
    assert len(orders) == 3
    assert all(order.account_id is None for order in orders)
    assert all(order.account_snapshot["game_type"] == game.value for order in orders)
    assert all(order.account_snapshot["game_type_label"] == "缺少账号的历史游戏" for order in orders)
    assert all(not order.account_snapshot.get("game_account") for order in orders)
    assert seeded_db.scalar(select(func.count()).select_from(Account)) == accounts_before
    listed = seeded_client.get("/api/orders", headers=headers, params={"keyword": "0986"})
    assert listed.status_code == 200, listed.text
    assert len(listed.json()["items"]) == 3
    assert all(item["account_game_type_label"] == "缺少账号的历史游戏" for item in listed.json()["items"])


def test_optional_import_account_does_not_change_regular_order_validation(seeded_client, seeded_db, headers):
    from app.domain.trade_models.form_config import OrderFormField
    seeded_db.add(OrderFormField(order_type_code="DG", field_key="game_account", label="游戏账号", field_type="TEXT", required=True,
        is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    response = seeded_client.post(
        "/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"order_type": "DG", "trade_date": "2026-10-17", "account_snapshot": {"game_type": "手游"}},
    )
    assert response.status_code == 422


def test_execute_updates_only_supplied_fields_and_rolls_back_whole_invalid_file(seeded_client, seeded_db, headers):
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.order import Order

    existing = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", note="旧备注")
    seeded_db.commit()
    content = f"订单号,业务类型,订单备注\n{existing.order_no},代挂,新备注\n".encode()
    updated = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update"},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert updated.status_code == 200, updated.text
    seeded_db.refresh(existing)
    assert existing.note == "新备注" and existing.trade_date == date(2026, 10, 1)
    invalid = ("订单号,入库时间,业务类型\nHS0997,2026-10-17,回收\nTH0997,不合法,提号\n").encode()
    rejected = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"},
                                  files={"file": ("订单.csv", invalid, "text/csv")})
    assert rejected.status_code == 422
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == "HS0997")) is None


def test_order_creation_keeps_account_description_on_inventory_and_enforces_scope(seeded_client, seeded_db, headers):
    from app.domain.trade_models.account import Account

    payload = {"order_type": "DG", "trade_date": "2026-10-17",
               "account_snapshot": {"game_account": "普通建单-描述", "account_description": "代挂介绍"}}
    created = seeded_client.post("/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert created.status_code == 201, created.text
    assert seeded_db.get(Account, created.json()["account_id"]).account_description == "代挂介绍"
    payload["order_type"] = "TH"
    payload["account_snapshot"]["game_account"] = "提号-描述不允许"
    denied = seeded_client.post("/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert denied.status_code == 422, denied.text
    assert "仅适用于回收或代挂" in denied.text


@pytest.mark.parametrize(("order_type", "resell"), [("HS", False), ("TH", False), ("HS", True)])
def test_unbound_historical_sale_cancellation_retains_order_lifecycle(seeded_client, seeded_db, headers, order_type, resell):
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event
    from app.domain.trade_models.order import Order, OrderEvent
    original = create_order(seeded_db, order_type=order_type, trade_date=date(2026, 10, 17), actor="pytest",
                            account_snapshot={"game_account": f"cancel-{order_type}-{resell}"})
    post_event(seeded_db, original.id, pool_id=1, event_type="BUY", amount="30" if order_type != "HS" or resell else "0",
               occurred_on=date(2026, 10, 17), actor="pytest")
    sale, _ = post_event(seeded_db, original.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="50",
                         occurred_on=date(2026, 10, 18), actor="pytest")
    post_event(seeded_db, original.id, event_type="CANCEL", amount="50", offset_event_id=sale.id,
               occurred_on=date(2026, 10, 19), actor="pytest", reason="售出取消")
    latest = sale
    if resell:
        latest, _ = post_event(seeded_db, original.id, pool_id=1, event_type="SELL", sale_mode="FULL", amount="60",
                               occurred_on=date(2026, 10, 20), actor="pytest")
    seeded_db.commit()
    execution = seeded_client.get(f"/api/orders/{original.id}/execution-detail", headers=headers)
    assert execution.status_code == 200, execution.text
    assert execution.json()["orders"][0]["latest_sale_event_id"] == latest.id
    events = execution.json()["orders"][0]["events"]
    assert execution.json()["detail_view"]["lifecycle"]["sold_at"] == next(
        event["occurred_at"] for event in events if event["id"] == latest.id
    )
    export = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": original.order_no}})
    source = load_workbook(BytesIO(export.content))
    target = f"{order_type}0984"
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "游戏账号/产品"])
    book.active.append([target, "2026-10-17", order_type, "未绑定历史账号"])
    events = book.create_sheet("操作明细")
    for cells in source["操作明细"].values:
        events.append([cell.replace(original.order_no, target) if isinstance(cell, str) else cell for cell in cells])
    event_headers = [cell.value for cell in events[1]]
    buy_row = next(row for row in events.iter_rows(min_row=2) if "-EV-BUY-" in str(row[event_headers.index("事件号")].value))
    original_amount = buy_row[event_headers.index("金额")].value
    buy_row[event_headers.index("金额")].value = None
    blank = BytesIO()
    book.save(blank)
    preview = seeded_client.post("/api/order-imports/preview", headers=headers,
        data={"existing": "skip", "sections": "events"},
        files={"file": ("订单.xlsx", blank.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert preview.status_code == 200, preview.text
    assert any("买入金额" in error["message"] for error in preview.json()["detail_errors"])
    rejected = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": "events"},
        files={"file": ("订单.xlsx", blank.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert rejected.status_code == 422, rejected.text
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == target)) is None
    buy_row[event_headers.index("金额")].value = original_amount
    sections = ["events"]
    if order_type == "HS" and not resell:
        cashflows = book.create_sheet("资金明细")
        for cells in source["资金明细"].values:
            row = [cell.replace(original.order_no, target) if isinstance(cell, str) else cell for cell in cells]
            if row[0] == target:
                row[1] = ("SR" if str(row[1]).startswith("SR") else "ZC") + f"{98100 + cashflows.max_row}"
            cashflows.append(row)
        sections.append("cashflows")
    output = BytesIO()
    book.save(output)
    result = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": sections},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == target))
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all()
    assert events[2].offset_event_id == events[1].id and order.account_id is None
    assert order.status == ("COMPLETED" if resell else "ACTIVE")
    if len(sections) == 2:
        from app.domain.trade_models.cashflow import Cashflow
        flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
        assert sorted((flow.direction, flow.amount) for flow in flows) == [("IN", 50), ("OUT", 0), ("OUT", 50)]


def test_import_extended_order_and_stock_numbers_advances_both_sequences(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.enums import SequenceKey
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.order import Order
    from app.shared.numbering import allocate_number

    content = (
        "库存编号,订单号,业务类型,入库操作人,入库时间,回收价,提号价\n"
        "KU_100000,DG10000,代挂,admin,2026-10-17,,\n"
    ).encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"}, files=files)
    assert preview.status_code == 200, preview.text
    assert not preview.json()["rows"][0]["errors"]
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"}, files=files)
    assert response.status_code == 200, response.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG10000"))
    assert seeded_db.get(Account, order.account_id).stock_no == "KU_100000"
    assert allocate_number(seeded_db, SequenceKey.ORDER_DG) == "DG10001"
    assert allocate_number(seeded_db, SequenceKey.STOCK_NO) == "KU_100001"
