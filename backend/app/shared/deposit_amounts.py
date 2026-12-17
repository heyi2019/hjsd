"""押金余额计算。"""
from decimal import Decimal

from app.core.money import to_money
from app.domain.enums import DepositStatus


def outstanding_deposit_amount(paid: Decimal, returned: Decimal, lost: Decimal) -> Decimal:
    """实缴减已退和已损失，供校验、展示和提醒使用。"""
    return to_money(paid) - to_money(returned) - to_money(lost)


def deposit_status_from_amounts(paid: Decimal, returned: Decimal, lost: Decimal) -> str:
    """有效押金按实际未处理额派生状态，损失优先于退还。"""
    settled = outstanding_deposit_amount(paid, returned, lost) <= 0
    if lost > 0:
        return DepositStatus.LOST.value if settled else DepositStatus.PARTIALLY_LOST.value
    if returned > 0:
        return DepositStatus.RETURNED.value if settled else DepositStatus.PARTIALLY_RETURNED.value
    return DepositStatus.PAID.value
