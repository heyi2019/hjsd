"""返点明细预检和写入共用的标识、状态与收款信息解析。"""
from datetime import date, datetime
from decimal import Decimal

from app.core.errors import Validation
from app.core.money import to_money

from .date_values import parse_date_only, parse_optional_local_time


_TYPE = {"BUY": "BUY", "SELL": "SELL", "买号返点": "BUY", "卖号返点": "SELL"}
_STATUS = {"": "ACTIVE", "ACTIVE": "ACTIVE", "有效": "ACTIVE", "REVERSED": "REVERSED", "已撤销": "REVERSED"}


def parse_rebate_identity(row: dict[str, str], sheet: str, row_number: int) -> tuple[str, str, str]:
    order_no = row.get("订单号", "").strip().upper()
    number = row.get("返点单号", "").strip().upper()
    prefix = f"{order_no}-RB"
    suffix = number[len(prefix):] if number.startswith(prefix) else ""
    # 与 r"^<order_no>-RB\d{2,}$" 等价，避免逐行构造正则（isdecimal 与 \d 均匹配 Unicode 十进制数字）。
    if len(suffix) < 2 or not suffix.isdecimal():
        raise Validation("返点单号须与订单号对应", details={"sheet": sheet, "row": row_number})
    rebate_type = _TYPE.get(row.get("返点类型", "").strip().upper())
    if rebate_type is None:
        raise Validation("返点类型须为买号返点或卖号返点", details={"sheet": sheet, "row": row_number})
    status = _STATUS.get(row.get("返点状态", "").strip().upper())
    if status is None:
        raise Validation("返点状态无效", details={"sheet": sheet, "row": row_number})
    return number, rebate_type, status


def parse_rebate_receipt(row: dict[str, str], sheet: str, row_number: int) -> tuple[Decimal, date, datetime | None]:
    location = {"sheet": sheet, "row": row_number}
    try:
        collected = parse_date_only(row.get("收到日期", ""))
    except ValueError as exc:
        raise Validation("收到日期须填写有效日期，不能包含时间", details=location) from exc
    try:
        collected_at = parse_optional_local_time(row.get("返点时间", ""), collected)
    except ValueError as exc:
        raise Validation("返点时间须与业务日期一致且不能包含时区", details=location) from exc
    try:
        amount = to_money(row.get("返点金额", ""))
    except ValueError as exc:
        raise Validation("返点金额或收到日期无效", details=location) from exc
    return amount, collected, collected_at
