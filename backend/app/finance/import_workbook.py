"""工作室收支和历史工资导入共用的 Excel 读取限制与日期解析。"""
from datetime import date, datetime, time
from io import BytesIO
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile

from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from app.core.errors import Validation

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_ROWS = 500


def read_template_rows(content: bytes, *, sheet_name: str, headers: tuple[str, ...]) -> list[tuple[int, tuple]]:
    if len(content) > MAX_FILE_BYTES:
        raise Validation("Excel 文件最大支持 10 MB")
    try:
        with ZipFile(BytesIO(content)) as archive:
            files = archive.infolist()
            if len(files) > 1000 or sum(item.file_size for item in files) > 64 * 1024 * 1024:
                raise Validation("Excel 展开后过大")
        workbook = load_workbook(BytesIO(content), read_only=True, keep_links=False)
        try:
            if sheet_name not in workbook.sheetnames:
                raise Validation(f"请使用模板中的「{sheet_name}」工作表")
            sheet = workbook[sheet_name]
            if (sheet.max_column or 0) > len(headers) or (sheet.max_row or 0) > MAX_ROWS + 1:
                raise Validation(f"请保留模板列，每批最多 {MAX_ROWS} 行")
            rows = sheet.iter_rows(max_col=len(headers) + 1)
            header = tuple(cell.value for cell in next(rows, ()))
            if header != (*headers, None):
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
