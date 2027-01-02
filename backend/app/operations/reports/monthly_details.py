"""月度损益查账：独立收支按发生日、订单收支按利润核算日归期。"""
from sqlalchemy import select

from app.domain.trade_models.order import Order
from app.finance.cashflow.reads.studio_reporting import studio_operating_details
from .._shared import _validate_date_range, cashflow_totals_by_order, period_order_query
from .payroll_costs import personnel_costs


def monthly_details(session, metric, from_date, to_date, user):
    _validate_date_range(from_date, to_date)
    income_detail = metric in ("recognized_income", "studio_other_income")
    rows = studio_operating_details(session, occurred_from=from_date, occurred_to=to_date, user=user,
                                    direction="IN" if income_detail else "OUT")
    if metric not in ("recognized_income", "recognized_expense"):
        return rows
    orders = {r.id: r for r in session.execute(period_order_query(
        session, select(Order.id, Order.order_no), from_date=from_date, to_date=to_date, user=user,
    ))}
    flows = cashflow_totals_by_order(session, order_ids=orders)
    amounts = {oid: income if income_detail else expense for oid, (income, expense, _) in flows.items()}
    if not income_detail:
        for oid, amount in personnel_costs(session, {oid: row.sale_date for oid, row in orders.items()}, flows).items():
            if amount:
                order = orders[oid]
                rows.append(dict(id=oid, number=order.order_no, day=order.sale_date, source="人员分润", amount=amount))
    for oid, amount in amounts.items():
        if amount:
            order = orders[oid]
            rows.append(dict(id=oid, number=order.order_no, day=order.sale_date, source="订单收入" if income_detail else "订单支出", amount=amount))
    return sorted(rows, key=lambda row: (row["day"], row["number"]), reverse=True)
