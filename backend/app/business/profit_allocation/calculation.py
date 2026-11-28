"""分润明细金额与尾差的共享计算。"""
from __future__ import annotations

from decimal import Decimal, ROUND_DOWN

from app.core.money import to_money_or_zero
from app.domain.trade import OrderProfitAllocation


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
    cents = int((target - sum(rounded.values(), Decimal("0"))) * 100)
    if cents:
        direction = Decimal("0.01") if cents > 0 else Decimal("-0.01")
        candidates = sorted(
            (key for key, value in raw_rates.items() if value * direction > 0),
            key=lambda key: (-(abs(raw_rates[key]) - abs(rounded[key])), key),
        )
        for key in candidates[:abs(cents)]:
            rounded[key] += direction
    return {**fixed, **rounded}


def _proportional(total: Decimal, weights: dict[int, Decimal]) -> dict[int, Decimal]:
    """按权重分配到分，尾差按余数和行 ID 确定。"""
    weight_sum = sum(weights.values(), Decimal(0))
    if not weight_sum:
        return {key: Decimal('0.00') for key in weights}
    raw = {key: total * weight / weight_sum for key, weight in weights.items()}
    result = {key: value.quantize(Decimal('0.01'), rounding=ROUND_DOWN) for key, value in raw.items()}
    cents = int((total - sum(result.values(), Decimal(0))) * 100)
    direction = Decimal('0.01') if cents > 0 else Decimal('-0.01')
    for key in sorted(raw, key=lambda key: (-(abs(raw[key]) - abs(result[key])), key))[:abs(cents)]:
        result[key] += direction
    return result


def _preserved_remainder(
    rows: list[OrderProfitAllocation], staff: list[OrderProfitAllocation], company: OrderProfitAllocation,
    profit: Decimal, company_rate: Decimal,
) -> tuple[dict[int, Decimal], dict[int, Decimal]] | None:
    """优先保留前面人员的配置，最后配置人员获得剩余；无法容纳时交原校验口径处理。"""
    from decimal import ROUND_HALF_UP

    selected = [row for row in staff if row.user_id is not None]
    if not selected or any(row.user_id is None and (to_money_or_zero(row.allocation_rate) or to_money_or_zero(row.allocation_amount)) for row in staff):
        return None
    last = max(selected, key=lambda row: row.id)
    earlier = [row for row in selected if row is not last]
    personnel_rate = Decimal("100") - company_rate
    personnel_amount = (profit * personnel_rate / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    amount_mode = any(to_money_or_zero(row.allocation_amount) != 0 for row in selected)
    amounts = {row.id: Decimal("0.00") for row in rows}
    rates = {row.id: Decimal("0.00") for row in rows}
    amounts[company.id] = profit - personnel_amount
    rates[company.id] = company_rate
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


def distribution_needs_adjustment(rows: list[OrderProfitAllocation], profit: Decimal,
                                  company_rate: Decimal | None, *, complete_remainder: bool = False) -> bool:
    if not complete_remainder or company_rate is None or not rows:
        return False
    companies = [row for row in rows if row.allocation_type == 'COMPANY' or (row.allocation_type is None and row.user_id is None)]
    staff = [row for row in rows if row not in companies]
    if not any(row.user_id is not None for row in staff):
        return False
    if not companies:
        companies = [OrderProfitAllocation(id=-rows[0].order_id, order_id=rows[0].order_id, user_id=None,
                                           role='OWNER', allocation_type='COMPANY', allocation_rate=0, allocation_amount=0)]
    return len(companies) != 1 or _preserved_remainder(rows, staff, companies[0], profit, company_rate) is None


def effective_distribution(
    rows: list[OrderProfitAllocation], profit: Decimal, company_rate: Decimal | None, *, complete_remainder: bool = False
) -> tuple[list[OrderProfitAllocation], dict[int, Decimal], dict[int, Decimal]]:
    """以历史人员配置为权重应用当前公司比例，不改写原始分润记录。"""
    from decimal import ROUND_HALF_UP

    if not rows:
        return [], {}, {}
    if company_rate is None:
        # 历史订单未配置公司比例时，只展示实际保存的人员份额，不推定公司份额。
        amounts = allocation_bases(rows, profit)
        rates = {
            row.id: ((amounts[row.id] * Decimal("100") / profit).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
                     if to_money_or_zero(row.allocation_amount) and profit else to_money_or_zero(row.allocation_rate))
            for row in rows
        }
        return rows, amounts, rates
    companies = [row for row in rows if row.allocation_type == 'COMPANY' or (row.allocation_type is None and row.user_id is None)]
    staff = [row for row in rows if row not in companies]
    if not companies:
        company = OrderProfitAllocation(id=-rows[0].order_id, order_id=rows[0].order_id, user_id=None, role='OWNER', allocation_type='COMPANY', allocation_rate=0, allocation_amount=0)
        companies = [company]
        rows = [*rows, company]
    if distribution_needs_adjustment(rows, profit, company_rate, complete_remainder=complete_remainder):
        return rows, allocation_bases(rows, profit), {row.id: to_money_or_zero(row.allocation_rate) for row in rows}
    if complete_remainder and len(companies) == 1:
        preserved = _preserved_remainder(rows, staff, companies[0], profit, company_rate)
        if preserved is not None:
            return rows, *preserved
    original = allocation_bases(rows, profit)
    def weights(group: list[OrderProfitAllocation]) -> dict[int, Decimal]:
        if complete_remainder and all(to_money_or_zero(row.allocation_amount) == 0 for row in group):
            configured_rates = {row.id: to_money_or_zero(row.allocation_rate) for row in group}
            if sum(configured_rates.values(), Decimal(0)):
                return configured_rates
        values = {row.id: abs(original[row.id]) for row in group}
        if not sum(values.values(), Decimal(0)):
            values = {row.id: abs(to_money_or_zero(row.allocation_amount)) or abs(to_money_or_zero(row.allocation_rate)) for row in group}
        return values
    company_weights = weights(companies)
    if not sum(company_weights.values(), Decimal(0)):
        company_weights[companies[0].id] = Decimal(1)
    personnel_pool = (profit * (Decimal(100) - company_rate) / Decimal(100)).quantize(Decimal('.01'), rounding=ROUND_HALF_UP)
    staff_weights = weights(staff)
    selected_staff = [row for row in staff if row.user_id is not None]
    if complete_remainder and selected_staff:
        staff_weights = {row.id: staff_weights[row.id] if row.user_id is not None else Decimal(0) for row in staff}
    # 旧配置允许只分配一部分；保留未分配的份额，不能擅自分给现有人员。
    old_company = sum((abs(original[row.id]) for row in companies), Decimal(0))
    old_pool = max(abs(profit) - old_company, Decimal(0))
    assigned = sum(staff_weights.values(), Decimal(0))
    fraction = min(assigned / old_pool, Decimal(1)) if old_pool else (Decimal(1) if assigned else Decimal(0))
    rate_mode = all(to_money_or_zero(row.allocation_amount) == 0 for row in selected_staff)
    if complete_remainder and selected_staff and rate_mode:
        original_rates = sum((to_money_or_zero(row.allocation_rate) for row in selected_staff), Decimal(0))
        company_rates = sum((to_money_or_zero(row.allocation_rate) for row in companies), Decimal(0))
        if not company_rates and old_company and profit:
            company_rates = old_company * Decimal(100) / abs(profit)
        original_pool = max(Decimal(100) - company_rates, Decimal(0))
        if original_rates:
            fraction = min(original_rates / original_pool, Decimal(1)) if original_pool else Decimal(1)
        elif not assigned:
            fraction = Decimal(0)
    allocated_pool = (personnel_pool * fraction).quantize(Decimal('.01'), rounding=ROUND_HALF_UP)
    allocated_rate = ((Decimal(100) - company_rate) * fraction).quantize(Decimal('.01'), rounding=ROUND_HALF_UP)
    amounts = {**_proportional(profit - personnel_pool, company_weights), **_proportional(allocated_pool, staff_weights)}
    rates = {**_proportional(company_rate, company_weights), **_proportional(allocated_rate, staff_weights)}
    if complete_remainder and selected_staff:
        last_id = max(selected_staff, key=lambda row: row.id).id
        amounts[last_id] += personnel_pool - sum((amounts[row.id] for row in staff), Decimal(0))
        rates[last_id] += Decimal(100) - company_rate - sum((rates[row.id] for row in staff), Decimal(0))
    return rows, amounts, rates
