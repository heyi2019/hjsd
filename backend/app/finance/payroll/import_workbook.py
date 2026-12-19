"""历史工资 Excel 模板和有界文件解析。"""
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
