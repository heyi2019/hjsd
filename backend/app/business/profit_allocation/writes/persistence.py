"""整单替换分润配置，按写入顺序留存人员和公司的审计快照。"""
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.shared.operator_display import employee_names_by_id

from ..rules.allocation_audit import allocation_snapshot, record_allocation_change
from ..terms import MatchedRule, company_rate_for_order
from ..listing import collect_allocations


def replace_allocations(
    session: Session, order: Order, rows: list[OrderProfitAllocation], *, actor: str,
    profit: Decimal, company_rate: Decimal | None, rule: MatchedRule | None, new_sale: bool = False,
) -> list[dict[str, Any]]:
    """调用方完成业务校验和余数分配后，在同一事务中写入配置及审计。"""
    previous = session.scalars(select(OrderProfitAllocation).where(
        OrderProfitAllocation.order_id == order.id).order_by(OrderProfitAllocation.id)).all()

    # 按保存顺序逐行比较，末位人员承接尾差。再售首次确认即使人员与比例未变也须留痕。
    def fields(row: OrderProfitAllocation):
        return row.user_id, row.role, row.allocation_type, row.allocation_rate, row.allocation_amount

    if not new_sale and len(previous) == len(rows) and all(fields(a) == fields(b) for a, b in zip(previous, rows)):
        return collect_allocations(session, order)
    names = employee_names_by_id(session, {r.user_id for r in [*previous, *rows] if r.user_id is not None})
    old_rate = company_rate_for_order(profit, rule=rule, allocations=previous)
    before = allocation_snapshot(previous, profit, old_rate, rule, names)
    for old in previous:
        session.delete(old)
    session.flush()
    session.add_all(rows)
    session.flush()
    after = allocation_snapshot(rows, profit, company_rate, rule, names)
    record_allocation_change(session, order.order_no, actor, before, after)
    return collect_allocations(session, order)
