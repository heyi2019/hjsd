"""订单事件表单及售出快照。"""
from collections.abc import Mapping
from datetime import date
from typing import Any

from sqlalchemy.orm import Session

from app.domain.enums import EventType, OrderType
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.shared.form_field_rules import validate_form_extra
from app.shared.option_snapshots import option_label_maps, update_option_label_snapshot

from ..shared.delivery_fields import DELIVERY_FIELDS


def _build_event_form_context(
    *, order_id: int, event_type: str, operation_type: str | None,
    amount: Any, pool_id: int | None, operator_user_ids: list[int] | None,
    bound_phone: str | None, bound_phone_owner: str | None, note: str | None,
    occurred_on: date, offset_event_id: int | None, reason: str | None,
    form_extra: Mapping[str, Any] | None, form_extra_context: Mapping[str, Any] | None,
) -> dict[str, Any]:
    """构造事件表单字段校验所需的上下文。"""
    context: dict[str, Any] = {}
    if event_type == EventType.SELL.value:
        context.update({
            "amount": amount, "pool_id": pool_id, "operator_user_ids": operator_user_ids,
            "bound_phone": bound_phone, "bound_phone_owner": bound_phone_owner, "cashflow_note": note,
        })
    if event_type == EventType.CANCEL.value:
        context.update({
            "amount": amount, "cancel_amount": amount, "refund_amount": amount,
            "cancelled_on": occurred_on, "offset_event_id": offset_event_id,
            "pool_id": pool_id, "reason": reason, "operator_user_ids": operator_user_ids,
        })
    if event_type == EventType.OPERATE.value and operation_type == "CONSIGNMENT":
        context.update({
            "platform_ids": (form_extra or {}).get("consignment_platforms"),
            "operator_user_ids": operator_user_ids,
        })
    if event_type == EventType.OPERATE.value and operation_type == "UNLIST":
        extra = form_extra or {}
        platforms = extra.get("consignment_platforms")
        listing_event_id = extra.get("consignment_event_id")
        if isinstance(platforms, list) and len(platforms) == 1 and listing_event_id is not None:
            context["listing_id"] = f"{order_id}:{listing_event_id}:{platforms[0]}"
        context.update({"unlisted_at": extra.get("platform_unlisted_at"), "reason": reason,
                        "operator_user_ids": operator_user_ids})
    context.update(form_extra_context or {})
    return context


def _build_event_form_extra(
    session: Session,
    order: Order,
    *,
    event_type: str,
    sale_mode: str | None,
    operation_type: str | None,
    rebate_type: str | None,
    bound_phone: str | None,
    bound_phone_owner: str | None,
    form_extra: Mapping[str, Any] | None,
    form_extra_scope: str | None,
    form_extra_context: Mapping[str, Any] | None,
    actor: str,
) -> dict[str, Any]:
    """规范化绑定手机、校验扩展字段，并在 SELL 时写入账号/订单快照。

    对 order / account 的写入通过 ORM 引用保留，副作用与判定口径与原内联版本一致。
    """
    normalized_bound_phone = bound_phone.strip() if isinstance(bound_phone, str) and bound_phone.strip() else None
    normalized_bound_phone_owner = bound_phone_owner.strip() if isinstance(bound_phone_owner, str) and bound_phone_owner.strip() else None
    sale_scope = {
        OrderType.HS.value: "SALEREC", OrderType.TH.value: "SALETH", OrderType.DG.value: "SALEDG",
    }.get(order.order_type)
    scope = sale_scope if event_type == EventType.SELL.value and sale_scope else form_extra_scope
    event_form_extra = (
        validate_form_extra(
            session, order_type_code=scope, values=form_extra,
            context={**(form_extra_context or {}),
                     **({"payment_method": sale_mode} if event_type == EventType.SELL.value else {})},
        )
        if scope else dict(form_extra or {})
    )
    if event_type == EventType.SELL.value and sale_mode is not None:
        event_form_extra["sale_mode"] = sale_mode
    if operation_type is not None:
        event_form_extra["operation_type"] = operation_type
    if rebate_type is not None:
        event_form_extra["rebate_type"] = rebate_type
    if event_type == EventType.SELL.value:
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
    if event_type == EventType.SELL.value and (normalized_bound_phone is not None or normalized_bound_phone_owner is not None):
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
    platforms = event_form_extra.get("consignment_platforms")
    if event_type == EventType.OPERATE.value and isinstance(platforms, list) and platforms:
        labels = option_label_maps(session, {"INTERMEDIARY_PLATFORM"})
        snapshots = {value: labels[("INTERMEDIARY_PLATFORM", value)] for value in platforms
                     if isinstance(value, str) and ("INTERMEDIARY_PLATFORM", value) in labels}
        if snapshots:
            event_form_extra["consignment_platform_labels"] = snapshots
    return event_form_extra
