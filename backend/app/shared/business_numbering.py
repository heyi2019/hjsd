"""面向业务的从属编号生成器。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.foundation import AuditLog


def _lock_row(session: Session, model: type[Any], row_id: int) -> None:
    """锁住编号所属主记录，避免并发事务同时生成同一个从属编号。"""
    session.execute(
        select(model.id).where(model.id == row_id).with_for_update()
    ).first()


def _next_suffix(used: set[str], prefix: str) -> str:
    """根据调用方提供的已知编号取最大序号加一，跳过中间空位。"""
    max_seq = 0
    for number in used:
        if not number.startswith(prefix):
            continue
        suffix = number[len(prefix):]
        if suffix.isdigit():
            max_seq = max(max_seq, int(suffix))
    return f"{prefix}{max_seq + 1:02d}"


def event_no(session: Session, *, order_no: str, order_id: int, event_type: str) -> str:
    _lock_row(session, Order, order_id)
    used = set(session.scalars(
        select(OrderEvent.event_no).where(
            OrderEvent.order_id == order_id,
            OrderEvent.event_type == event_type,
        )
    ).all())
    prefix = f"{order_no}-EV-{event_type}-"
    # 导入撤回会删除事件，但审计保留原事件号；不能重新分配已使用的编号。
    used.update(session.scalars(
        select(AuditLog.entity_id).where(
            AuditLog.entity_type == "order_event",
            AuditLog.entity_id.startswith(prefix, autoescape=True),
        )
    ).all())
    return _next_suffix(used, prefix)


def installment_no(session: Session, *, order_no: str, order_id: int) -> str:
    """同一订单保留取消历史，后续合约使用递增编号（号段不回头、不复用）。"""
    _lock_row(session, Order, order_id)
    used = set(session.scalars(select(Installment.inst_no).where(Installment.order_id == order_id)).all())
    # 首号为 {order_no}-FQ（无后缀），其后为 -FQ-02、-FQ-03……
    # 旧实现「找空位」会在历史合约被清理时复用旧号，改为取最大序号 +1。
    if f"{order_no}-FQ" not in used and not any(
        n.startswith(f"{order_no}-FQ-") for n in used
    ):
        return f"{order_no}-FQ"
    max_seq = 1
    for number in used:
        suffix = number[len(f"{order_no}-FQ-"):] if number.startswith(f"{order_no}-FQ-") else ""
        if suffix.isdigit():
            max_seq = max(max_seq, int(suffix))
    return f"{order_no}-FQ-{max_seq + 1:02d}"


def rebate_no(session: Session, *, order_no: str, order_id: int) -> str:
    _lock_row(session, Order, order_id)
    used = set(session.scalars(
        select(RebateRecord.rebate_no).where(RebateRecord.source_order_id == order_id)
    ).all())
    prefix = f"{order_no}-RB"
    return _next_suffix(used, prefix)


__all__ = [
    "event_no",
    "installment_no",
    "rebate_no",
]
