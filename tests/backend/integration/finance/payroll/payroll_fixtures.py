from datetime import date
from decimal import Decimal
from app.business.orders.creation.create import create_order
from app.finance.payroll.batches import calculate_batch


def _confirm_salary(db, month, end):
    start = date.fromisoformat(month)
    preview = calculate_batch(db, start, end)
    return calculate_batch(db, start, end, actor="pytest", revision=preview["revision"])


def _historical_import_file(client, headers, rows):
    from io import BytesIO
    from openpyxl import load_workbook
    project = client.post("/api/payroll/projects", headers=headers, json={"name": "历史工资导入测试", "kind": "BONUS"})
    assert project.status_code == 201, project.text
    response = client.get("/api/payroll-imports/template", headers=headers)
    assert response.status_code == 200, response.text
    workbook = load_workbook(BytesIO(response.content))
    sheet = workbook["历史工资"]
    assert len(sheet.data_validations.dataValidation) == 3
    options = workbook["下拉选项"]
    assert options.sheet_state == "hidden"
    employee = options["B1"].value
    projects = [cell[0].value for cell in options["C1":f"C{options.max_row}"] if cell[0].value]
    chosen = next(value for value in projects if value.startswith(str(project.json()["id"]) + " · "))
    for month, amount in rows:
        sheet.append([month, employee, chosen, amount, "历史工资导入验收"])
    output = BytesIO()
    workbook.save(output)
    return {"file": ("payroll.xlsx", output.getvalue())}


def _confirm_group(client, headers, start, end):
    dates = {"start": start, "end": end}
    preview = client.get("/api/payroll/batches/preview", headers=headers, params=dates)
    assert preview.status_code == 200, preview.text
    result = client.post("/api/payroll/batches", headers=headers, json={**dates, "revision": preview.json()["revision"]})
    assert result.status_code == 200, result.text


def _dated_salary_item(db, kind, day, amount, month="2026-11-16"):
    from app.domain.payroll import PayrollProject
    from app.finance.payroll.writes import add_item

    project = PayrollProject(name=kind + day, kind=kind, created_by="pytest", updated_by="pytest")
    db.add(project)
    db.flush()
    return add_item(db, month=month, user_id=1, project_id=project.id, amount=Decimal(amount),
                    recognized_on=date.fromisoformat(day), note=None, actor="pytest")


def _first_salary_studio(db):
    create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]},
                 trade_date=date(2026, 6, 10), actor="pytest")
    return "2026-07-16"
