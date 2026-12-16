"""售出时更新订单与账号的交付资料快照。"""
from collections.abc import Mapping
from typing import Any

from sqlalchemy.orm import Session

from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.shared.options.option_snapshots import update_option_label_snapshot
from app.business.shared.delivery_fields import DELIVERY_FIELDS


def apply_sale_snapshot(
    session: Session, order: Order, *, form_extra_context: Mapping[str, Any] | None,
    normalized_bound_phone: str | None, normalized_bound_phone_owner: str | None,
    event_form_extra: dict[str, Any], actor: str,
) -> None:
    account = session.get(Account, order.account_id) if order.account_id is not None else None
    snapshot = dict(order.account_snapshot or {})
    order_extra = dict(order.form_extra or {})
    if "bound_phone" not in order_extra:
        order_extra["bound_phone"] = snapshot.get("bound_phone", account.bound_phone if account else None)
    sale_delivery = {f"sell_{key}": (form_extra_context or {}).get(key) for key in DELIVERY_FIELDS}
    sale_delivery["sell_bound_phone"] = normalized_bound_phone
    sale_delivery["sell_bound_phone_owner"] = normalized_bound_phone_owner
    previous_extra = dict(order_extra)
    order_extra.update(sale_delivery)
    order.option_label_snapshot = update_option_label_snapshot(session, order.option_label_snapshot, previous_extra, order_extra) or None
    order.form_extra = order_extra
    if normalized_bound_phone is not None or normalized_bound_phone_owner is not None:
        if normalized_bound_phone is not None:
            snapshot["bound_phone"] = normalized_bound_phone
        if normalized_bound_phone_owner is not None:
            snapshot["bound_phone_owner"] = normalized_bound_phone_owner
        order.account_snapshot = snapshot or None
        if account is not None and normalized_bound_phone is not None:
            account.bound_phone = normalized_bound_phone
            account.updated_by = actor
        event_form_extra.update(
            {"bound_phone": normalized_bound_phone} if normalized_bound_phone is not None else {}
        )
        event_form_extra.update(
            {"bound_phone_owner": normalized_bound_phone_owner} if normalized_bound_phone_owner is not None else {}
        )
