"""订单事件表单及售出快照。"""
from collections.abc import Mapping
from datetime import date, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.trade_models.form_config import OrderFormField
from app.domain.enums import EventType, OrderType
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.forms.form_field_rules import validate_delivery_options, validate_form_extra
from app.shared.options.option_snapshots import option_label_maps
from app.shared.orders.installment_customers import cancelled_installment_condition

from app.business.orders.event_processing.sale_snapshot import apply_sale_snapshot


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
    """规范化绑定手机、校验扩展字段，并应用售出快照。

    对 order / account 的写入通过 ORM 引用保留，副作用与判定口径与原内联版本一致。
    """
    normalized_bound_phone = bound_phone.strip() if isinstance(bound_phone, str) and bound_phone.strip() else None
    normalized_bound_phone_owner = bound_phone_owner.strip() if isinstance(bound_phone_owner, str) and bound_phone_owner.strip() else None
    sale_scope = {
        OrderType.HS.value: "SALEREC", OrderType.TH.value: "SALETH", OrderType.DG.value: "SALEDG",
    }.get(order.order_type)
    scope = sale_scope if event_type == EventType.SELL.value and sale_scope else form_extra_scope
    context = dict(form_extra_context or {})
    selling = event_type == EventType.SELL.value and bool(sale_scope)
    required_keys = ()
    if selling:
        paid = context.get("down_payment" if sale_mode == "INSTALLMENT" else "amount")
        required_keys = ("sale_customer_link", "business_proof_images")
        if paid:
            required_keys += ("proof_images",)
        elif context.get("proof_images"):
            raise Validation("无收款流水，不能上传支付凭证")
        proof_keys = {"proof_images", "business_proof_images"}
        uploaded = {key for key in proof_keys if context.get(key)}
        if uploaded:
            enabled = set(session.scalars(select(OrderFormField.field_key).where(
                OrderFormField.order_type_code == scope, OrderFormField.field_key.in_(uploaded),
                OrderFormField.is_active.is_(True), OrderFormField.is_custom.is_(False),
            )))
            if uploaded != enabled:
                raise Validation("当前售出表单未启用所上传的凭证")
        if form_extra and proof_keys.intersection(form_extra):
            form_extra = {key: value for key, value in form_extra.items() if key not in proof_keys}
        role = "CONSIGNOR" if order.order_type == OrderType.DG.value else "BUYER"
        context["payment_method"] = sale_mode
        # 同单再次出库不能拿前一次的买家通过必填校验。先按本次售出所选客户核对真实关联。
        link = select(OrderCustomerRole.id).where(
            OrderCustomerRole.order_id == order.id, OrderCustomerRole.role == role,
        )
        if role == "BUYER":
            buyer_id = context.get("sale_customer_link")
            if buyer_id is not None:
                link = link.where(OrderCustomerRole.customer_id == buyer_id)
            else:
                prior_sale = select(OrderEvent.id).where(
                    OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True),
                ).exists()
                link = link.where(~prior_sale, ~cancelled_installment_condition(order.id))
        context["sale_customer_link"] = session.scalar(link.limit(1))
    event_form_extra = (
        validate_form_extra(
            session, order_type_code=scope, values=form_extra,
            context=context, required_preset_keys=required_keys,
        )
        if scope else dict(form_extra or {})
    )
    if event_type == EventType.SELL.value and sale_mode is not None:
        event_form_extra["sale_mode"] = sale_mode
    if event_type == EventType.SELL.value:
        # 售出快照的交付字段来自本次售出上下文，和事件扩展字段分别校验。
        validate_delivery_options(session, values=context)
    if operation_type is not None:
        event_form_extra["operation_type"] = operation_type
    if rebate_type is not None:
        event_form_extra["rebate_type"] = rebate_type
    if event_type == EventType.SELL.value:
        apply_sale_snapshot(
            session, order, form_extra_context=form_extra_context,
            normalized_bound_phone=normalized_bound_phone,
            normalized_bound_phone_owner=normalized_bound_phone_owner,
            event_form_extra=event_form_extra, actor=actor,
        )
    platforms = event_form_extra.get("consignment_platforms")
    if event_type == EventType.OPERATE.value and isinstance(platforms, list) and platforms:
        labels = option_label_maps(session, {"INTERMEDIARY_PLATFORM"})
        snapshots = {value: labels[("INTERMEDIARY_PLATFORM", value)] for value in platforms
                     if isinstance(value, str) and ("INTERMEDIARY_PLATFORM", value) in labels}
        if snapshots:
            event_form_extra["consignment_platform_labels"] = snapshots
    return event_form_extra


def apply_historical_sale_fields(
    event_form_extra: dict, *, missing_amount: bool, historical_sale_at: datetime | None,
) -> None:
    """历史代挂缺失的售出额不可用佣金替代。"""
    if missing_amount:
        event_form_extra["historical_sale_amount_missing"] = True
    if historical_sale_at is not None:
        event_form_extra["historical_sale_at"] = historical_sale_at.isoformat()
