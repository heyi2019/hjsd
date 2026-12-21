"""STATE-01 订单 / 账号 / 分期状态机非法流转契约测试（阶段5 高风险）。

状态流转只能通过领域动作，状态机是权限与业务闭环的底座。
这里把合法流转与非法流转（一律 ORDER_STATUS_CONFLICT）钉死，
防止后续改动误开非法状态跳变。纯函数、无 DB、无 HTTP。
"""
from __future__ import annotations

import pytest

from app.core.errors import Validation
from app.core.state_machine import (
    ACCOUNT_TRANSITIONS,
    INSTALLMENT_TRANSITIONS,
    ORDER_TRANSITIONS,
    transition,
)




def test_illegal_transitions_report_status_conflict():
    """订单、账号及分期的非法状态迁移返回冲突码。"""
    for transitions, entity, state, action in (
        (ORDER_TRANSITIONS, "订单", "ACTIVE", "BUY"),
        (ORDER_TRANSITIONS, "订单", "COMPLETED", "PAYMENT"),
        (ORDER_TRANSITIONS, "订单", "CANCELLED", "COMPLETE"),
        (ORDER_TRANSITIONS, "订单", "NONEXISTENT", "COMPLETE"),
        (ACCOUNT_TRANSITIONS, "账号", "VOID", "SELL"),
        (INSTALLMENT_TRANSITIONS, "分期", "SETTLED", "PAYMENT"),
    ):
        with pytest.raises(Validation) as exc:
            transition(transitions, state, action, entity=entity)
        assert exc.value.code == "ORDER_STATUS_CONFLICT", (entity, state, action)
    for state, action, expected in (
        ("ACTIVE", "COMPLETE", "COMPLETED"),
        ("ACTIVE", "INSTALLMENT", "INSTALLMENT"),
        ("ACTIVE", "CANCEL", "CANCELLED"),
        ("COMPLETED", "BUY", "ACTIVE"),
        ("COMPLETED", "CANCEL", "CANCELLED"),
        ("INSTALLMENT", "COMPLETE", "COMPLETED"),
    ):
        assert transition(ORDER_TRANSITIONS, state, action, entity="订单") == expected, (state, action)
