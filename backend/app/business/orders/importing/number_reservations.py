"""历史导入时锁定并推进订单和库存编号序列。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.enums import SequenceKey
from app.domain.foundation import DocumentSequence
from app.settings.field_definitions.order_types import get_order_type_by_code


def reserve_order_numbers(session: Session, numbers: list[str]) -> None:
    """按类型稳定顺序锁序列；显式导入号码不让后续普通建单再次发出。"""
    grouped: dict[str, list[int]] = {}
    for number in numbers:
        grouped.setdefault(number[:2], []).append(int(number[2:]))
    for code in sorted(grouped):
        definition = get_order_type_by_code(session, code)
        if definition is None:
            raise Validation("业务类型不存在", details={"order_type": code})
        sequence = session.scalar(select(DocumentSequence).where(
            DocumentSequence.sequence_key == definition.sequence_key
        ).with_for_update().execution_options(populate_existing=True))
        if sequence is None or sequence.prefix != code:
            raise Validation("订单编号序列配置无效", details={"order_type": code})
        sequence.current_value = max(sequence.current_value, max(grouped[code]))
    session.flush()


def reserve_stock_numbers(session: Session, numbers: list[str]) -> None:
    """锁住库存序列并前移至显式导入号码之后，空号码由原编号器分配。"""
    sequence = session.scalar(select(DocumentSequence).where(
        DocumentSequence.sequence_key == SequenceKey.STOCK_NO.value,
    ).with_for_update().execution_options(populate_existing=True))
    if sequence is None or sequence.prefix != "KU_" or sequence.padding != 5:
        raise Validation("库存编号序列配置无效")
    if numbers:
        sequence.current_value = max(sequence.current_value, *(int(number[3:]) for number in numbers))
    session.flush()


