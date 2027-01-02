"""PAYROLL-02 历史工资导入。"""
from datetime import date
from decimal import Decimal
from uuid import uuid4
import pytest
from app.finance.payroll.reading import period_commissions
from integration.finance.payroll.payroll_fixtures import _confirm_group, _confirm_salary, _dated_salary_item, _historical_import_file


def test_historical_payroll_import_idempotency_and_payment(seeded_client, seeded_db, headers):
    from sqlalchemy import select, func
    from app.domain.payroll import PayrollItem
    from app.domain.trade_models.cashflow import Cashflow
    files = _historical_import_file(seeded_client, headers, [("2026-10", "100.25")])
    before = seeded_db.scalar(select(func.count(Cashflow.id)))
    preview = seeded_client.post("/api/payroll-imports/preview", headers=headers, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["errors"] == []
    assert preview.json()["rows"][0]["kind"] == "BONUS"
    assert seeded_db.scalar(select(func.count(PayrollItem.id))) == 0
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    for _ in range(2):
        result = seeded_client.post("/api/payroll-imports/execute", headers=auth, files=files)
        assert result.status_code == 200, result.text
        assert result.json() == {"count": 1}
    assert seeded_db.scalar(select(func.count(PayrollItem.id))) == 1
    assert seeded_db.scalar(select(func.count(Cashflow.id))) == before
    view = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers)
    assert view.status_code == 200, view.text
    employee = next(row for row in view.json()["items"] if row["user_id"] == 1)
    assert Decimal(employee["payable"]) == Decimal("100.25")
    _confirm_group(seeded_client, headers, "2026-10-16", "2026-11-15")
    paid = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/payments",
                              headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-10-16/employees/1', headers=headers).json()["revision"],
                                    "pool_id": 1, "occurred_on": "2026-11-16", "amount": "100.25"})
    assert paid.status_code == 201, paid.text
    assert seeded_db.scalar(select(func.count(Cashflow.id))) == before + 1


def test_historical_payroll_import_invalid_period_blocks_all(seeded_client, seeded_db, headers):
    from sqlalchemy import select, func
    from app.domain.payroll import PayrollItem
    files = _historical_import_file(seeded_client, headers, [("2026-10-16", "10"), ("2026-11-16", "20")])
    result = seeded_client.post("/api/payroll-imports/preview", headers=headers, files=files)
    assert result.status_code == 200, result.text
    assert result.json()["errors"][0]["row"] == 3
    response = seeded_client.post("/api/payroll-imports/execute", headers={**headers, "Idempotency-Key": uuid4().hex}, files=files)
    assert response.status_code == 422, response.text
    assert seeded_db.scalar(select(func.count(PayrollItem.id))) == 0
    for path in ("template", "preview", "execute"):
        kwargs = {"headers": {"X-Dev-User": "viewer"}}
        denied = seeded_client.get(f"/api/payroll-imports/{path}", **kwargs) if path == "template" else seeded_client.post(f"/api/payroll-imports/{path}", files=files, **kwargs)
        assert denied.status_code == 403, denied.text


def test_historical_payroll_import_duplicate_needs_fresh_confirmation(seeded_client, headers):
    """重新导入和另存调序需核对上批，确认只生效一次，网络重试不重复计薪。"""
    from io import BytesIO
    from openpyxl import load_workbook
    files = _historical_import_file(seeded_client, headers, [("2026-10-16", "90"), ("2026-10-16", "10.25")])

    def submit(**options):
        return seeded_client.post("/api/payroll-imports/execute", files=files,
                                  headers={**headers, "Idempotency-Key": uuid4().hex, **options})

    assert submit().status_code == 200
    assert submit().status_code == 409
    book = load_workbook(BytesIO(files["file"][1]))
    sheet = book["历史工资"]
    sheet["D2"].value, sheet["D3"].value = "10.25", "90.00"
    output = BytesIO()
    book.save(output)
    files = {"file": ("resaved.xlsx", output.getvalue())}
    previous = seeded_client.post("/api/payroll-imports/preview", headers=headers, files=files).json()["duplicate"]
    assert (previous["count"], previous["bonus"], previous["deduction"]) == (2, "100.25", "0.00")
    assert submit().status_code == 409
    view = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers).json()
    assert Decimal(view["summary"]["payable"]) == Decimal("100.25")
    confirmation = {"X-Duplicate-Confirmation": previous["confirmation"]}
    key = uuid4().hex
    for _ in range(2):
        assert submit(**confirmation, **{"Idempotency-Key": key}).status_code == 200
    assert submit(**confirmation).status_code == 409
    view = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers).json()
    assert Decimal(view["summary"]["payable"]) == Decimal("200.50")


def test_historical_salary_month_stays_stable_after_split_and_resave(seeded_client, seeded_db, headers):
    """历史工资跨段后另存原表仍识别重复，奖金不移日、不重复扣减每日净利润。"""
    from io import BytesIO
    from openpyxl import load_workbook
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    files = _historical_import_file(seeded_client, headers, [("2026-10", "100")])

    def execute():
        return seeded_client.post("/api/payroll-imports/execute", files=files,
                                  headers={**headers, "Idempotency-Key": uuid4().hex})

    assert execute().status_code == 200
    _dated_salary_item(seeded_db, "BONUS", "2026-10-03", 10, "2026-09-16")
    _confirm_salary(seeded_db, "2026-09-25", date(2026, 10, 5))
    seeded_db.flush()
    book = load_workbook(BytesIO(files["file"][1]))
    book.properties.title = "历史工资另存"
    output = BytesIO()
    book.save(output)
    files = {"file": ("另存.xlsx", output.getvalue())}
    preview = seeded_client.post("/api/payroll-imports/preview", files=files, headers=headers).json()
    assert not preview["errors"] and preview["duplicate"]
    assert execute().status_code == 409

    book["历史工资"]["D2"] = 80
    output = BytesIO()
    book.save(output)
    files = {"file": ("补登.xlsx", output.getvalue())}
    assert execute().status_code == 200
    daily = {row["month"]: row["net_profit"] for row in monthly_pnl_report(seeded_db, group_by_day=True)["items"]}
    assert daily["2026-10-16"] == -180
    assert daily.get("2026-10-06", 0) == 0


def test_historical_import_checks_closed_dates_for_employee_outside_batch(seeded_client, seeded_db, headers):
    """历史工资预检和写入按工作室锁定范围拦截未参批员工，整批拒绝不落账。"""
    from io import BytesIO
    from openpyxl import load_workbook
    from sqlalchemy import func, select
    from app.domain.payroll import PayrollItem

    files = _historical_import_file(seeded_client, headers, [("2026-09", 10), ("2026-10", 100)])
    book = load_workbook(BytesIO(files["file"][1]))
    book["历史工资"]["B3"] = book["下拉选项"]["B2"].value
    output = BytesIO()
    book.save(output)
    files = {"file": ("历史.xlsx", output.getvalue())}
    _dated_salary_item(seeded_db, "BONUS", "2026-10-17", 50, "2026-10-16")
    _confirm_salary(seeded_db, "2026-10-16", date(2026, 10, 20))
    seeded_db.flush()
    template = seeded_client.get("/api/payroll-imports/template", headers=headers)
    options = load_workbook(BytesIO(template.content))["下拉选项"]
    months = {cell.value for cell in options["A"]}
    assert "2026-09" in months and "2026-10" not in months
    preview = seeded_client.post("/api/payroll-imports/preview", files=files, headers=headers).json()
    issue, = preview["errors"]
    assert issue["row"] == 3 and "已核算" in issue["message"]
    result = seeded_client.post("/api/payroll-imports/execute", files=files,
                                headers={**headers, "Idempotency-Key": uuid4().hex})
    assert result.status_code == 422 and issue["message"] in result.json()["message"]
    assert seeded_db.scalar(select(func.count(PayrollItem.id))) == 1


@pytest.mark.parametrize("mixed_blanks", [False, True])
def test_legacy_payroll_import_resave_checks_previous_split_date(seeded_client, seeded_db, headers, mixed_blanks):
    """旧版按拆段起日登记的整批工资，另存重排后仍需确认，防止重复扣减净利润。"""
    from io import BytesIO
    from openpyxl import load_workbook
    from app.finance.payroll.importing.duplicates import SCOPE
    from app.core.write_revision import write_revision
    from app.shared.audit import record_audit
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    from app.finance.payroll.items import add_item

    db = seeded_db
    _dated_salary_item(db, "BONUS", "2026-10-03", 10, "2026-09-16")
    _confirm_salary(db, "2026-09-25", date(2026, 10, 5))
    db.flush()
    files = _historical_import_file(seeded_client, headers, [("2026-10", 60), ("2026-10", 40)])
    book = load_workbook(BytesIO(files["file"][1]))
    sheet = book["历史工资"]
    project_id = int(sheet["C2"].value.split(" · ")[0])
    notes = ["", None] if mixed_blanks else [sheet["E2"].value] * 2
    items = [add_item(db, month="2026-10-06", user_id=1, project_id=project_id, amount=Decimal(amount),
                      actor="pytest", note=note) for amount, note in zip((40, 60), notes)]
    if mixed_blanks:
        sheet["E2"] = sheet["E3"] = None
        buffer = BytesIO()
        book.save(buffer)
        files = {"file": ("resaved.xlsx", buffer.getvalue())}
    # 旧审计只记录解析后的起日、项目明细编号和整批签名。
    signature = write_revision(SCOPE, sorted(
        write_revision("2026-10-06", 1, project_id, item.amount, item.note) for item in items
    ))
    record_audit(db, action="PAYROLL_IMPORT", entity_type="payroll_import", entity_id=signature,
                 actor="pytest", after={"count": 2, "item_ids": [item.id for item in items]})
    db.flush()
    preview = seeded_client.post("/api/payroll-imports/preview", files=files, headers=headers).json()
    assert preview["duplicate"]["actor"] == "pytest"
    assert {row["recognized_on"] for row in preview["rows"]} == {"2026-10-16"}
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    assert seeded_client.post("/api/payroll-imports/execute", files=files, headers=auth).status_code == 409
    daily = {r["month"]: r["net_profit"] for r in monthly_pnl_report(db, group_by_day=True)["items"]}
    assert daily["2026-10-06"] == -100 and daily.get("2026-10-16", 0) == 0
    auth.update({"Idempotency-Key": uuid4().hex, "X-Duplicate-Confirmation": preview["duplicate"]["confirmation"]})
    assert seeded_client.post("/api/payroll-imports/execute", files=files, headers=auth).status_code == 200
    assert Decimal(period_commissions(db, "2026-10-16")["items"][0]["bonus"]) == 100


def test_payroll_import_preview_distinguishes_same_month_dates(seeded_client, seeded_db, headers):
    """同月两段显示各自核算日期，明确指定的起日不按月份合并。"""
    _dated_salary_item(seeded_db, "BONUS", "2026-10-03", 10, "2026-09-16")
    _confirm_salary(seeded_db, "2026-09-25", date(2026, 10, 5))
    seeded_db.flush()
    files = _historical_import_file(seeded_client, headers, [("2026-10-06", 37), ("2026-10-16", 37)])
    preview = seeded_client.post("/api/payroll-imports/preview", files=files, headers=headers).json()
    assert [(r["month"], r["recognized_on"]) for r in preview["rows"]] == [
        ("2026-10", "2026-10-06"), ("2026-10", "2026-10-16"),
    ]

    # 新版显式登记 6 日以后，同金额的月份输入按 16 日识别，不误用旧版规则。
    from io import BytesIO
    from openpyxl import load_workbook
    book = load_workbook(BytesIO(files["file"][1]))
    sheet = book["历史工资"]
    sheet.delete_rows(3)

    def upload():
        output = BytesIO()
        book.save(output)
        return {"file": ("核算日期.xlsx", output.getvalue())}

    auth = {**headers, "Idempotency-Key": uuid4().hex}
    assert seeded_client.post("/api/payroll-imports/execute", files=upload(), headers=auth).status_code == 200
    sheet["A2"] = "2026-10"
    monthly = seeded_client.post("/api/payroll-imports/preview", files=upload(), headers=headers).json()
    assert monthly["rows"][0]["recognized_on"] == "2026-10-16"
    assert monthly["duplicate"] is None


def test_payroll_import_blank_notes_match_empty_cells(seeded_client, seeded_db, headers):
    """历史工资空单元格与纯空白备注视为同批，不能重复扣减每日净利润。"""
    from io import BytesIO
    from openpyxl import load_workbook
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    files = _historical_import_file(seeded_client, headers, [("2026-08", 100)])
    book = load_workbook(BytesIO(files["file"][1]))

    def post(action, note):
        book["历史工资"]["E2"] = note
        buffer = BytesIO()
        book.save(buffer)
        return seeded_client.post(f"/api/payroll-imports/{action}", files={"file": ("salary.xlsx", buffer.getvalue())},
                                  headers={**headers, "Idempotency-Key": uuid4().hex})

    assert post("execute", None).status_code == 200
    preview = post("preview", " 　\t").json()
    assert preview["duplicate"] and preview["rows"][0]["note"] is None
    assert post("execute", "   ").status_code == 409
    assert post("preview", "另一批").json()["duplicate"] is None
    daily = monthly_pnl_report(seeded_db, group_by_day=True)["items"]
    assert sum(row["net_profit"] for row in daily) == -100
