"""按月对照工作室资本收支及已核算经营利润。"""
from app.domain.enums import Direction
from app.finance.cashflow.reads.studio_reporting import studio_capital_by_date
from .._shared import ZERO, _month_key, _sum_report_field
from .monthly_pnl import monthly_pnl_report


def investment_report(session, *, from_date, to_date, user):
    pnl = monthly_pnl_report(session, from_date=from_date, to_date=to_date, user=user)
    fields = ("investment", "operating_profit", "withdrawal")
    months = {}

    def row(month):
        return months.setdefault(month, {"month": month, **dict.fromkeys(fields, ZERO)})

    for item in pnl["items"]:
        row(item["month"])["operating_profit"] = item["operating_profit"]
    for occurred_on, direction, amount in studio_capital_by_date(
        session, occurred_from=from_date, occurred_to=to_date, user=user,
    ):
        field = "investment" if direction == Direction.IN.value else "withdrawal"
        row(_month_key(occurred_on))[field] += amount
    items = [months[key] for key in sorted(months)]
    total = {key: _sum_report_field(items, key) for key in fields}
    return {"items": items, "total": {**total, "net_profit": pnl["total"]["net_profit"]}}
