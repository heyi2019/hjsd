"""按订单适用的规则计算分润。跨期读取和编辑规则共用人员权重及分币逻辑。"""
from decimal import Decimal

from app.domain.trade_models.cashflow import OrderProfitAllocation

from .calculation import calculate_distribution, distribute_by_weight
from .terms import MatchedRule, allocatable_profit_for


def original_company_rate(rows: list[OrderProfitAllocation], fallback: Decimal) -> Decimal:
    """跨期时以分润保存时的公司比例还原人员份额，避免拿入库期比例反推历史余数。"""
    company = next((row for row in rows if row.user_id is None and row.allocation_type in (None, "COMPANY")), None)
    if company is None or company.allocation_rate is None or company.allocation_amount:
        return fallback
    return company.allocation_rate


def distribution_for_rule(
    rows: list[OrderProfitAllocation], profit: Decimal, company_rate: Decimal | None, rule: MatchedRule | None,
) -> tuple[list[OrderProfitAllocation], dict[int, Decimal], dict[int, Decimal], bool]:
    """读取不改写配置。仅规则二跨期换比例时按原权重重算，同期收支变化仍按余数规则校验。"""
    if rule and rule.snapshot:
        amounts = {int(k): Decimal(v) for k, v in rule.snapshot["row_amounts"].items()}
        rates = {int(k): Decimal(v) for k, v in rule.snapshot["row_rates"].items()}
        return rows, amounts, rates, False
    if rule and rule.cross_period_loss and profit < 0 and company_rate is not None:
        old_rate = original_company_rate(rows, company_rate)
        if old_rate != company_rate:
            # 只改独立的分润行，避免查询触发 ORM 自动写回或反复缩放。
            projected = [
                OrderProfitAllocation(
                    id=row.id, order_id=row.order_id, user_id=row.user_id, role=row.role,
                    allocation_type=row.allocation_type, allocation_rate=row.allocation_rate,
                    allocation_amount=row.allocation_amount,
                )
                for row in rows
            ]
            if not rescale_staff_shares(projected, profit, old_rate, company_rate):
                return rows, *calculate_distribution(rows, profit, old_rate)[1:3], True
            rows = projected
    return calculate_distribution(rows, profit, company_rate)


def rescale_staff_shares(
    rows: list[OrderProfitAllocation], profit: Decimal, old_rate: Decimal, new_rate: Decimal,
) -> bool:
    """规则二调整比例时按变更前的有效份额分摊新人员总额，保留人员行及余数接收顺序。"""
    effective, amounts, rates, pending = calculate_distribution(rows, profit, old_rate)
    staff = [row for row in effective if row.user_id is not None]
    if pending or not staff:
        return False
    amount_mode = any(row.allocation_amount for row in staff)
    if old_rate == 100:
        # 此时实际应付为零，沿用上次调到 100% 时保存的权重。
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
    if not amount_mode:
        percentages = distribute_by_weight(Decimal(100) - new_rate, weights)
        for row in staff:
            row.allocation_rate = percentages[row.id]
        _, actual, _, invalid = calculate_distribution(rows, profit, new_rate)
        if not invalid and all(actual[row.id] == shares[row.id] for row in staff):
            return True

    # 原为固定金额，或两位百分比不能精确表达分币时，保存精确金额。
    for row in staff:
        row.allocation_amount = shares[row.id]
        row.allocation_rate = Decimal(0)
    return True
