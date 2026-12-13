"""只接受可核对的模型用量及费用，不从未知费率反推价格。"""
from decimal import Decimal, InvalidOperation
import re


def metrics(usage):
    if not isinstance(usage, dict):
        return {}
    result = {key: value for key, value in usage.items()
              if key in ("prompt_tokens", "completion_tokens", "total_tokens", "images")
              and type(value) is int and 0 <= value < 10 ** 15}
    currency = usage.get("currency")
    if not isinstance(currency, str) or not re.fullmatch("[A-Z]{3}", currency):
        return result
    for key in ("cost", "estimated_cost"):
        if usage.get(key) is None:
            continue
        try:
            cost = Decimal(str(usage[key]))
        except InvalidOperation:
            continue
        if cost.is_finite() and 0 <= cost < 10 ** 12 and cost.as_tuple().exponent >= -12:
            result.update(cost=format(cost, "f"), currency=currency,
                          source="实际" if key == "cost" else "估算")
            break
    return result
