"""导入资金明细的方向与流水号校验。"""
from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation

from app.core.errors import Validation
from app.core.money import to_money
from app.domain.cashflow_attributes import normalize_cashflow_category
from app.domain.enums import AccountingAttribute
from app.shared.numbering import CASHFLOW_NUMBER_PATTERN, match_sequence_number

_DIRECTIONS = {"IN": "IN", "OUT": "OUT", "收入": "IN", "支出": "OUT"}


def direction_for_cashflow_number(direction: str, number: str) -> str | None:
    normalized = _DIRECTIONS.get(direction.strip().upper())
    match = match_sequence_number(CASHFLOW_NUMBER_PATTERN, number.strip().upper())
    if normalized is None or match is None or match.group(1) != ("SR" if normalized == "IN" else "ZC"):
        return None
    return normalized


def cashflow_source_error(source: str, source_id: str, entry_source: str | None) -> str | None:
    if entry_source not in {None, "ORDER_CASHFLOW"} or (entry_source and source != "MANUAL"):
        return "资金流水登记入口无效"
    if (source == "MANUAL" and source_id) or (source in {"ORDER", "ORDER_EVENT", "REVERSAL"} and not source_id) or source not in {"MANUAL", "ORDER", "ORDER_EVENT", "REVERSAL"}:
        return "关联业务的资金流水须连同来源凭证处理，不能作为手工流水导入"
    return None


def parse_cashflow_values(row: dict[str, str], source: str) -> tuple[str, str, Decimal]:
    category = normalize_cashflow_category(row.get("业务类别编码", ""))
    if not re.fullmatch(r"[A-Z][A-Z0-9_]{0,31}", category.upper()):
        raise Validation("请填写有效的业务类别编码")
    attribute = row.get("核算属性", "").strip().upper()
    if attribute not in AccountingAttribute.values():
        raise Validation("核算属性无效，请填写系统核算属性编码")
    if source == "MANUAL":
        direction = _DIRECTIONS.get(row.get("方向", "").strip().upper())
        allowed = {"IN": {"OTHER_INCOME", "REFUND"}, "OUT": {"OTHER_EXPENSE", "REFUND"}}
        if category in {"BUY", "SELL", "CANCEL", "REBATE", "DEPOSIT_HOLD", "DEPOSIT_RELEASE", "DEPOSIT_LOSS",
                        "TRANSFER", "REVERSAL"} or (direction and attribute not in allowed[direction]):
            raise Validation("手工流水的业务类别或核算属性无效，交易和返点必须关联来源凭证")
    try:
        amount = to_money(row.get("金额", ""))
    except (ValueError, InvalidOperation) as exc:
        raise Validation("资金金额无效") from exc
    if amount < 0 or (amount == 0 and source != "ORDER_EVENT"):
        raise Validation("资金金额必须大于零")
    if amount >= Decimal("10000000000000000"):
        raise Validation("资金金额超出支持范围")
    return category, attribute, amount
