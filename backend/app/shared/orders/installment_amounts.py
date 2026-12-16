"""shared.orders.installment_amounts：分期总应收与剩余应收口径。

原在 `app/installments/_shared.py::total_receivable`，被 installments
与 customer_center 两个域直接引用。放在 installments 下导致 customer_center 反向依赖 installments
（形成 `customer_center ↔ installments` 双向环）。

归位理由（满足 shared 层三条判据）：
1. 被 ≥2 个业务域直接引用；
2. 自身不属于任何单一域——它是「分期应收怎么算」的纯公式；
3. 只依赖 core（to_money）与标准库，不依赖任何业务域。

**口径红线**：总应收 = 首付 + 每期 × 期数 + 末期调整 − 减免。
调用方既可以是 `Installment` ORM 实体，也可以是 `InstallmentOut` 输出模型；
两侧不得再各自复制公式，否则口径漂移。
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any, Protocol

from app.core.money import to_money


class ReceivableLike(Protocol):
    """总应收公式依赖的最小字段集：ORM 实体与 Pydantic 输出模型都满足。"""

    down_payment: Any
    per_period: Any
    periods: int
    final_period_adjustment: Any
    waived_amount: Any


class RemainingReceivableLike(ReceivableLike, Protocol):
    paid_amount: Any
    bad_debt_amount: Any
    status: str


def total_receivable(installment: ReceivableLike) -> Decimal:
    """总应收 = 首付 + 每期 × 期数 + 末期调整 − 减免（全站唯一口径）。"""
    return (
        to_money(installment.down_payment)
        + to_money(installment.per_period) * int(installment.periods)
        + to_money(installment.final_period_adjustment or 0)
        - to_money(installment.waived_amount)
    )


def remaining_receivable(installment: RemainingReceivableLike) -> Decimal:
    """取消合约为零；其他合约扣除已收和坏账，最低为零。"""
    if installment.status == "CANCELLED":
        return Decimal("0.00")
    return max(
        total_receivable(installment) - to_money(installment.paid_amount) - to_money(installment.bad_debt_amount or 0),
        Decimal("0.00"),
    )


__all__ = ["ReceivableLike", "RemainingReceivableLike", "total_receivable", "remaining_receivable"]
