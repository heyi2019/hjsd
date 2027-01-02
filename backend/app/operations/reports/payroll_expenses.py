"""人员薪资报表按工资归属日筛选，保留实际发放日和带符号的扣款。"""
from app.core.money import ZERO, to_money
from app.finance.cashflow.reads.studio_reporting import studio_payroll_payments

from .._shared import _sum_report_field, _validate_date_range


def payroll_expenses_report(session, *, from_date, to_date, user):
    _validate_date_range(from_date, to_date)
    items = studio_payroll_payments(session, occurred_from=from_date, occurred_to=to_date, user=user)
    items.sort(key=lambda row: (row["recognized_on"], row["paid_on"], row["id"]), reverse=True)
    fields = ("gross", "deduction", "net")
    people = {}
    for item in items:
        # 同名员工分开汇总，跨期改名沿用选区内最近一笔发放的姓名。
        employee_id = item["employee_id"]
        person = people.setdefault(employee_id, {
            "employee_id": employee_id, "employee_name": item["employee_name"], **dict.fromkeys(fields, ZERO),
        })
        for field in fields:
            person[field] += item[field]
    return {"items": items, "people": list(people.values()),
            "total": {field: to_money(_sum_report_field(items, field)) for field in fields}}
