"""利润提取的账户余额与工作室累计利润校验。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.trade_models.order import Order
from app.finance.cashflow.reads.studio_reporting import studio_totals_by_date, withdrawal_totals
from app.finance.overview.balances import withdrawal_balance
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.team_scope import current_team


def _operating_profit(session: Session, today: date, exclude_flow_id: int | None) -> Decimal:
    # 与经营损益使用同一核算日、订单收支和工资归期。工作室范围由会话隔离，
    # 不按经办人的账户或订单可见范围缩减，也不把其他账户的提取漏掉。
    ids = session.scalars(select(Order.id).where(recognized_profit_date_expression() <= today))
    profits = order_cashflow_profit_by_order(session, order_ids=ids)
    studio = studio_totals_by_date(session, occurred_to=today, exclude_flow_id=exclude_flow_id)
    return sum(profits.values(), Decimal(0)) + sum((income - expense for income, expense in studio.values()), Decimal(0))


def validate_withdrawal(
    session: Session, *, pool_id: int, amount: Decimal, exclude_flow_id: int | None = None,
) -> None:
    """已锁定目标账户。不同账户也必须串行复核同一工作室的剩余额度，直到事务结束。"""
    session.execute(select(func.pg_advisory_xact_lock(1212831576, current_team(session) or 0)))
    session.flush()
    today = date.today()
    withdrawn, reserved = withdrawal_totals(session, pool_id, today=today, exclude_flow_id=exclude_flow_id)
    available = withdrawal_balance(session, pool_id, exclude_flow_id=exclude_flow_id) - reserved
    if amount > available:
        raise Validation("提取金额超过所选账户可用余额", details={"field": "amount"})
    if amount > _operating_profit(session, today, exclude_flow_id) - withdrawn:
        raise Validation("提取金额超过累计未提取利润", details={"field": "amount"})
