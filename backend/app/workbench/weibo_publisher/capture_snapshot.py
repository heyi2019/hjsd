"""ERP 和本机助手共用的号库采集字段。保持纯 Python，独立助手无需安装服务端依赖。"""
import re


_FIELDS = ("game", "camp", "listedAt", "shelfStatus", "syncIssue", "capturedAt", "priceUpdatedAt")
_PRICE = re.compile(r"[0-9]{1,9}(?:\.[0-9]{1,2})?")


def ready(data):
    return data.get("warehouse") and data.get("discounted") and not data.get("error")


def capture_fields(data, stamp):
    fields = {key: data[key] for key in _FIELDS if data.get(key) not in (None, "")}
    # 与扩展同步口径一致。商户列表中未报价的列可能用 0 占位。
    for key in ("original", "cost", "display"):
        value = data.get(key)
        if isinstance(value, str) and _PRICE.fullmatch(value) and re.search(r"[1-9]", value):
            fields[key] = value
    if fields.get("shelfStatus") == "在售" and "cost" not in fields:
        fields.setdefault("syncIssue", "缺少折后提货价")
    return {**fields, "syncedAt": stamp}
