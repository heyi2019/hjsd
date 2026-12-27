"""shared.orders.installment_amounts：分期总应收与剩余应收口径。

原在 `app/installments/_shared.py::total_receivable`，被 installments
与 customer_center 两个域直接引用。放在 installments 下导致 customer_center 反向依赖 installments
（形成 `customer_center ↔ installments` 双向环）。

归位理由（满足 shared 层三条判据）：
1. 被 ≥2 个业务域直接引用；
2. 自身不属于任何单一域——它是「分期应收怎么算」的纯公式；
3. 只依赖 core（to_money）与标准库，不依赖任何业务域。

**口径红线**：总应收 = 首付 + 每期 × 余款期数 + 末期调整 − 减免。
调用方既可以是 `Installment` ORM 实体，也可以是 `InstallmentOut` 输出模型；
两侧不得再各自复制公式，否则口径漂移。
"""
from __future__ import annotations

from decimal import Decimal
from typing import Any, Protocol

from app.core.money import to_money


def display_period(period_no: int, down_payment: Decimal) -> int:
    """合约内部首付键仍为 0，有首付时业务期号整体加一。"""
    return period_no + int(down_payment > 0)


def period_balance(row):
    """单期原始余额，适用于金额字段和 SQL 列。负数保留给核对逻辑。"""
    return row.due_amount - row.received_amount - row.waived_amount


def period_unpaid(row):
    """只判断是否未收满，避免筛选时逐行计算余额。"""
    return row.received_amount + row.waived_amount < row.due_amount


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


def receivable_amount(down_payment: Any, per_period: Any, periods: Any, adjustment: Any, waived: Any) -> Any:
    """金额已归一化，参数可为 Decimal 或 SQL 列表达式。"""
    return down_payment + per_period * periods + adjustment - waived


def unpaid_balance(receivable: Any, paid: Any, bad_debt: Any) -> Any:
    """扣除实收和坏账，调用方按运行环境处理取消状态和零下限。"""
    return receivable - paid - bad_debt


def total_receivable(installment: ReceivableLike) -> Decimal:
    """总应收 = 首付 + 每期 × 余款期数 + 末期调整 − 减免（全站唯一口径）。"""
    return receivable_amount(
        to_money(installment.down_payment), to_money(installment.per_period), int(installment.periods),
        to_money(installment.final_period_adjustment or 0), to_money(installment.waived_amount),
    )


def remaining_receivable(installment: RemainingReceivableLike) -> Decimal:
    """取消合约为零；其他合约扣除已收和坏账，最低为零。"""
    if installment.status == "CANCELLED":
        return Decimal("0.00")
    return max(
        unpaid_balance(total_receivable(installment), to_money(installment.paid_amount), to_money(installment.bad_debt_amount or 0)),
        Decimal("0.00"),
    )


__all__ = ["ReceivableLike", "RemainingReceivableLike", "total_receivable", "remaining_receivable",
           "receivable_amount", "unpaid_balance", "period_balance", "period_unpaid"]
