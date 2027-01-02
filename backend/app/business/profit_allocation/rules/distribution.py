"""按订单适用的规则计算分润。盈亏切换和编辑规则共用人员权重及分币逻辑。"""
from collections.abc import Sequence
from decimal import Decimal
from typing import NamedTuple

from app.domain.trade_models.cashflow import OrderProfitAllocation

from ..calculation import calculate_distribution, distribute_by_weight
from ..terms import AllocationRow, MatchedRule, allocatable_profit_for, company_rate_for_order


def original_company_rate(rows: Sequence[AllocationRow], fallback: Decimal) -> Decimal:
    """以保存时的公司比例还原人员份额，避免把比例变化全部分给末位人员。"""
    company = next((row for row in rows if row.user_id is None and row.allocation_type in (None, "COMPANY")), None)
    if company is None or company.allocation_rate is None or company.allocation_amount:
        return fallback
    return company.allocation_rate


def allocation_copies(rows: Sequence[AllocationRow]) -> list[OrderProfitAllocation]:
    """独立计算有效分润，避免 ORM 自动写回覆盖原配置。"""
    return [
        OrderProfitAllocation(
            id=row.id, order_id=row.order_id, user_id=row.user_id, role=row.role,
            allocation_type=row.allocation_type, allocation_rate=row.allocation_rate,
            allocation_amount=row.allocation_amount,
        )
        for row in rows
    ]


def distribution_for_rule(
    rows: Sequence[AllocationRow], profit: Decimal, company_rate: Decimal | None, rule: MatchedRule | None,
) -> tuple[Sequence[AllocationRow], dict[int, Decimal], dict[int, Decimal], bool]:
    """读取不改写配置。公司比例变化时按原权重重算，比例不变则沿用原有余数校验。"""
    if rule and rule.snapshot:
        amounts = {int(k): Decimal(v) for k, v in rule.snapshot["row_amounts"].items()}
        rates = {int(k): Decimal(v) for k, v in rule.snapshot["row_rates"].items()}
        return rows, amounts, rates, False
    if rule and company_rate is not None:
        old_rate = original_company_rate(rows, company_rate)
        if old_rate != company_rate:
            projected = allocation_copies(rows)
            if not rescale_staff_shares(projected, profit, old_rate, company_rate):
                _, amounts, rates, _ = calculate_distribution(rows, profit, old_rate)
                return rows, amounts, rates, True
            rows = projected
    return calculate_distribution(rows, profit, company_rate)


class PersonnelDistribution(NamedTuple):
    rows: Sequence[AllocationRow]
    company_rate: Decimal | None
    amounts: dict[int, Decimal]
    rates: dict[int, Decimal]
    pending: bool
    by_user: dict[int, Decimal]


def personnel_distribution(rows: Sequence[AllocationRow], profit: Decimal,
                           rule: MatchedRule | None) -> PersonnelDistribution:
    """工资预览、锁薪和损益共用同一次逐行分币结果。待调整订单不计人员金额。"""
    rate = company_rate_for_order(profit, rule=rule, allocations=rows)
    rows, amounts, rates, pending = distribution_for_rule(rows, profit, rate, rule)
    by_user = {}
    if rate is not None and not pending:
        for row in rows:
            if row.user_id is not None:
                by_user[row.user_id] = by_user.get(row.user_id, Decimal("0.00")) + amounts[row.id]
    return PersonnelDistribution(rows, rate, amounts, rates, pending, by_user)


def rescale_staff_shares(
    rows: list[OrderProfitAllocation], profit: Decimal, old_rate: Decimal, new_rate: Decimal,
) -> bool:
    """规则二调整比例时按变更前的有效份额分摊新人员总额，保留人员行及余数接收顺序。"""
    _, amounts, rates, pending = calculate_distribution(rows, profit, old_rate)
    # 只更新传入的可写人员行。计算时补出的公司行不参与人员权重。
    staff = [row for row in rows if row.user_id is not None]
    if not staff:
        return False
    fixed = [row.allocation_amount for row in staff if row.allocation_amount]
    amount_mode = bool(fixed)
    # 盈亏反转时，旧金额的符号和绝对值都不能直接套用到新利润，只取人员间的权重。
    reversed_sign = amount_mode and all(value * profit < 0 for value in fixed)
    if pending and not (reversed_sign or (amount_mode and profit == 0)):
        return False
    if old_rate == 100 or reversed_sign or profit == 0:
        # 公司全额承担、固定金额反向或利润归零时，使用原始权重。
        weights = {row.id: abs(row.allocation_amount) if amount_mode else row.allocation_rate for row in staff}
    else:
        weights = {row.id: abs(amounts[row.id]) if amount_mode else rates[row.id] for row in staff}
    if not any(weights.values()):
        weights = {row.id: rates[row.id] for row in staff}
    if not any(weights.values()):
        weights[max(weights)] = Decimal(1)
    for row in rows:
        if row.user_id is None and row.allocation_type in (None, "COMPANY"):
            row.allocation_rate = new_rate
            row.allocation_amount = Decimal(0)
    if new_rate == 100:
        for row in staff:
            if amount_mode:
                row.allocation_amount = weights[row.id].copy_sign(profit)
                row.allocation_rate = Decimal(0)
            else:
                row.allocation_rate = weights[row.id]
        return True

    shares = distribute_by_weight(allocatable_profit_for(profit, new_rate), weights)
    if not amount_mode or profit == 0:
        percentages = distribute_by_weight(Decimal(100) - new_rate, weights)
        for row in staff:
            row.allocation_rate = percentages[row.id]
            row.allocation_amount = Decimal(0)
        _, actual, _, invalid = calculate_distribution(rows, profit, new_rate)
        if not invalid and all(actual[row.id] == shares[row.id] for row in staff):
            return True

    # 原为固定金额，或两位百分比不能精确表达分币时，保存精确金额。
    for row in staff:
        row.allocation_amount = shares[row.id]
        row.allocation_rate = Decimal(0)
    return True
