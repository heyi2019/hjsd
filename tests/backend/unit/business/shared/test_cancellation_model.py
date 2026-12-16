"""STATE-01 取消模型的独立规则测试。"""
from types import SimpleNamespace

import pytest

from app.domain.enums import Direction
from app.business.shared.cancellation.cancellation_model import _can_cancel_after_consignment, cancellation_direction_for_offset_type


def test_cancel_direction_follows_the_original_cashflow_direction():
    """买入的取消收回资金，售出的取消向买家退款。"""
    assert cancellation_direction_for_offset_type("BUY") == Direction.IN.value
    assert cancellation_direction_for_offset_type("SELL") == Direction.OUT.value


@pytest.mark.parametrize(
    ("order_type", "event_type", "source_type", "allow_rebate", "expected"),
    [
        ("DG", "REBATE", "REBATE", True, True),
        ("DG", "REBATE", "REBATE", False, False),
        ("DG", "REBATE", "OTHER", True, False),
        ("DG", "SELL", "REBATE", True, False),
        ("HS", "REBATE", "REBATE", True, False),
    ],
)
def test_only_system_offsale_can_preserve_a_recorded_consignment_rebate(
    order_type, event_type, source_type, allow_rebate, expected,
):
    order = SimpleNamespace(order_type=order_type)
    event = SimpleNamespace(event_type=event_type, source_type=source_type, form_extra={})
    assert _can_cancel_after_consignment(order, [event], allow_recorded_rebate=allow_rebate) is expected
