"""公司分润比例与可分配利润（BAS-06-03 口径计算）。

比例读取、分润口径与比例/金额换算不包含写路径。
"""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP
from typing import NamedTuple

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import OrderProfitAllocation

from app.shared.orders.order_access import get_order


class AllocationCandidate(NamedTuple):
    """分润判定、台账分组及工作台提醒使用的订单字段。"""
    id: int
    order_no: str
    order_type: str
    status: str
    profit_rule_id: int | None


class AllocationLine(NamedTuple):
    """台账和分润对账统一使用的只读分配行。"""
    id: int
    order_id: int
    user_id: int | None
    role: str
    allocation_type: str | None
    allocation_rate: Decimal
    allocation_amount: Decimal

    @classmethod
    def columns(cls):
        """查询列始终按只读行的字段顺序排列。"""
        return tuple(getattr(OrderProfitAllocation, name) for name in cls._fields)


AllocationRow = OrderProfitAllocation | AllocationLine


@dataclass(frozen=True)
class MatchedRule:
    """订单匹配结果。工资快照只属于本单，不写入共享的规则对象。"""
    id: int
    rule_type: str
    profit_rate: Decimal | None
    loss_rate: Decimal | None
    snapshot: dict | None


def validate_amount_directions(amounts: list[Decimal], profit: Decimal) -> None:
    """每笔金额均须与订单盈亏方向一致，禁止正负互抵掩盖超额分配。"""
    if any((profit > 0 and amount < 0) or (profit < 0 and amount > 0) or (profit == 0 and amount != 0) for amount in amounts):
        raise Validation("每笔分润金额方向必须与订单利润一致")


def company_rate_for_order(
    order_profit: Decimal, *, rule: MatchedRule | None, allocations: Sequence[AllocationRow],
) -> Decimal | None:
    """规则 1 使用该订单的公司比例，规则 2 使用公司设置。"""
    if rule is None:
        return None
    if rule.snapshot and rule.snapshot.get("company_rate") is not None:
        return Decimal(rule.snapshot["company_rate"])
    if rule.rule_type == "profit_allocation_rule_01":
        company = next((row for row in allocations if row.user_id is None and row.allocation_type in {None, "COMPANY"}), None)
        if company is None:
            return None
        rate = to_money(company.allocation_rate or 0)
        amount = to_money(company.allocation_amount or 0)
        if not rate and amount:
            return None
        if rate < 0 or rate > 100:
            raise Validation("公司分润比例必须在 0% 到 100% 之间")
        return rate
    rate = rule.loss_rate if order_profit < 0 else rule.profit_rate
    return to_money(rate) if rate is not None else None


def order_profit_of(session: Session, order: Order) -> Decimal:
    """订单总利润（orders/amounts 同源）。"""
    from app.shared.orders.order_amounts import order_amounts

    return to_money(order_amounts(session, order.id)["PROFIT"])


def allocatable_profit_for(order_profit: Decimal, company_rate: Decimal) -> Decimal:
    """扣除公司比例后的可分配利润。"""
    return (order_profit * (Decimal("100") - company_rate) / Decimal("100")).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )


def company_amount_for(order_profit: Decimal, company_rate: Decimal) -> Decimal:
    """扣除可分配利润后的公司金额（反推，保证公司金额 + 人员金额 = 利润守恒）。"""
    return order_profit - allocatable_profit_for(order_profit, company_rate)


def allocation_terms(
    order_profit: Decimal, *, rule: MatchedRule | None, allocations: list[OrderProfitAllocation],
) -> dict[str, Decimal | None]:
    """根据同一次读取的利润、规则和分配记录计算口径。"""
    company_rate = company_rate_for_order(
        order_profit, rule=rule, allocations=allocations,
    )
    return {
        "order_profit": order_profit,
        "company_rate": company_rate,
        "allocatable_profit": allocatable_profit_for(order_profit, company_rate) if company_rate is not None else None,
    }


def convert_action_allocation(
    session: Session,
    order_id: int,
    *,
    direction: str,
    value: Decimal,
    user: CurrentUser | None = None,
) -> Decimal | None:
    """Convert a grouped action share using the server's canonical order profit.

    比例分母与落库/对账统一为**订单总利润**：四项（入库/售出/运营/公司）合计
    100%、公司占其中的配置比例，故每一项的 rate 本就是相对总利润的百分比。
    换算若改用「可分配利润（扣公司后）」做基数，同一比例会算出偏小的金额
    （如利润 1000、公司 40%、BUY 20% → 换算 120 但对账 200），前端展示与
    实际应付对不上，故此处必须用 order_profit_of 的原值。
    """
    order = get_order(session, order_id, user)
    order_profit = order_profit_of(session, order)
    input_value = to_money(value)
    if direction == "RATE_TO_AMOUNT":
        if input_value < 0 or input_value > 100:
            raise Validation("分润比例必须在 0% 到 100% 之间")
        return (order_profit * input_value / Decimal("100")).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
    if direction == "AMOUNT_TO_RATE":
        if order_profit == 0:
            return None
        return (input_value * Decimal("100") / order_profit).quantize(
            Decimal("0.01"), rounding=ROUND_HALF_UP
        )
    raise Validation("不支持的分润换算方向")


__all__ = [
    "MatchedRule",
    "allocatable_profit_for",
    "allocation_terms",
    "company_amount_for",
    "company_rate_for_order",
    "convert_action_allocation",
    "order_profit_of",
]
