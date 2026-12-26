"""分期按钮可用动作（available_actions）的后端唯一口径。

把原先散在前端 `contractColumns.tsx` 的 9 处状态/处置判定等价搬运到后端单点下发：
前端只回显本模块给出的动作 key，不再自行拼状态白名单数组。

写路径仍负责最终校验；列表操作应符合对应的合约状态限制。
"""
from __future__ import annotations

from decimal import Decimal
from typing import Iterable

from app.business.shared.cancellation.installment_cancellation import CANCELLABLE_INSTALLMENT_STATUSES
from app.domain.enums import (
    InstallmentDispositionAction,
    InstallmentStatus,
    ScheduleStatus,
)
from ._shared import SCHEDULE_CLOSED_STATUSES

# 下发给前端的稳定动作 key（契约，勿随意改名）
PAY = "pay"
DELIVER = "deliver"
RECOVER = "recover"
CANCEL = "cancel"
SETTLE_EARLY = "settle_early"
DEFAULT = "default"
WAIVE = "waive"
EXTEND = "extend"

# 合约级动作可用状态。
_PAY_BLOCKED = frozenset({
    InstallmentStatus.SETTLED.value,
    InstallmentStatus.DELIVERED.value,
    InstallmentStatus.CLOSED.value,
    InstallmentStatus.CANCELLED.value,
})  # disabled = status ∈ 此集合
_DELIVER_ALLOWED = frozenset({InstallmentStatus.SETTLED.value})  # disabled = status != SETTLED
_RECOVER_ALLOWED = frozenset({
    InstallmentStatus.OVERDUE.value,
    InstallmentStatus.DEFAULTED.value,
})  # 需 status ∈ 此集合，且无 RECOVER 处置
_SETTLE_ALLOWED = CANCELLABLE_INSTALLMENT_STATUSES  # 与终止退款同口径
_DEFAULT_ALLOWED = frozenset({
    InstallmentStatus.OVERDUE.value,
})  # disabled = status ∉ 此集合

# 期次级：仅看期次状态，与改造前一致（不额外看 received_amount）
_SCHEDULE_BLOCKED = frozenset({
    ScheduleStatus.PAID.value,
    ScheduleStatus.WAIVED.value,
})

_RECOVER_ACTION = InstallmentDispositionAction.RECOVER.value


def available_installment_actions(
    status: str, disposition_actions: Iterable[str], *, fully_collected: bool = False,
    has_overdue_period: bool = True,
) -> list[str]:
    """合约级可用动作（等价搬运前端 7 处判定）。

    返回顺序固定，前端只做 `includes` 判定，不依赖顺序。
    `disposition_actions` 为该合约已有处置记录 action 列表（RECOVER / RESELL）。
    """
    if status == InstallmentStatus.DEFAULTED.value and fully_collected:
        return [SETTLE_EARLY]
    actions: list[str] = []
    if status not in _PAY_BLOCKED:
        actions.append(PAY)
    if status in _DELIVER_ALLOWED:
        actions.append(DELIVER)

    existing = set(disposition_actions)
    has_recover = _RECOVER_ACTION in existing
    if status in _RECOVER_ALLOWED and has_overdue_period and not has_recover:
        actions.append(RECOVER)
    if status in CANCELLABLE_INSTALLMENT_STATUSES:
        actions.append(CANCEL)
    if status in _SETTLE_ALLOWED:
        actions.append(SETTLE_EARLY)
    if status in _DEFAULT_ALLOWED and has_overdue_period:
        actions.append(DEFAULT)
    # 回收库存售出时自动关联原合约，无需手动选择出售订单。
    return actions


def available_schedule_actions(
    status: str,
    contract_status: str | None,
    *,
    due_amount: Decimal,
    received_amount: Decimal,
    waived_amount: Decimal,
) -> list[str]:
    """按写入规则返回有未收金额且未收过款的期次动作。"""
    if (contract_status in SCHEDULE_CLOSED_STATUSES or status in _SCHEDULE_BLOCKED
        or received_amount > 0 or received_amount + waived_amount >= due_amount):
        return []
    return [WAIVE, EXTEND]


__all__ = [
    "PAY", "DELIVER", "RECOVER", "CANCEL", "SETTLE_EARLY", "DEFAULT",
    "WAIVE", "EXTEND",
    "available_installment_actions", "available_schedule_actions",
]
