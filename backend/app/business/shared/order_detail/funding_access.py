"""订单日期联动与明细编辑共用的资金权限判定。"""
from app.core.security import (
    CurrentUser, PERM_DEPOSIT_UPDATE, PERM_FINANCE_ORDER_EVENT_POST, PERM_FINANCE_READ,
    PERM_ORDER_EVENT_POST,
)


def can_change_funding(user: CurrentUser, source: str, pool_id: int | None, category: str = "") -> bool:
    if pool_id is None or not user.can_see_pool(pool_id):
        return False
    if source in {"INSTALLMENT", "ORDER_EVENT"} and not user.can_change_action(category, source=source):
        return False
    if source == "DEPOSIT":
        return user.has(PERM_DEPOSIT_UPDATE)
    if source == "INSTALLMENT":
        return user.has_any((PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST))
    if source == "MANUAL" and not user.has(PERM_FINANCE_READ):
        return False
    return user.has(PERM_ORDER_EVENT_POST)
