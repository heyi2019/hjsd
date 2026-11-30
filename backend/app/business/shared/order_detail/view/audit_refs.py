"""订单详情关联审计记录的实体范围。"""
from collections.abc import Iterable

from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order


def order_detail_audit_refs(
    order: Order, account: Account, event_ids: Iterable[int], flow_nos: Iterable[str],
) -> set[tuple[str, str]]:
    refs = {
        ("account", str(account.id)), ("account", account.stock_no),
        ("order", order.order_no), ("inventory_order_edit", str(order.id)),
        ("inventory_order_edit", order.order_no),
    }
    refs.update(("inventory_event_edit", str(event_id)) for event_id in event_ids)
    refs.update(("inventory_cashflow_edit", flow_no) for flow_no in flow_nos)
    return refs
