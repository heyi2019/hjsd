"""STUDIOIMPORT-01 工作室收支导入的模板、预检、提交和防重。"""
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow

pytestmark = pytest.mark.db


def _studio_import_file(client, db, headers, rows):
    from app.domain.options import OptionSet
    for code in ("STUDIO_INCOME_ITEM", "STUDIO_EXPENSE_ITEM"):
        db.add(OptionSet(code=code, label="测试科目", group="FUND", editable=True,
                         options=[{"value": "OTHER", "label": "其他"}], created_by="pytest", updated_by="pytest"))
    db.commit()
    from io import BytesIO
    from openpyxl import load_workbook
    response = client.get("/api/studio-imports/template", headers=headers)
    assert response.status_code == 200, response.text
    workbook = load_workbook(BytesIO(response.content))
    categories = list(workbook["收支科目"].values)[1:]
    codes = {direction: code for direction, code, _ in categories}
    for direction, amount in rows:
        workbook["工作室运营"].append(["2026-10-04", direction, "pool_01", codes[direction], amount, "导入验收"])
    output = BytesIO()
    workbook.save(output)
    return output.getvalue()


def test_studio_import_preview_execute_and_idempotent_replay(seeded_client, seeded_db, headers):
    content = _studio_import_file(seeded_client, seeded_db, headers, [("收入", "100.25"), ("支出", "20.10")])
    files = {"file": ("studio.xlsx", content)}
    preview = seeded_client.post("/api/studio-imports/preview", headers=headers, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["errors"] == []
    assert len(preview.json()["rows"]) == 2
    assert seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "STUDIO_IMPORT")).all() == []
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    for _ in range(2):
        result = seeded_client.post("/api/studio-imports/execute", headers=auth, files=files)
        assert result.status_code == 200, result.text
        assert result.json()["count"] == 2
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "STUDIO_IMPORT")).all()
    assert len(flows) == 2
    assert {(f.direction, f.amount, f.ledger_type, f.order_id) for f in flows} == {
        ("IN", Decimal("100.25"), "STUDIO", None), ("OUT", Decimal("20.10"), "STUDIO", None),
    }


def test_studio_import_reselect_requires_current_confirmation_and_preserves_retries(seeded_client, seeded_db, headers):
    """重新选文件、换请求键和确认后的重试分别防重，确认只对最近一次入账有效。"""
    content = _studio_import_file(seeded_client, seeded_db, headers, [("收入", "100.25"), ("支出", "20.10")])
    files = {"file": ("studio.xlsx", content)}

    def execute(**extra):
        return seeded_client.post("/api/studio-imports/execute", files=files,
                                  headers={**headers, "Idempotency-Key": uuid4().hex, **extra})

    assert execute().status_code == 200
    preview = seeded_client.post("/api/studio-imports/preview", headers=headers, files=files).json()
    previous = preview["duplicate"]
    assert previous["actor"] == "admin" and previous["imported_at"]
    assert (previous["count"], previous["income"], previous["expense"]) == (2, "100.25", "20.10")
    assert execute().status_code == 409
    assert len(seeded_db.scalars(select(Cashflow)).all()) == 2
    confirmation = {"X-Duplicate-Confirmation": previous["confirmation"]}
    request = {"Idempotency-Key": uuid4().hex, **confirmation}
    assert execute(**request).status_code == 200
    assert execute(**request).status_code == 200
    assert execute(**confirmation).status_code == 409
    assert len(seeded_db.scalars(select(Cashflow)).all()) == 4
    audits = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "studio_import").order_by(AuditLog.id)).all()
    assert len(audits) == 2 and audits[1].reason
    assert audits[1].after_json["previous_import"] == f"audit:{audits[0].id}"


def test_studio_import_detects_resaved_batch_without_blocking_distinct_business(seeded_client, seeded_db, headers):
    from io import BytesIO
    from openpyxl import load_workbook
    content = _studio_import_file(seeded_client, seeded_db, headers, [("支出", "100"), ("收入", "99")])
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    assert seeded_client.post("/api/studio-imports/execute", headers=auth, files={"file": ("a.xlsx", content)}).status_code == 200
    book = load_workbook(BytesIO(content))
    sheet = book["工作室运营"]
    sheet.delete_rows(2, 2)
    sheet.append(["2026-10-04", "IN", "pool_01", "OTHER", "99.00", "导入验收"])
    sheet.append(["2026-10-04", "支出", "pool_01", "OTHER", "100.00", "导入验收"])

    def post(action):
        stream = BytesIO()
        book.save(stream)
        return seeded_client.post(f"/api/studio-imports/{action}", files={"file": ("b.xlsx", stream.getvalue())},
                                  headers={**headers, "Idempotency-Key": uuid4().hex})

    assert post("preview").json()["duplicate"]["count"] == 2
    assert post("execute").status_code == 409
    sheet["F3"] = "另一笔采购"
    assert not post("preview").json().get("duplicate")
    assert post("execute").status_code == 200
    assert len(seeded_db.scalars(select(Cashflow)).all()) == 4


def test_studio_import_honors_preexisting_receipt(seeded_client, seeded_db, headers):
    """旧版只有按文件内容保存的请求回执，跨用户再次提交也需复核。"""
    from hashlib import sha256
    from app.domain.foundation import IdempotencyRecord
    content = _studio_import_file(seeded_client, seeded_db, headers, [("支出", "100")])
    payload = '{"file_digest":"' + sha256(content).hexdigest() + '"}'
    seeded_db.add(IdempotencyRecord(scope="studio-imports", user_id=99, key=uuid4().hex,
                                    payload_hash=sha256(payload.encode()).hexdigest(), response={"count": 1}))
    seeded_db.flush()
    files = {"file": ("old.xlsx", content)}
    preview = seeded_client.post("/api/studio-imports/preview", headers=headers, files=files)
    assert preview.json()["duplicate"]["expense"] == "100.00"
    result = seeded_client.post("/api/studio-imports/execute", headers={**headers, "Idempotency-Key": uuid4().hex}, files=files)
    assert result.status_code == 409
    assert seeded_db.scalar(select(Cashflow)) is None


def test_studio_import_serializes_cross_user_submissions(v1_engine, concurrency_schema_template):
    """两名经办同时导入同一份文件，只有一份成功入账。"""
    from concurrent.futures import ThreadPoolExecutor
    from io import BytesIO
    from threading import Barrier
    from openpyxl import Workbook
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from app.core.errors import Conflict
    from app.core.security import CurrentUser
    from app.domain.options import OptionSet
    from app.finance.studio_import.router import execute_import
    from app.finance.studio_import.workbook import HEADERS, SHEET
    from app.settings.field_definitions.seeds import seed_foundation

    database = f"heijin_studio_import_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database))
    try:
        with Session(engine) as db:
            seed_foundation(db, actor="pytest", include_example_data=True)
            db.add(OptionSet(code="STUDIO_EXPENSE_ITEM", label="测试科目", group="FUND", editable=True,
                             options=[{"value": "OTHER", "label": "其他"}], created_by="pytest", updated_by="pytest"))
            db.commit()
        book = Workbook()
        book.active.title = SHEET
        book.active.append(HEADERS)
        book.active.append(["2026-10-04", "支出", "pool_01", "OTHER", "100.00", "导入验收"])
        content = BytesIO()
        book.save(content)
        start = Barrier(2)

        def submit(uid):
            with Session(engine, autoflush=False) as db:
                actor = CurrentUser.build(id=uid, username=f"admin{uid}", roles=["ADMIN"], owner_scope="ALL")
                start.wait(10)
                try:
                    execute_import(content.getvalue(), uuid4().hex, db, actor)
                    db.commit()
                    return 200
                except Conflict as exc:
                    assert exc.code == "POSSIBLE_DUPLICATE"
                    return 409

        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(submit, [1, 2])) == [200, 409]
        with Session(engine) as db:
            assert db.scalars(select(Cashflow.amount)).all() == [Decimal("100.00")]
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()


def test_studio_import_invalid_row_blocks_whole_batch(seeded_client, seeded_db, headers):
    content = _studio_import_file(seeded_client, seeded_db, headers, [("收入", "10"), ("支出", "-1")])
    files = {"file": ("studio.xlsx", content)}
    preview = seeded_client.post("/api/studio-imports/preview", headers=headers, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["errors"][0]["row"] == 3
    result = seeded_client.post("/api/studio-imports/execute", headers={**headers, "Idempotency-Key": uuid4().hex}, files=files)
    assert result.status_code == 422, result.text
    assert seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "STUDIO_IMPORT")).all() == []


def test_studio_import_template_dropdowns_follow_direction_and_roundtrip():
    from io import BytesIO
    from openpyxl import load_workbook
    from app.finance.studio_import.workbook import template, read_rows, MAX_ROWS
    accounts = [(f"account_{i}", f"账户{i}") for i in range(50)]
    content = template(accounts=accounts, categories={"IN": {"REVENUE": "营业收入"}, "OUT": {"RENT": "房租"}})
    workbook = load_workbook(BytesIO(content))
    sheet = workbook["工作室运营"]
    rules = {str(rule.sqref): rule for rule in sheet.data_validations.dataValidation}
    assert set(rules) == {f"{column}2:{column}{MAX_ROWS + 1}" for column in "BCD"}
    for rule in rules.values():
        assert rule.type == "list" and rule.showDropDown is False
        assert rule.showErrorMessage and rule.errorStyle == "stop"
    assert rules[f"B2:B{MAX_ROWS + 1}"].formula1 == "studio_directions"
    assert rules[f"C2:C{MAX_ROWS + 1}"].formula1 == "studio_accounts"
    assert rules[f"D2:D{MAX_ROWS + 1}"].formula1 == 'IF(OR($B2="收入",$B2="IN"),studio_income,IF(OR($B2="支出",$B2="OUT"),studio_expense,studio_empty))'
    expected = {"studio_directions": ["收入", "支出"], "studio_accounts": [code for code, _ in accounts],
                "studio_income": ["REVENUE"], "studio_expense": ["RENT"]}
    for name, values in expected.items():
        target, area = next(workbook.defined_names[name].destinations)
        assert workbook[target].sheet_state == "hidden"
        assert [row[0].value for row in workbook[target][area]] == values
    sheet.append(["2026-12-19", "收入", "account_0", "REVENUE", "10.25", None])
    output = BytesIO()
    workbook.save(output)
    assert read_rows(output.getvalue()) == [(2, ("2026-12-19", "收入", "account_0", "REVENUE", "10.25", None))]
