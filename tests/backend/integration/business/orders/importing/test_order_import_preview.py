"""ORDERIMPORT-02 订单导入只读预检。"""
from __future__ import annotations

from io import BytesIO
import pytest
from openpyxl import Workbook
from openpyxl import load_workbook
from app.core.errors import Validation

def test_preview_validates_entry_time_even_without_inventory_or_price_columns(seeded_client, headers):
    content = "订单号,业务类型,入库时间\nDG0953,代挂,2026-07-30oops\n".encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert preview.status_code == 200, preview.text
    assert "入库时间格式无效" in preview.json()["rows"][0]["errors"]


@pytest.mark.parametrize(("kind", "raw", "expected"), [
    ("TEXT", "  保留空格  ", "  保留空格  "),
    ("NUMBER", "120.0", 120),
    ("BOOLEAN", "否", False),
    ("DATE", "2026-10-17", "2026-10-17"),
    ("MULTI_SELECT", '["HIGH","LOW"]', ["HIGH", "LOW"]),
])
def test_custom_column_values_follow_the_field_type(kind, raw, expected):
    from types import SimpleNamespace
    from app.business.orders.importing.parsing.custom_columns import read_custom_order_values

    definition = SimpleNamespace(field_type=kind, field_key="field", label="字段", section="BUSINESS",
                                 options=[{"value": "HIGH"}, {"value": "LOW"}])
    column = SimpleNamespace(source_key="field", value_labels={"HIGH": "高", "LOW": "低"})
    result, account_fields = read_custom_order_values({"字段": raw}, "DG", {("DG", "字段"): (column, definition)})
    assert result == {"field": expected}
    assert not account_fields


def test_custom_column_rejects_ambiguous_options_and_lossy_numbers():
    from types import SimpleNamespace
    from app.business.orders.importing.parsing.custom_columns import read_custom_order_values

    definition = SimpleNamespace(field_type="SELECT", field_key="field", label="字段", section="BUSINESS", options=[])
    column = SimpleNamespace(source_key="field", value_labels={"A": "相同", "B": "相同"})
    with pytest.raises(Validation, match="不唯一"):
        read_custom_order_values({"字段": "相同"}, "DG", {("DG", "字段"): (column, definition)})
    definition.field_type = "NUMBER"
    with pytest.raises(Validation, match="无法无损"):
        read_custom_order_values({"字段": "0.1"}, "DG", {("DG", "字段"): (column, definition)})
    with pytest.raises(Validation, match="重名"):
        read_custom_order_values({"业务类型": "代挂"}, "DG", {("DG", "业务类型"): None})


def test_readonly_detail_json_compares_values_and_types():
    from app.business.orders.importing.references.detail_reference import same_readonly_detail

    assert same_readonly_detail('{"a": 1, "b": [true]}', '{"b":[true],"a":1}')
    assert not same_readonly_detail('{"a": true}', '{"a":1}')
    assert not same_readonly_detail('{"a": 1}', '{"a":1.0}')


def test_detail_reference_respects_order_scope_and_audit_permission(seeded_db):
    import json
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.references.detail_reference import detail_reference_values
    from app.core.security import CurrentUser

    own = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest", owner_id=1)
    other = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest", owner_id=2)
    limited = CurrentUser.build(id=1, username="seeduser1", roles=["OPERATOR"], owner_scope="SELF")
    admin = CurrentUser.build(id=17, username="admin", roles=["ADMIN"], owner_scope="ALL")
    references = detail_reference_values(seeded_db, {own.order_no, other.order_no}, limited, workbook=True)
    assert set(references) == {own.order_no}
    assert json.loads(references[own.order_no]["审计记录"]) == []
    admin_reference = detail_reference_values(seeded_db, {own.order_no}, admin, workbook=True)
    assert json.loads(admin_reference[own.order_no]["审计记录"])


def test_detail_reference_converts_orders_in_bounded_batches(seeded_db, monkeypatch):
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.references import detail_reference
    from app.business.orders.exporting import references
    from app.core.security import CurrentUser

    orders = [create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest") for _ in range(3)]
    admin = CurrentUser.build(id=17, username="admin", roles=["ADMIN"], owner_scope="ALL")
    actual = references._order_details_output
    batch_sizes = []

    def collect_batch(session, batch, user):
        batch_sizes.append(len(batch))
        return actual(session, batch, user)

    monkeypatch.setattr(references, "_DETAIL_BATCH_SIZE", 2)
    monkeypatch.setattr(references, "_order_details_output", collect_batch)
    references = detail_reference.detail_reference_values(seeded_db, {order.order_no for order in orders}, admin, workbook=True)
    assert set(references) == {order.order_no for order in orders}
    assert batch_sizes == [2, 1]


def test_preview_rejects_ambiguous_custom_column_names(seeded_client, seeded_db, headers):
    from app.domain.lists import ListCustomColumn
    from app.domain.trade_models.form_config import OrderFormField

    for key in ("first_flag", "second_flag"):
        seeded_db.add(OrderFormField(order_type_code="DG", field_key=key, label="标记", field_type="TEXT",
                                     section="BUSINESS", is_custom=True, is_active=True, required=False, sort_order=950))
        seeded_db.add(ListCustomColumn(scope="LEDGER", column_key=f"extra:{key}", source_key=key,
                                      label="标记", field_type="TEXT"))
    seeded_db.commit()
    content = "订单号,入库时间,业务类型,标记\nDG0953,2026-10-17,代挂,待核对\n".encode()
    response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    assert any("重名" in error for error in response.json()["rows"][0]["errors"])


def test_import_processing_does_not_block_the_event_loop(monkeypatch):
    import asyncio
    import threading
    from starlette.datastructures import UploadFile
    from starlette.requests import Request
    from app.business.orders.importing import router as import_router

    async def exercise(handler):
        started = threading.Event()
        release = threading.Event()
        timed_out = []

        def slow_parse(_filename, _content, _edits, _mapping):
            started.set()
            if not release.wait(timeout=3):
                timed_out.append(True)
            return {"parsed": True}

        monkeypatch.setattr(import_router, "read_edited_tables", slow_parse)
        monkeypatch.setattr(import_router, "read_import_tables", lambda filename, content, mapping: slow_parse(filename, content, "", mapping))
        file = UploadFile(filename="订单.csv", file=BytesIO("订单号\n".encode()))
        options = {"request": Request({"type": "http", "headers": []}), "reuse_workbook": False, "edits": ""} if handler is import_router.order_import_preview else {}
        from app.core.security import DEV_USERS
        task = asyncio.create_task(handler(file=file, existing="skip", sections=[], db=None, user=DEV_USERS["operator"], **options))
        try:
            assert await asyncio.to_thread(started.wait, 3)
            release.set()
            assert await task == {"ok": True}
        finally:
            release.set()
            if not task.done():
                await task
        assert not timed_out
        assert file.file.closed

    monkeypatch.setattr(import_router, "preview_edited_orders", lambda *_args, **_kwargs: {"ok": True})
    monkeypatch.setattr(import_router, "execute_order_import", lambda *_args, **_kwargs: {"ok": True})
    asyncio.run(exercise(import_router.order_import_preview))
    asyncio.run(exercise(import_router.order_import_execute))


def test_preview_reuses_parsed_workbook_without_upload_and_rejects_mismatched_mapping(seeded_client, headers, monkeypatch):
    from app.business.orders.importing import router as import_router

    url = "/api/order-imports/preview"
    content = "订单号,业务类型,入库时间\nDG0953,代挂,2026-07-30oops\n".encode()
    first = seeded_client.post(url, headers=headers, data={"reuse_workbook": True, "existing": "skip"},
                               files={"file": ("订单.csv", content, "text/csv")})
    assert first.status_code == 200, first.text
    payload = first.json()
    reference = payload["workbook_ref"]

    def unexpected_parse(*_args):
        raise AssertionError("复用工作簿时不应再次解析文件")

    monkeypatch.setattr(import_router, "read_import_tables", unexpected_parse)
    reused = seeded_client.post(url, headers=headers, data={"workbook_ref": reference, "existing": "skip"})
    assert reused.status_code == 200, reused.text
    assert reused.json() == payload
    expired = seeded_client.post(url, headers=headers, data={"workbook_ref": reference, "existing": "skip", "mapping": "{}"})
    assert expired.status_code == 404, expired.text
    assert expired.json()["details"]["workbook_expired"]


def test_template_and_preview_api_are_read_only_and_follow_duplicate_choice(seeded_client, seeded_db, headers):
    from datetime import date
    from sqlalchemy import func, select
    from app.business.orders.creation.create import create_order
    from app.domain.trade_models.order import Order

    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest")
    seeded_db.commit()
    template = seeded_client.get("/api/order-imports/template.xlsx", params=[("sections", "events"), ("sections", "rebates")], headers=headers)
    assert template.status_code == 200, template.text
    assert load_workbook(BytesIO(template.content)).sheetnames == ["主订单信息", "操作明细", "返点明细"]
    content = f"订单号,入库时间,业务类型,成本\n{order.order_no},2026-10-17,回收,100\nHS9998,2026-10-18,回收,200\n".encode()
    count = seeded_db.scalar(select(func.count()).select_from(Order))
    for choice, expected in (("skip", "skip"), ("update", "update")):
        preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": choice}, files={"file": ("订单.csv", content, "text/csv")})
        assert preview.status_code == 200, preview.text
        body = preview.json()
        assert [(row["order_no"], row["action"]) for row in body["rows"]] == [(order.order_no, expected if choice == "skip" else "error"), ("HS9998", "error")]
        assert any("成本" in warning for warning in body["rows"][1]["warnings"])
        assert any("成本" in error for error in body["rows"][1]["errors"])
        assert seeded_db.scalar(select(func.count()).select_from(Order)) == count


def test_preview_accepts_inventory_date_and_denies_read_only_user(seeded_client, headers):
    content = "订单号,入库时间,业务类型\nHS9998,2026-10-17,回收\n".encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"}, files={"file": ("订单.csv", content, "text/csv")})
    assert preview.status_code == 200, preview.text
    row = preview.json()["rows"][0]
    assert row["action"] == "create" and not row["errors"]
    denied = seeded_client.post("/api/order-imports/preview", headers={"X-Dev-User": "viewer"}, data={"existing": "skip"}, files={"file": ("订单.csv", content, "text/csv")})
    assert denied.status_code == 403


def test_preview_finds_duplicate_orders_invalid_dates_and_orphan_detail_rows(seeded_client, headers):
    workbook = Workbook()
    main = workbook.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型"])
    main.append(["HS0001", "2026-10-17", "回收"])
    main.append(["HS0001", "2026-10-17", "回收"])
    main.append(["TH0010", "2026-10-17oops", "代挂"])
    events = workbook.create_sheet("操作明细")
    events.append(["订单号", "动作"])
    events.append(["DG0009", "上架"])
    output = BytesIO()
    workbook.save(output)
    result = seeded_client.post(
        "/api/order-imports/preview", headers=headers,
        data={"existing": "skip", "sections": "events"},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
    )
    assert result.status_code == 200, result.text
    body = result.json()
    assert all(row["action"] == "error" for row in body["rows"])
    assert "重复" in body["rows"][0]["errors"][0]
    assert any("入库时间" in error for error in body["rows"][2]["errors"])
    assert any("业务类型" in error for error in body["rows"][2]["errors"])
    assert body["detail_errors"][0]["sheet"] == "操作明细"
    assert "主订单" in body["detail_errors"][0]["message"]


def test_preview_rejects_selected_detail_without_corresponding_data(seeded_client, headers):
    content = "订单号,入库时间,业务类型\nHS9998,2026-10-17,回收\n".encode()
    result = seeded_client.post(
        "/api/order-imports/preview", headers=headers,
        data={"existing": "skip", "sections": "rebates"},
        files={"file": ("订单.csv", content, "text/csv")},
    )
    assert result.status_code == 200, result.text
    assert "返点" in result.json()["detail_errors"][0]["message"]
    assert any("返点会同步登记关联业务事件与资金流水" in warning for warning in result.json()["rows"][0]["warnings"])


def test_preview_reports_unsupported_detail_and_event_before_any_write(seeded_client, seeded_db, headers):
    from sqlalchemy import func, select
    from app.domain.trade_models.order import Order
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型"])
    main.append(["DG0987", "2026-10-17", "代挂"])
    detail = book.create_sheet("详情信息")
    detail.append(["订单标识", "账号详情"])
    detail.append([None, None])
    detail.append(["订单号", "账号图片"])
    detail.append(["DG0987", "2张"])
    event = book.create_sheet("操作明细")
    event.append(["订单号", "事件号", "动作"])
    event.append(["DG0987", "DG0987-EV-UNKNOWN-01", "未知动作"])
    output = BytesIO()
    book.save(output)
    before = seeded_db.scalar(select(func.count()).select_from(Order))
    response = seeded_client.post("/api/order-imports/preview", headers=headers,
        data={"existing": "skip", "sections": ["details", "events"]},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 200, response.text
    warnings = response.json()["rows"][0]["warnings"]
    assert any("操作人按员工名称唯一匹配" in warning for warning in warnings)
    assert any("账号图片、附件等无法从数量或链接恢复" in warning for warning in warnings)
    errors = response.json()["detail_errors"]
    assert any("账号图片" in error["message"] for error in errors)
    assert any("操作类型" in error["message"] for error in errors)
    assert seeded_db.scalar(select(func.count()).select_from(Order)) == before


def test_historical_finance_preview_rejects_invalid_rows_without_writes(seeded_client, seeded_db, headers):
    from sqlalchemy import func, select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="核验默认账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "订单号,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润\n"
        "HS0961,回收,admin,2026-10-01,100,,2026-10-03,admin,150,\n"
        "HS0962,回收,admin,2026-10-03,100,,2026-10-01,admin,150,\n"
        "TH0962,提号,admin,2026-10-01,20,200,2026-10-03,admin,280,\n"
        "DG0962,代挂,admin,2026-10-01,,,2026-10-03,admin,500,-10\n"
        "HS0963,回收,admin,2026-10-01,100,,2026-10-03,不存在的员工,150,\n"
    ).encode()
    data = {"pool_id": 1, "existing": "skip"}
    files = {"file": ("订单.csv", content, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    rows = preview.json()["rows"]
    assert [row["action"] for row in rows] == ["create", "error", "error", "error", "error"]
    assert any("早于入库" in error for error in rows[1]["errors"])
    assert any("仅回收订单可填写回收价" in error for error in rows[2]["errors"])
    assert any("代挂" in error for error in rows[3]["errors"])
    assert any("操作人" in error for error in rows[4]["errors"])
    before = seeded_db.scalar(select(func.count()).select_from(Cashflow))
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert result.status_code == 422
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == "HS0961")) is None
    assert seeded_db.scalar(select(func.count()).select_from(Cashflow)) == before


def test_historical_preview_reports_missing_price_and_missing_default_pool(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.settings.field_definitions.pools import create_pool

    for pool in seeded_db.scalars(select(Pool)).all():
        pool.is_default = False
    create_pool(seeded_db, name="无默认账户一", actor="pytest")
    create_pool(seeded_db, name="无默认账户二", actor="pytest")
    seeded_db.commit()
    content = (
        "订单号,业务类型,入库操作人,入库时间,回收价,提号价\n"
        "HS0967,回收,admin,2026-10-01,,\n"
        "TH0967,提号,admin,2026-10-01,,50\n"
    ).encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers,
                                 data={"existing": "skip"}, files={"file": ("订单.csv", content, "text/csv")})
    assert preview.status_code == 200, preview.text
    first, second = preview.json()["rows"]
    assert first["action"] == "error" and any("回收价" in e for e in first["errors"])
    assert second["action"] == "error" and any("请选择资金账户" in e for e in second["errors"])


def test_import_operator_with_separator_matches_full_name_once(seeded_db):
    from sqlalchemy import event
    from app.business.orders.importing.references.operator_reference import resolve_operators
    from app.domain.users import User

    employee = User(username="import-employee", display_name="甲、乙", password_hash="test", role="OPERATOR")
    seeded_db.add(employee)
    seeded_db.flush()
    queries = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().lower().startswith("select"):
            queries.append(statement)

    event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        result = resolve_operators(seeded_db, "甲、乙", {"sheet": "主订单信息", "row": 2})
    finally:
        event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)

    assert result == [employee.id]
    assert len(queries) <= 2


def test_import_multiple_operators_resolves_former_names_in_bounded_queries(seeded_db):
    from sqlalchemy import event
    from app.business.orders.importing.references.operator_reference import resolve_operators
    from app.domain.foundation import AuditLog
    from app.domain.users import User

    people = [User(username=f"current-{i}", display_name=f"员工{i}", password_hash="test", role="OPERATOR") for i in range(3)]
    seeded_db.add_all(people)
    seeded_db.flush()
    seeded_db.add(AuditLog(entity_type="user", entity_id=str(people[1].id), action="USER_UPDATE", actor="old-name",
                           before_json={"username": "old-name"}, after_json={"username": "current-1"}))
    seeded_db.flush()
    queries = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().lower().startswith("select"):
            queries.append(statement)
    event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        result = resolve_operators(seeded_db, "员工0、old-name、员工2", {"row": 2})
    finally:
        event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert result == [person.id for person in people]
    assert len(queries) <= 2


def test_import_operator_rejects_ambiguous_former_name(seeded_db):
    from app.business.orders.importing.references.operator_reference import resolve_operators
    from app.core.errors import Validation
    from app.domain.foundation import AuditLog
    from app.domain.users import User

    people = [User(username=f"renamed-{i}", display_name=f"操作人{i}", password_hash="test", role="OPERATOR") for i in range(2)]
    seeded_db.add_all(people)
    seeded_db.flush()
    seeded_db.add_all(AuditLog(entity_type="user", entity_id=str(person.id), action="USER_UPDATE", actor="shared-old",
                                before_json={"username": "shared-old"}, after_json={"username": person.username}) for person in people)
    seeded_db.flush()
    with pytest.raises(Validation, match="无法唯一匹配"):
        resolve_operators(seeded_db, "shared-old", {"row": 2})


def test_import_operator_rejects_separator_only(seeded_db):
    from app.business.orders.importing.references.operator_reference import resolve_operators
    from app.core.errors import Validation

    with pytest.raises(Validation, match="无法唯一匹配"):
        resolve_operators(seeded_db, "、，,", {"row": 2})


def test_import_operator_rejects_ambiguous_full_name_before_splitting(seeded_db):
    from app.business.orders.importing.references.operator_reference import resolve_operators
    from app.core.errors import Validation
    from app.domain.users import User

    seeded_db.add_all([
        User(username="combined-1", display_name="甲、乙", password_hash="test", role="OPERATOR"),
        User(username="combined-2", display_name="甲、乙", password_hash="test", role="OPERATOR"),
        User(username="single-a", display_name="甲", password_hash="test", role="OPERATOR"),
        User(username="single-b", display_name="乙", password_hash="test", role="OPERATOR"),
    ])
    seeded_db.flush()
    with pytest.raises(Validation, match="无法唯一匹配"):
        resolve_operators(seeded_db, "甲、乙", {"row": 2})


def test_operator_lookup_does_not_load_unrelated_employees(seeded_db):
    from sqlalchemy import event
    from app.business.orders.importing.references.operator_reference import resolve_operators
    from app.domain.users import User

    employee = User(username="import-target", display_name="目标员工", password_hash="unused", role="OPERATOR")
    seeded_db.add(employee)
    seeded_db.add_all(User(username=f"import-other-{index}", display_name=f"其他员工{index}",
                           password_hash="unused", role="OPERATOR") for index in range(30))
    seeded_db.flush()
    row_counts = []

    def capture(_conn, cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select users.id, users.username, users.display_name") and "from users" in sql:
            row_counts.append(cursor.rowcount)

    event.listen(seeded_db.get_bind(), "after_cursor_execute", capture)
    try:
        result = resolve_operators(seeded_db, "目标员工", {"sheet": "主订单信息", "row": 2})
    finally:
        event.remove(seeded_db.get_bind(), "after_cursor_execute", capture)
    assert result == [employee.id]
    assert row_counts == [1]


def test_preview_reuses_repeated_reference_checks_and_refreshes_between_requests(seeded_client, seeded_db, headers):
    from sqlalchemy import event, select
    from app.domain.users import User
    from app.settings.field_definitions.game_types import create_game_type

    game = create_game_type(seeded_db, name="批量导入游戏", channel_regions=[], actor="pytest")
    username = seeded_db.scalar(select(User.username).where(User.username == "admin"))
    seeded_db.commit()
    statements = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().lower().startswith("select"):
            statements.append(statement)

    def preview(copies):
        rows = []
        for index in range(copies):
            for offset, (operator, game_name) in enumerate(((username, "批量导入游戏"), ("不存在的员工", "批量导入游戏"), (username, "不存在的游戏"))):
                number = 9001 + index * 3 + offset
                rows.append(f"DG{number:04d},2026-10-17,代挂,{operator},账号,{game_name}")
        content = ("订单号,入库时间,业务类型,入库操作人,游戏账号/产品,游戏/产品类型\n" + "\n".join(rows) + "\n").encode()
        response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                      files={"file": ("订单.csv", content, "text/csv")})
        assert response.status_code == 200, response.text
        return response.json()["rows"]

    event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        first = preview(1)
        first_count = len(statements)
        statements.clear()
        many = preview(10)
        many_count = len(statements)
    finally:
        event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)

    assert [row["action"] for row in first] == ["create", "error", "error"]
    assert [row["action"] for row in many] == ["create", "error", "error"] * 10
    assert all("操作人" in row["errors"][0] for row in many[1::3])
    assert all("游戏类型" in row["errors"][0] for row in many[2::3])
    assert many_count <= first_count + 2

    game.is_active = False
    seeded_db.commit()
    refreshed = preview(1)
    assert refreshed[0]["action"] == "error"
    assert any("游戏类型" in error for error in refreshed[0]["errors"])


def test_inventory_preview_reuses_game_lookup_and_refreshes_between_requests(seeded_client, seeded_db, headers):
    from sqlalchemy import event
    from app.settings.field_definitions.game_types import create_game_type

    game = create_game_type(seeded_db, name="库存批量游戏", channel_regions=[], actor="pytest")
    seeded_db.commit()
    statements = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().lower().startswith("select") and "from game_type_options" in statement.lower():
            statements.append(statement)

    def preview(count):
        rows = [f"KU_{90000 + index:05d},DG{9000 + index:04d},代挂,admin,2026-10-17,,,库存批量游戏,账号{index},在库"
                for index in range(count)]
        content = ("库存编号,订单号,业务类型,入库操作人,入库时间,回收价,提号价,游戏/产品类型,游戏账号/产品,库存状态\n"
                   + "\n".join(rows) + "\n").encode()
        response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                      files={"file": ("订单.csv", content, "text/csv")})
        assert response.status_code == 200, response.text
        return response.json()["rows"]

    event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        first = preview(1)
        first_count = len(statements)
        statements.clear()
        many = preview(10)
        many_count = len(statements)
    finally:
        event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)

    assert all(row["action"] == "create" for row in first + many)
    assert many_count <= first_count + 1
    game.is_active = False
    seeded_db.commit()
    assert any("游戏类型" in error for error in preview(1)[0]["errors"])


def test_operator_lookup_is_refreshed_for_each_import(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order
    from app.domain.users import User

    employee = User(username="import-active", display_name="导入员工", password_hash="unused", role="OPERATOR")
    seeded_db.add(employee)
    seeded_db.commit()

    def content(number):
        return f"订单号,业务类型,入库操作人,入库时间\n{number},代挂,导入员工,2026-10-17\n".encode()

    first = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"},
                               files={"file": ("订单.csv", content("DG9188"), "text/csv")})
    assert first.status_code == 200, first.text
    employee.is_active = False
    seeded_db.commit()
    second = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"},
                                files={"file": ("订单.csv", content("DG9189"), "text/csv")})
    assert second.status_code == 422
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == "DG9189")) is None


def test_preview_queries_existing_order_numbers_once_for_all_scope(seeded_client, seeded_db, headers):
    from sqlalchemy import event

    statements = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select orders.order_no from orders where orders.order_no in"):
            statements.append(statement)

    content = "订单号,业务类型,入库操作人,入库时间\nDG9190,代挂,admin,2026-10-17\n".encode()
    event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                      files={"file": ("订单.csv", content, "text/csv")})
    finally:
        event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert response.status_code == 200, response.text
    assert response.json()["rows"][0]["action"] == "create"
    assert len(statements) == 1


def test_update_preview_only_loads_ledger_for_filled_readonly_fields(seeded_client, seeded_db, headers):
    from datetime import date
    from sqlalchemy import event
    from app.business.orders.creation.create import create_order

    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    seeded_db.commit()
    order_no = order.order_no
    statements = []

    def capture(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().lower().startswith("select"):
            statements.append(statement)

    def preview(cost):
        content = f"订单号,业务类型,订单备注,成本\n{order_no},代挂,新备注,{cost}\n".encode()
        response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update"},
                                      files={"file": ("订单.csv", content, "text/csv")})
        assert response.status_code == 200, response.text
        return response.json()["rows"][0]

    event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        empty = preview("")
        empty_count = len(statements)
        statements.clear()
        mismatch = preview("999999")
        filled_count = len(statements)
    finally:
        event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)

    assert empty["action"] == "update"
    assert mismatch["action"] == "error"
    assert any("成本" in error and "不一致" in error for error in mismatch["errors"])
    assert empty_count < filled_count


def test_preview_cannot_match_hidden_order_cost_or_profit(seeded_db):
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.preview.data import load_preview_data
    from app.business.orders.importing.references.ledger_reference import reference_errors
    from app.core.security import CurrentUser, DEV_USERS

    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", owner_id=2)
    user = CurrentUser.build(id=2, username="operator", roles=["OPERATOR"], owner_scope="ALL")
    amounts = {"成本": "0", "利润": "0"}

    def load(person, mode):
        return load_preview_data(seeded_db, [amounts], [order.order_no], existing=mode,
                                 inventory_mode=False, ledger_labels=set(amounts), user=person)

    reference = load(user, "update").references[order.order_no]
    assert reference["成本"] == reference["利润"] == ""
    assert len(reference_errors(amounts, reference)) == 2
    assert load(user, "inventory").consignment_income[order.id] is None
    assert load(DEV_USERS["admin"], "inventory").consignment_income.get(order.id, 0) == 0


def test_new_order_import_preview_rejects_unconfigured_game(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order

    content = ("订单号,入库时间,业务类型,游戏账号/产品,游戏/产品类型\n"
               "DG0956,2026-10-17,代挂,导入账号,未配置游戏\n").encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"}, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["rows"][0]["action"] == "error"
    assert any("游戏类型" in error for error in preview.json()["rows"][0]["errors"])
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"}, files=files)
    assert result.status_code == 422
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == "DG0956")) is None


@pytest.mark.parametrize(("header", "number"), [
    ("订单号,业务类型,入库时间\n", "DG9223372036854775808,代挂,2026-10-17\n"),
    ("库存编号,订单号,业务类型,入库操作人,入库时间,回收价,提号价\n", "KU_9223372036854775808,DG0950,代挂,admin,2026-10-17,,\n"),
])
def test_import_preview_rejects_sequence_numbers_outside_database_range(seeded_client, headers, header, number):
    response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                  files={"file": ("订单.csv", (header + number).encode(), "text/csv")})
    assert response.status_code == 200, response.text
    assert response.json()["rows"][0]["errors"]
