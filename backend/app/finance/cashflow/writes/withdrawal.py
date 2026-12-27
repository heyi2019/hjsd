"""利润提取的账户余额与工作室累计利润校验。"""
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.finance.cashflow.reads.withdrawal import withdrawal_limits
from app.shared.team_scope import current_team


def validate_withdrawal(
    session: Session, *, pool_id: int, amount: Decimal, exclude_flow_id: int | None = None,
) -> None:
    """已锁定目标账户。不同账户也必须串行复核同一工作室的剩余额度，直到事务结束。"""
    session.execute(select(func.pg_advisory_xact_lock(1212831576, current_team(session) or 0)))
    session.flush()
    limits = withdrawal_limits(session, pool_id=pool_id, exclude_flow_id=exclude_flow_id)
    if amount > limits.available:
        raise Validation("提取金额超过所选账户可用余额", details={"field": "amount"})
    if amount > limits.unwithdrawn_profit:
        raise Validation("提取金额超过累计未提取利润", details={"field": "amount"})
