"""完整回流中仅保存业务日期的字段解析。"""
from datetime import date


def parse_date_only(value: str) -> date:
    """拒绝时间后缀，避免把原始时分秒静默丢弃。"""
    return date.fromisoformat(value.strip())
