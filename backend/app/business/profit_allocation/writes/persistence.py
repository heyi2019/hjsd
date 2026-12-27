"""整单替换分润配置，按写入顺序留存人员和公司的审计快照。"""
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import AuditAction
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit

from ..listing import collect_allocations


def replace_allocations(
    session: Session, order: Order, rows: list[OrderProfitAllocation], *, actor: str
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
    record_audit(
        session,
        action=AuditAction.PROFIT_ALLOCATION_SET,
        entity_type="order",
        entity_id=order.order_no,
        actor=actor,
        after={
            "allocations": [
                {
                    "user_id": row["user_id"],
                    "role": row["role"],
                    "allocation_type": row["allocation_type"],
                    "rate": row["allocation_rate"],
                    "amount": row["allocation_amount"],
                }
                for row in saved
            ]
        },
    )
    return saved
