from __future__ import annotations

from decimal import Decimal
from pydantic import BaseModel


class PoolBalanceOut(BaseModel):
    pool_id: int
    pool_code: str
    income: Decimal
    expense: Decimal
    transfer_in: Decimal
    transfer_out: Decimal
    adjustment: Decimal
    cash_balance: Decimal
    deposit_held: Decimal
    available: Decimal


class PoolBalanceTotalsOut(BaseModel):
    """资金账户余额汇总：服务端按 Decimal 聚合，前端只展示不再自己累加。"""

    pool_count: int
    cash_balance: Decimal
    # 可用余额 = 现金余额；押金占用已在 expense 扣过一次，不再二次减 deposit_held。
    available: Decimal
    deposit_held: Decimal


class PoolBalanceListOut(BaseModel):
    """批量余额：一次返回全部可见池的卡片与汇总，替代前端逐池 N+1。"""

    items: list[PoolBalanceOut]
    totals: PoolBalanceTotalsOut
