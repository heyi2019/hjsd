"""历史工资 Excel 模板和有界文件解析。"""
from io import BytesIO

from openpyxl import Workbook
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation

from app.finance.shared.importing.workbook import MAX_ROWS, read_template_rows

SHEET = "历史工资"
HEADERS = ("工资期次起始日期", "员工", "工资项目", "金额", "备注")


def template(*, periods: list[str], employees: list[str], projects: list[str]) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = SHEET
    sheet.append(HEADERS)
    sheet.freeze_panes = "A2"
    for column in "ABCDE":
        sheet.column_dimensions[column].width = 28
    options = workbook.create_sheet("下拉选项")
    options.sheet_state = "hidden"
    for column, name, values in (("A", "payroll_periods", periods), ("B", "payroll_employees", employees), ("C", "payroll_projects", projects)):
        for number, value in enumerate(values, 1):
            cell = options[f"{column}{number}"]
            cell.value = value
            cell.data_type = "s"
        workbook.defined_names.add(DefinedName(name, attr_text=f"'下拉选项'!${column}$1:${column}${max(1, len(values))}"))
        rule = DataValidation(type="list", formula1=name, allow_blank=True, showDropDown=False,
                              showErrorMessage=True, errorStyle="stop", errorTitle="选项无效", error="请从下拉列表选择")
        sheet.add_data_validation(rule)
        rule.add(f"{column}2:{column}{MAX_ROWS + 1}")
    buffer = BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def read_rows(content: bytes) -> list[tuple[int, tuple]]:
    return read_template_rows(content, sheet_name=SHEET, headers=HEADERS)
