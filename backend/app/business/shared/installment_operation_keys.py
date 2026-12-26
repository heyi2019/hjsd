"""分期动作标识，兼容旧收款汇总与只读历史记录。"""
from typing import NamedTuple


def operation_action(key: str) -> str:
    return key.partition(":")[0]


class PaymentKey(NamedTuple):
    period_no: int | None = None
    flow_no: str | None = None
    schedule_id: int | None = None


def payment_key(key: str) -> PaymentKey:
    parts = key.split(":")
    if parts[0] == "PAY" and len(parts) in (2, 3) and parts[1].isdecimal():
        if len(parts) == 2:
            return PaymentKey(schedule_id=int(parts[1]))
        if parts[2]:
            return PaymentKey(period_no=int(parts[1]), flow_no=parts[2])
    return PaymentKey()


def is_history_key(key: str) -> bool:
    return ":history:" in key
