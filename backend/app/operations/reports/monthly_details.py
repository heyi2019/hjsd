"""月度损益查账：独立收支按发生日、订单收支按利润核算日归期。"""
from sqlalchemy import select

from app.domain.enums import Direction
from app.domain.trade_models.order import Order
from app.finance.cashflow.reads.studio_reporting import studio_operating_details
from app.shared.scope import visible_pool_ids
from .._shared import ZERO, _validate_date_range, cashflow_totals_by_order, period_order_query
from .period_adjustments import period_adjustments


def monthly_details(session, metric, from_date, to_date, user):
    _validate_date_range(from_date, to_date)
    if metric not in ("recognized_income", "recognized_expense"):
        return studio_operating_details(session, occurred_from=from_date, occurred_to=to_date, user=user,
                                        direction="IN" if metric == "studio_other_income" else "OUT")
    orders = {r.id: r for r in session.execute(period_order_query(
        session, select(Order.id, Order.order_no), from_date=from_date, to_date=to_date, user=user,
    ))}
    income_detail = metric == "recognized_income"
    amounts = {oid: income if income_detail else expense for oid, (income, expense, _) in cashflow_totals_by_order(session, order_ids=orders).items()}
    rows = []
    for oid, day, _, fid, number, pool_id, pool_name, amount, entry_source, category in period_adjustments(
        session, order_ids=orders, from_date=from_date, to_date=to_date, pool_ids=visible_pool_ids(user),
        include_independent=True, detail_direction=Direction.IN if income_detail else Direction.OUT,
    ):
        if oid is not None:
            amounts[oid] = amounts.get(oid, ZERO) - amount
        else:
            source = "已发放工资" if not income_detail and entry_source == "PAYROLL" and category == "工资" else category
            rows.append(dict(id=fid, number=number, pool_id=pool_id, pool_name=pool_name, source=source,
                             day=day, amount=amount))
    for oid, amount in amounts.items():
        if amount:
            order = orders[oid]
            rows.append(dict(id=oid, number=order.order_no, day=order.sale_date, source="订单收入" if income_detail else "订单支出", amount=amount))
    return sorted(rows, key=lambda row: (row["day"], row["number"]), reverse=True)
