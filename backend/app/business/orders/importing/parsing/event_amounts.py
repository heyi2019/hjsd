"""订单操作明细的金额、业务日和历史售价标记，供预检和实际导入共用。"""
from datetime import date
from decimal import Decimal
import json
from typing import Any

from app.business.shared.listing_state import validate_listing_stamp
from app.core.errors import Validation
from app.core.money import to_money

from .date_values import parse_date_only, parse_optional_local_time
from .event_codes import OPERATION_CODES, PORTION_CODES


def parse_event_values(event_type: str, row: dict[str, str]) -> tuple[Decimal, date, dict[str, Any]]:
    try:
        occurred = parse_date_only(row.get("动作时间", ""))
        extra = json.loads(row.get("运营详情(JSON)") or "{}")
        if not isinstance(extra, dict):
            raise ValueError
    except (TypeError, ValueError) as exc:
        raise Validation("运营时间或详情格式无效") from exc
    if event_type == "OPERATE":
        validate_listing_stamp(OPERATION_CODES.get(row.get("运营动作", "").strip().upper()), occurred, extra)
    value = row.get("金额", "").strip()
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
    missing = extra.get("historical_sale_amount_missing", False)
    if "historical_sale_amount_missing" in extra and not (
        missing is True and event_type == "SELL" and amount == 0
        and row.get("订单号", "").strip().upper().startswith("DG")
        and PORTION_CODES.get(row.get("金额归属", "").strip().upper()) == "GROSS"
        and row.get("结算方式", "").strip().upper() in {"", "FULL", "全款"}
        and extra.get("sale_mode") == "FULL" and extra.get("historical_sale_at")
    ):
        raise Validation("仅历史代挂全款售出可标记未填售价并以零占位")
    if event_type == "SELL" and "historical_sale_at" in extra:
        stamp = extra["historical_sale_at"]
        try:
            if not isinstance(stamp, str) or parse_optional_local_time(stamp, occurred) is None:
                raise ValueError
        except ValueError as exc:
            raise Validation("历史售卖时间须与售出日期一致且不能包含时区") from exc
    if event_type == "SELL" and amount <= 0 and not missing:
        raise Validation("售出金额必须大于 0")
    if event_type in {"BUY", "SELL", "CANCEL"} and abs(amount) >= Decimal("10000000000000000"):
        raise Validation("操作金额超出支持范围")
    return amount, occurred, extra
