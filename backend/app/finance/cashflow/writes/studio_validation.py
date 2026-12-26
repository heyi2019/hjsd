"""工作室手工收支及导入共用的科目、权限和金额校验。"""
from __future__ import annotations
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.input_validation import positive_amount
from app.core.errors import PermissionDenied, Validation
from app.core.security import CurrentUser
from app.domain.enums import Direction
from app.domain.options import OptionSet
from app.finance.attributes import MANUAL_EXCLUDED_CATEGORIES, STUDIO_CAPITAL, STUDIO_EXPENSE_ATTRIBUTE, STUDIO_INCOME_ATTRIBUTE, normalize_cashflow_category
from app.shared.options.option_archive import archived_option_values
from app.finance._common import _text


def check_capital(direction: str, category: str, user: CurrentUser | None) -> None:
    if category in STUDIO_CAPITAL:
        expected, permission = STUDIO_CAPITAL[category]
        if user is None or not user.has(permission):
            raise PermissionDenied("无权办理该资金业务", details={"required": [permission]})
        if direction != expected:
            raise Validation("资金科目与收支方向不符")


def validate_studio_category_enabled(session: Session, direction: str, category: str, user: CurrentUser | None) -> None:
    check_capital(direction, category, user)
    code = "STUDIO_EXPENSE_ITEM" if direction == Direction.OUT.value else "STUDIO_INCOME_ITEM"
    row = session.scalar(select(OptionSet).where(OptionSet.code == code).with_for_update().execution_options(populate_existing=True))
    item = next((item for item in (row.options or []) if item.get("value") == category), None) if row else None
    if item:
        if item.get("disabled"):
            raise Validation("费用科目已停用，请重新选择", details={"field": "category"})
        return
    if category in archived_option_values(session, code):
        raise Validation("费用科目已删除，请重新选择", details={"field": "category"})


def normalize_studio_cashflow_fields(
    *,
    direction: str,
    accounting_attribute: str | None,
    category: str,
    amount: Any,
) -> tuple[str, str, str, Decimal]:
    try:
        normalized_direction = Direction(direction).value
    except ValueError as exc:
        raise Validation(f"direction 必须为 {Direction.values()}", details={"field": "direction"}) from exc
    label = _text(
        category,
        field="category",
        message="category 不能为空",
        uppercase=False,
        type_message="category 必须为文本",
    )
    label = normalize_cashflow_category(label)
    default_accounting_attribute = (
        STUDIO_EXPENSE_ATTRIBUTE if normalized_direction == Direction.OUT.value else STUDIO_INCOME_ATTRIBUTE
    )
    normalized_accounting_attribute = accounting_attribute or default_accounting_attribute
    if normalized_direction == Direction.OUT.value and normalized_accounting_attribute != STUDIO_EXPENSE_ATTRIBUTE:
        raise Validation("工作室支出必须使用运营费用科目", details={"field": "accounting_attribute"})
    if normalized_direction == Direction.IN.value and normalized_accounting_attribute != STUDIO_INCOME_ATTRIBUTE:
        raise Validation("工作室收入必须使用回收收入科目", details={"field": "accounting_attribute"})
    # 历史手工流水可能使用过取消押金分类，仍在报表中保留；新写入不得再使用。
    if label in MANUAL_EXCLUDED_CATEGORIES or label == "DEPOSIT_CANCEL":
        raise Validation("该科目不属于工作室手工收支", details={"field": "category"})
    return (
        normalized_direction,
        normalized_accounting_attribute,
        label,
        positive_amount(amount, field="amount"),
    )
