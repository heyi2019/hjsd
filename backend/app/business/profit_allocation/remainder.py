"""按订单售出日期启用分润余量归属规则。"""
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from app.core.errors import Validation
from app.core.money import to_money

def uses_remainder_rule(rule: Any | None) -> bool:
    return rule is not None and rule.rule_type in {"profit_allocation_rule_01", "profit_allocation_rule_02"}


def complete_allocations(
    items: list[dict[str, Any]], *, profit: Decimal, company_rate: Decimal, typed: bool
) -> list[dict[str, Any]]:
    """保留公司比例，把未分配份额加到最后一位已选人员。"""
    rows = [dict(item) for item in items]
    companies = [row for row in rows if (str(row.get("allocation_type") or "").upper() == "COMPANY" if typed else row.get("user_id") is None)]
    if len(companies) > 1:
        raise Validation("公司归属只能有一行")
    if companies:
        company = companies[0]
    else:
        company = {"allocation_type": "COMPANY" if typed else None, "user_id": None, "role": "OWNER"}
        rows.append(company)
    staff_rows = [row for row in rows if row is not company and row.get("user_id") is not None]
    other_rows = [row for row in rows if row is not company]
    for row in other_rows:
        rate = to_money(row.get("allocation_rate") or 0)
        amount = to_money(row.get("allocation_amount") or 0)
        if rate and amount:
            raise Validation("同一分润行不能同时填比例和金额")
        if not row.get("user_id") and (rate or amount):
            raise Validation("有分润份额的动作必须选择人员")
    has_amount = any(to_money(row.get("allocation_amount") or 0) != 0 for row in other_rows)
    if typed and has_amount and any(to_money(row.get("allocation_rate") or 0) != 0 for row in other_rows):
        raise Validation("同一单的四项要么都按比例、要么都按金额，不能混填")
    personnel_rate = Decimal("100.00") - company_rate
    if not staff_rows and personnel_rate:
        raise Validation("请至少选择一位分润人员")

    if has_amount:
        if profit == 0:
            raise Validation("该单利润为 0，请按比例分润")
        personnel_amount = (profit * personnel_rate / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        company_amount = profit - personnel_amount
        amounts = []
        for row in staff_rows:
            amount = to_money(row.get("allocation_amount") or 0)
            rate = to_money(row.get("allocation_rate") or 0)
            amount = amount or (profit * rate / Decimal("100")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
            if (profit > 0 and amount < 0) or (profit < 0 and amount > 0):
                raise Validation("每笔分润金额方向必须与订单利润一致")
            amounts.append(amount)
        total = sum(amounts, Decimal("0"))
        if abs(total) > abs(personnel_amount):
            raise Validation("人员分润不能超过扣除公司比例后的可分配利润")
        if staff_rows:
            amounts[-1] += personnel_amount - total
        for row, amount in zip(staff_rows, amounts):
            row.update(allocation_rate=Decimal("0"), allocation_amount=amount)
        company.update(allocation_rate=Decimal("0"), allocation_amount=company_amount)
    else:
        total = sum((to_money(row.get("allocation_rate") or 0) for row in staff_rows), Decimal("0"))
        if total > personnel_rate:
            raise Validation("人员分润比例不能超过扣除公司比例后的可分配比例")
        if staff_rows:
            last = staff_rows[-1]
            last["allocation_rate"] = to_money(last.get("allocation_rate") or 0) + personnel_rate - total
        company.update(allocation_rate=company_rate, allocation_amount=Decimal("0"))
    return rows
