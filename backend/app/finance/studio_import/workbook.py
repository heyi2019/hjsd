"""工作室收支模板与 Excel 行解析。"""
from datetime import date, datetime, time
from io import BytesIO
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile

from openpyxl import Workbook, load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation

from app.core.errors import Validation

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_ROWS = 500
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
    if len(content) > MAX_FILE_BYTES:
        raise Validation("Excel 文件最大支持 10 MB")
    try:
        with ZipFile(BytesIO(content)) as archive:
            files = archive.infolist()
            if len(files) > 1000 or sum(item.file_size for item in files) > 64 * 1024 * 1024:
                raise Validation("Excel 展开后过大")
        workbook = load_workbook(BytesIO(content), read_only=True, keep_links=False)
        try:
            if SHEET not in workbook.sheetnames:
                raise Validation(f"请使用模板中的「{SHEET}」工作表")
            sheet = workbook[SHEET]
            if (sheet.max_column or 0) > len(HEADERS) or (sheet.max_row or 0) > MAX_ROWS + 1:
                raise Validation(f"请保留模板列，每批最多 {MAX_ROWS} 行")
            rows = sheet.iter_rows(max_col=len(HEADERS) + 1)
            header = tuple(cell.value for cell in next(rows, ()))
            if header != (*HEADERS, None):
                raise Validation("Excel 表头与模板不一致")
            result = []
            for number, cells in enumerate(rows, 2):
                if number > MAX_ROWS + 1 or cells[-1].value is not None:
                    raise Validation(f"请保留模板列，每批最多 {MAX_ROWS} 行")
                if any(cell.data_type == "f" for cell in cells):
                    raise Validation(f"第 {number} 行含公式，请先粘贴为值")
                values = tuple(cell.value for cell in cells[:-1])
                if any(value is not None for value in values):
                    result.append((number, values))
            if not result:
                raise Validation("Excel 中没有收支记录")
            return result
        finally:
            workbook.close()
    except (BadZipFile, OSError, ValueError, TypeError, KeyError, ParseError, InvalidFileException) as exc:
        raise Validation("Excel 文件格式无效") from exc


def occurred_on(value: object) -> date:
    if isinstance(value, datetime) and value.time() == time.min:
        return value.date()
    if type(value) is date:
        return value
    if isinstance(value, str):
        try:
            return date.fromisoformat(value.strip())
        except ValueError:
            pass
    raise Validation("发生日期请填写 Excel 日期或 YYYY-MM-DD")
