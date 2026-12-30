"""利润提取的账户余额与工作室累计利润查询。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, PermissionDenied
from app.core.security import CurrentUser, PERM_STUDIO_UPDATE
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.finance.attributes import STUDIO_EXPENSE_ATTRIBUTE
from app.finance.cashflow.cashflow_schemas import WithdrawalLimitsOut
from app.finance.shared.cashflow_filters import reversal_exists
from app.domain.trade_models.order import Order
from app.finance.cashflow.reads.studio_reporting import studio_totals_by_date, withdrawal_totals
from app.finance.overview.balances import withdrawal_balance
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression


def _operating_profit(session: Session, today: date, exclude_flow_id: int | None) -> Decimal:
    # 与经营损益使用同一核算日、订单收支和工资归期。工作室范围由会话隔离，
    # 不按经办人的账户或订单可见范围缩减，也不把其他账户的提取漏掉。
    ids = session.scalars(select(Order.id).where(recognized_profit_date_expression() <= today))
    profits = order_cashflow_profit_by_order(session, order_ids=ids)
    studio = studio_totals_by_date(session, occurred_to=today, exclude_flow_id=exclude_flow_id)
    return sum(profits.values(), Decimal(0)) + sum((income - expense for income, expense in studio.values()), Decimal(0))


def withdrawal_limits(session: Session, *, pool_id: int, exclude_flow_id: int | None = None) -> WithdrawalLimitsOut:
    today = date.today()
    withdrawn, reserved = withdrawal_totals(session, pool_id, today=today, exclude_flow_id=exclude_flow_id)
    available = withdrawal_balance(session, pool_id, exclude_flow_id=exclude_flow_id) - reserved
    remaining = _operating_profit(session, today, exclude_flow_id) - withdrawn
    return WithdrawalLimitsOut(available=available, unwithdrawn_profit=remaining,
                               max_amount=max(Decimal("0.00"), min(available, remaining)))


def preview_withdrawal(session: Session, user: CurrentUser, pool_id: int, cashflow_id: int | None) -> WithdrawalLimitsOut:
    if not user.can_see_pool(pool_id) or not session.scalar(
        select(Pool.id).where(Pool.id == pool_id, Pool.status == "ACTIVE")
    ):
        raise NotFound("资金账户不存在或已停用")
    if cashflow_id is not None:
        if not user.has(PERM_STUDIO_UPDATE):
            raise PermissionDenied("无权编辑利润提取")
        original_pool = session.scalar(select(Cashflow.pool_id).where(
            Cashflow.id == cashflow_id, Cashflow.deleted_at.is_(None), ~reversal_exists(),
            Cashflow.source_type == "MANUAL", Cashflow.entry_source.is_distinct_from("PAYROLL"),
            Cashflow.ledger_type == "STUDIO", Cashflow.order_id.is_(None),
            Cashflow.direction == "OUT", Cashflow.category == "利润提取",
            Cashflow.accounting_attribute == STUDIO_EXPENSE_ATTRIBUTE,
        ))
        if original_pool is None or not user.can_see_pool(original_pool):
            raise NotFound("利润提取流水不存在")
    return withdrawal_limits(session, pool_id=pool_id, exclude_flow_id=cashflow_id)
