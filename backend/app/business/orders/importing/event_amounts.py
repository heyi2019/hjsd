"""订单操作明细的金额解析，供预检和实际导入共用。"""
from decimal import Decimal

from app.core.errors import Validation
from app.core.money import to_money


def parse_event_amount(event_type: str, raw: str) -> Decimal:
    value = raw.strip()
    if not value and event_type == "BUY":
        raise Validation("请填写实际买入金额；零成本时填写 0")
    if not value and event_type == "CANCEL":
        raise Validation("请填写实际退款金额；无退款时填写 0")
    if not value and event_type == "SELL":
        raise Validation("请填写售出金额")
    try:
        amount = to_money(value or "0")
    except (TypeError, ValueError) as exc:
        raise Validation("操作金额格式无效") from exc
    if event_type in {"BUY", "CANCEL"} and amount < 0:
        raise Validation("买入或退款金额不能为负数")
    if event_type == "SELL" and amount <= 0:
        raise Validation("售出金额必须大于 0")
    if event_type in {"BUY", "SELL", "CANCEL"} and abs(amount) >= Decimal("10000000000000000"):
        raise Validation("操作金额超出支持范围")
    return amount
