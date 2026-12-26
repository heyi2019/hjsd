"""分期与订单入口共用的收退款和交付确认快照。"""
from collections.abc import Iterable, Mapping
from typing import Any

from app.core.write_revision import write_revision
from app.shared.orders.installment_amounts import remaining_receivable


def installment_revision(item: Any, schedules: Iterable[Any] = (), *,
                         order_context: Mapping[str, object] | None = None) -> str:
    periods = sorted((row.period_no, row.due_on, row.due_amount, row.received_amount, row.waived_amount)
                     for row in schedules)
    # 分期页已结清合约的下一步是交付，版本必须覆盖弹窗带出的两项换绑资料。
    binding = ((order_context.get("bound_phone"), order_context.get("bound_phone_owner"))
               if item.status == "SETTLED" and order_context is not None else ())
    return write_revision(item.id, item.status, item.paid_amount, item.waived_amount,
                          remaining_receivable(item), periods, *binding)
