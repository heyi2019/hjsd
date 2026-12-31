"""整单替换分润配置，按写入顺序留存人员和公司的审计快照。"""
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import AuditAction
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit

from ..calculation import calculate_distribution
from ..listing import collect_allocations


def replace_allocations(
    session: Session, order: Order, rows: list[OrderProfitAllocation], *, actor: str,
    profit: Decimal, company_rate: Decimal,
) -> list[dict[str, Any]]:
    """调用方完成业务校验和余数分配后，在同一事务中写入配置及审计。"""
    for old in session.scalars(
        select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order.id)
    ).all():
        session.delete(old)
    session.flush()

    # 末位人员按落库 ID 顺序确定，读取和审计共同使用这一次回读的最终配置。
    session.add_all(rows)
    session.flush()
    saved = collect_allocations(session, order)
    # 历史记录保存当时按整单分配尾差后的金额，原始比例、固定金额仍按配置留存。
    _, amounts, _, pending = calculate_distribution(rows, profit, company_rate)
    record_audit(
        session,
        action=AuditAction.PROFIT_ALLOCATION_SET,
        entity_type="order",
        entity_id=order.order_no,
        actor=actor,
        after={
            "profit": str(profit),
            "company_rate": str(company_rate),
            "allocations": [
                {
                    "user_id": row["user_id"],
                    "role": row["role"],
                    "allocation_type": row["allocation_type"],
                    "rate": row["allocation_rate"],
                    "amount": row["allocation_amount"],
                    "resolved_amount": None if pending else str(amounts[row["id"]]),
                }
                for row in saved
            ]
        },
    )
    return saved
