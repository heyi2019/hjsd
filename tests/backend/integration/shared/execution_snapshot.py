"""构造订单详情编辑测试使用的事件原值快照。"""
from app.business.shared.order_detail.view.events import _event_occurrence
from app.domain.trade_models.order import OrderEvent


def event_original(session, event_id, *fields):
    event = session.get(OrderEvent, event_id)
    assert event is not None
    occurred_at, extra = _event_occurrence(event)
    values = {
        "note": event.note,
        "occurred_at": occurred_at.isoformat(),
        "operator_user_ids": event.operator_user_ids or [],
        "form_extra": extra,
    }
    return {field: values[field] for field in fields}
