"""分润明细金额与尾差的共享计算。"""
from __future__ import annotations

from decimal import Decimal, ROUND_DOWN

from app.core.money import to_money_or_zero
from app.domain.trade_models.cashflow import OrderProfitAllocation

from .terms import allocatable_profit_for, company_amount_for


def _distribute_cents(target: Decimal, raw: dict[int, Decimal], rounded: dict[int, Decimal]) -> None:
    """把 target 与 rounded 合计的尾差（按分）逐分补到 raw 值上，使合计精确等于 target。

    规则：只给与尾差方向一致的 raw 值补（负数 raw 补负尾差）；每分按
    「与舍入后差值最大优先、同差按 key 升序」分配，与写入端「余数归末位」
    的口径一致。
    """
    cents = int((target - sum(rounded.values(), Decimal(0))) * 100)
    if not cents:
        return
    direction = Decimal("0.01") if cents > 0 else Decimal("-0.01")
    candidates = sorted(
        (key for key, value in raw.items() if value * direction > 0),
        key=lambda key: (-(abs(raw[key]) - abs(rounded[key])), key),
    )
    for key in candidates[:abs(cents)]:
        rounded[key] += direction


def allocation_bases(rows: list[OrderProfitAllocation], profit: Decimal) -> dict[int, Decimal]:
    """同一订单先统一分配尾差，再按人员筛选，确保各视图金额一致。"""
    fixed: dict[int, Decimal] = {}
    raw_rates: dict[int, Decimal] = {}
    for row in rows:
        amount = to_money_or_zero(row.allocation_amount)
        if amount != 0:
            fixed[row.id] = amount
        else:
            raw_rates[row.id] = profit * to_money_or_zero(row.allocation_rate) / Decimal("100")
    rounded = {key: value.quantize(Decimal("0.01"), rounding=ROUND_DOWN) for key, value in raw_rates.items()}
    fixed_total = sum(fixed.values(), Decimal("0"))
    target = (fixed_total + sum(raw_rates.values(), Decimal("0"))).quantize(Decimal("0.01")) - fixed_total
    _distribute_cents(target, raw_rates, rounded)
    return {**fixed, **rounded}


def _proportional(total: Decimal, weights: dict[int, Decimal]) -> dict[int, Decimal]:
    """按权重分配到分，尾差按余数和行 ID 确定。"""
    weight_sum = sum(weights.values(), Decimal(0))
    if not weight_sum:
        return {key: Decimal('0.00') for key in weights}
    raw = {key: total * weight / weight_sum for key, weight in weights.items()}
    result = {key: value.quantize(Decimal('0.01'), rounding=ROUND_DOWN) for key, value in raw.items()}
    _distribute_cents(total, raw, result)
    return result


def _last_staff_allocation(selected: list[OrderProfitAllocation]) -> OrderProfitAllocation:
    """末位接收人 = 落库顺序末位的人员行（id 最大）。

    写入端 complete_allocations 把余数加到最后一名人员；set_*_allocations
    按提交顺序顺序落库，末位人员 id 最大。读取端据此复现余数归属。
    """
    return max(selected, key=lambda row: row.id)


def _preserved_remainder(
    rows: list[OrderProfitAllocation], staff: list[OrderProfitAllocation], company: OrderProfitAllocation,
    profit: Decimal, company_rate: Decimal,
) -> tuple[dict[int, Decimal], dict[int, Decimal]] | None:
    """优先保留前面人员的配置，最后配置人员获得剩余；无法容纳时交原校验口径处理。"""
    from decimal import ROUND_HALF_UP

    selected = [row for row in staff if row.user_id is not None]
    if not selected or any(row.user_id is None and (to_money_or_zero(row.allocation_rate) or to_money_or_zero(row.allocation_amount)) for row in staff):
        return None
    last = _last_staff_allocation(selected)
    earlier = [row for row in selected if row is not last]
    personnel_rate = Decimal("100") - company_rate
    personnel_amount = allocatable_profit_for(profit, company_rate)
    amount_mode = any(to_money_or_zero(row.allocation_amount) != 0 for row in selected)
    amounts = {row.id: Decimal("0.00") for row in rows}
    rates = {row.id: Decimal("0.00") for row in rows}
    amounts[company.id] = company_amount_for(profit, company_rate)
    rates[company.id] = company_rate
    if company_rate == 100 and company.allocation_rate == 100:
        # 规则调至全归公司时人员权重仅用于恢复，当前应付均为零。
        return amounts, rates
    for row in earlier:
        fixed = to_money_or_zero(row.allocation_amount)
        rate = to_money_or_zero(row.allocation_rate)
        amounts[row.id] = fixed if fixed else (profit * rate / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        rates[row.id] = ((amounts[row.id] * Decimal("100") / profit).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                         if amount_mode and profit else rate)
    earlier_amount = sum((amounts[row.id] for row in earlier), Decimal("0"))
    earlier_rate = sum((rates[row.id] for row in earlier), Decimal("0"))
    wrong_sign = any((profit > 0 and amounts[row.id] < 0) or (profit < 0 and amounts[row.id] > 0)
                     or (profit == 0 and amounts[row.id] != 0) for row in earlier)
    if wrong_sign or abs(earlier_amount) > abs(personnel_amount) or (not amount_mode and earlier_rate > personnel_rate):
        return None
    if amount_mode and earlier_rate > personnel_rate:
        # 金额按分舍入后可能占总利润的比例高于人员名义比例；金额仍合法。
        rounded_rates = _proportional(personnel_rate, {row.id: abs(amounts[row.id]) for row in earlier})
        rates.update(rounded_rates)
        earlier_rate = sum(rounded_rates.values(), Decimal("0"))
    amounts[last.id] = personnel_amount - earlier_amount
    rates[last.id] = personnel_rate - earlier_rate
    return amounts, rates


def calculate_distribution(
    rows: list[OrderProfitAllocation], profit: Decimal, company_rate: Decimal | None
) -> tuple[list[OrderProfitAllocation], dict[int, Decimal], dict[int, Decimal], bool]:
    """计算有效分润和待调整状态，不改写原始配置。"""
    from decimal import ROUND_HALF_UP

    if not rows:
        return [], {}, {}, False
    if company_rate is None:
        # 历史订单未配置公司比例时，只展示实际保存的人员份额，不推定公司份额。
        amounts = allocation_bases(rows, profit)
        rates = {
            row.id: ((amounts[row.id] * Decimal("100") / profit).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                     if to_money_or_zero(row.allocation_amount) and profit else to_money_or_zero(row.allocation_rate))
            for row in rows
        }
        return rows, amounts, rates, False
    companies = [row for row in rows if row.allocation_type == 'COMPANY' or (row.allocation_type is None and row.user_id is None)]
    staff = [row for row in rows if row not in companies]
    if not companies:
        company = OrderProfitAllocation(id=-rows[0].order_id, order_id=rows[0].order_id, user_id=None, role='OWNER', allocation_type='COMPANY', allocation_rate=0, allocation_amount=0)
        companies = [company]
        rows = [*rows, company]
    selected = [row for row in staff if row.user_id is not None]
    if not selected:
        needs_adjustment = len(companies) > 1 or company_rate != Decimal("100") or any(
            to_money_or_zero(row.allocation_rate) or to_money_or_zero(row.allocation_amount) for row in staff
        )
        if needs_adjustment:
            return rows, allocation_bases(rows, profit), {row.id: to_money_or_zero(row.allocation_rate) for row in rows}, True
        amounts = {row.id: Decimal("0.00") for row in rows}
        rates = {row.id: Decimal("0.00") for row in rows}
        amounts[companies[0].id] = profit
        rates[companies[0].id] = company_rate
        return rows, amounts, rates, False
    preserved = _preserved_remainder(rows, staff, companies[0], profit, company_rate) if len(companies) == 1 else None
    if preserved is None:
        return rows, allocation_bases(rows, profit), {row.id: to_money_or_zero(row.allocation_rate) for row in rows}, True
    return rows, *preserved, False


def rescale_staff_shares(
    rows: list[OrderProfitAllocation], profit: Decimal, old_rate: Decimal, new_rate: Decimal,
) -> bool:
    """规则二调整比例时按变更前的有效份额分摊新人员总额，保留人员行及余数接收顺序。"""
    effective, amounts, rates, pending = calculate_distribution(rows, profit, old_rate)
    staff = [row for row in effective if row.user_id is not None]
    if pending or not staff:
        return False
    amount_mode = any(row.allocation_amount for row in staff)
    weights = {row.id: abs(amounts[row.id]) if amount_mode else rates[row.id] for row in staff}
    if old_rate == 100:
        weights = {row.id: abs(row.allocation_amount) if amount_mode else row.allocation_rate for row in staff}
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

    shares = _proportional(allocatable_profit_for(profit, new_rate), weights)
    percentages = _proportional(Decimal(100) - new_rate, weights)
    for row in staff:
        row.allocation_amount = shares[row.id] if amount_mode else Decimal(0)
        row.allocation_rate = Decimal(0) if amount_mode else percentages[row.id]
    # 两位百分比不能精确表达每个人应分的分币时，保留精确金额。
    _, actual, _, invalid = calculate_distribution(rows, profit, new_rate)
    if invalid or any(actual[row.id] != shares[row.id] for row in staff):
        for row in staff:
            row.allocation_amount = shares[row.id]
            row.allocation_rate = Decimal(0)
    return True
