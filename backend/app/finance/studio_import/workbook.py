"""工作室收支模板与 Excel 行解析。"""
from io import BytesIO

from openpyxl import Workbook
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation

from app.finance.shared.importing.workbook import MAX_ROWS, read_template_rows

SHEET = "工作室运营"
HEADERS = ("发生日期", "收支方向", "资金账户编码", "科目", "金额", "备注")
DIRECTIONS = {"收入": "IN", "支出": "OUT", "IN": "IN", "OUT": "OUT"}


def template(*, accounts: list[tuple[str, str]], categories: dict[str, dict[str, str]]) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = SHEET
    sheet.append(HEADERS)
    sheet.freeze_panes = "A2"
    for column in sheet.columns:
        sheet.column_dimensions[column[0].column_letter].width = 20
    account_sheet = workbook.create_sheet("资金账户")
    account_sheet.append(("资金账户编码", "资金账户名称"))
    for account in accounts:
        account_sheet.append(account)
    category_sheet = workbook.create_sheet("收支科目")
    category_sheet.append(("收支方向", "科目编码", "科目名称"))
    for direction, label in (("IN", "收入"), ("OUT", "支出")):
        for code, name in categories[direction].items():
            category_sheet.append((label, code, name))
    for reference in (account_sheet, category_sheet):
        reference.freeze_panes = "A2"
        for row in reference.iter_rows():
            for cell in row:
                cell.data_type = "s"
        for column in reference.columns:
            reference.column_dimensions[column[0].column_letter].width = 26
    # 命名区域避免 Excel 内联列表 255 字符限制，并支持逐行收支科目联动。
    options = workbook.create_sheet("下拉选项")
    options.sheet_state = "hidden"
    lists = {
        "studio_directions": ["收入", "支出"],
        "studio_accounts": [code for code, _ in accounts],
        "studio_income": list(categories["IN"]),
        "studio_expense": list(categories["OUT"]),
        "studio_empty": [],
    }
    for column, (name, values) in enumerate(lists.items(), 1):
        letter = chr(64 + column)
        for row, value in enumerate(values, 1):
            cell = options.cell(row, column, value)
            cell.data_type = "s"
        workbook.defined_names.add(DefinedName(
            name, attr_text=f"'下拉选项'!${letter}$1:${letter}${max(1, len(values))}",
        ))
    for column, formula, label in (
        ("B", "studio_directions", "收支方向"),
        ("C", "studio_accounts", "资金账户"),
        ("D", 'IF(OR($B2="收入",$B2="IN"),studio_income,IF(OR($B2="支出",$B2="OUT"),studio_expense,studio_empty))', "科目"),
    ):
        validation = DataValidation(
            type="list", formula1=formula, allow_blank=True, showDropDown=False,
            showErrorMessage=True, errorStyle="stop", errorTitle="选项无效",
            error=f"{label}请从下拉列表选择；科目须先选择收支方向。",
        )
        sheet.add_data_validation(validation)
        validation.add(f"{column}2:{column}{MAX_ROWS + 1}")
    buffer = BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def read_rows(content: bytes) -> list[tuple[int, tuple]]:
    return read_template_rows(content, sheet_name=SHEET, headers=HEADERS)
