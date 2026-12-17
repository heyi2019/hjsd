"""分期与订单入口共用的收退款确认快照。"""
from collections.abc import Iterable
from typing import Any

from app.core.write_revision import write_revision
from app.shared.orders.installment_amounts import remaining_receivable


def installment_revision(item: Any, schedules: Iterable[Any] = ()) -> str:
    periods = sorted((row.period_no, row.due_on, row.due_amount, row.received_amount, row.waived_amount)
                     for row in schedules)
    return write_revision(item.id, item.status, item.paid_amount, item.waived_amount,
                          remaining_receivable(item), periods)
