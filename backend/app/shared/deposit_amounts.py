"""押金余额计算。"""
from decimal import Decimal

from app.core.money import to_money


def outstanding_deposit_amount(paid: Decimal, returned: Decimal, lost: Decimal) -> Decimal:
    """实缴减已退和已损失，供校验、展示和提醒使用。"""
    return to_money(paid) - to_money(returned) - to_money(lost)
