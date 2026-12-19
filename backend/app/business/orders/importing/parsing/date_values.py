"""完整回流中仅保存业务日期的字段解析。"""
from datetime import date, datetime

from app.core.errors import Validation


def parse_date_only(value: str) -> date:
    """拒绝时间后缀，避免把原始时分秒静默丢弃。"""
    return date.fromisoformat(value.strip())


def parse_optional_local_time(value: str, business_date: date) -> datetime | None:
    """时间可留空；填写时必须为同一天的无时区本地时间。"""
    if not value.strip():
        return None
    result = datetime.fromisoformat(value.strip())
    if result.tzinfo is not None or result.date() != business_date:
        raise ValueError("时间与业务日期不一致或包含时区")
    return result


def parse_import_timestamp(value: str, label: str) -> datetime | None:
    """主表日期补零点，时间原样保留；不能静默截断时区。"""
    raw = value.strip()
    if not raw:
        return None
    try:
        result = datetime.fromisoformat(raw)
    except ValueError as exc:
        raise Validation(f"{label}格式无效") from exc
    if result.tzinfo is not None:
        raise Validation(f"{label}不支持时区")
    return result
