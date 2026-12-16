"""建单输入中的账号快照和表单字段准备。"""
from collections.abc import Mapping
from datetime import date
from typing import Any

from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.inventory._common import validate_account_profile_scope
from app.business.orders.account_snapshot_schema import ImportedOrderAccountSnapshot, OrderAccountSnapshot
from app.business.orders.creation.create_schema import OrderCreate
from app.domain.enums import IN_STOCK_ORDER_TYPES
from app.core.errors import Validation
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.account import Account
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from app.shared.forms.form_field_rules import validate_business_responsible, validate_compensation_required, validate_form_extra
from app.shared.games.game_references import game_reference_labels
from app.shared.forms.form_field_value import field_is_required, has_field_value


def _normalize_account_snapshot(snapshot: dict[str, Any], *, allow_missing_account: bool = False) -> dict[str, Any]:
    try:
        schema = ImportedOrderAccountSnapshot if allow_missing_account else OrderAccountSnapshot
        return schema.model_validate(snapshot).model_dump(exclude_none=True)
    except PydanticValidationError as exc:
        raise Validation(
            "订单账号快照字段校验失败",
            details={
                "field": "account_snapshot",
                "errors": [
                    {
                        "field": ".".join(str(part) for part in error["loc"]),
                        "message": error["msg"],
                    }
                    for error in exc.errors()
                ],
            },
        ) from exc



def order_create_form_context(payload: OrderCreate, order_type: str, payment_pool_id: int | None) -> dict[str, Any]:
    """将事务中实际使用的资金和参与方映射为表单配置中的字段名。"""
    context = {}
    if order_type in IN_STOCK_ORDER_TYPES:
        price_key = "recovery_price" if order_type == "HS" else "th_purchase_amount"
        context = {
            "payment_pool_id": payment_pool_id,
            price_key: payload.initial_buy.amount if payload.initial_buy else None,
            "expense_items": [cost.model_dump(mode="json") for cost in payload.initial_costs],
        }
    party = payload.counterparty_input if order_type == "TH" else payload.customer_input
    if party:
        prefix = {"HS": "customer_", "DG": "dg_customer_", "TH": "supplier_"}.get(order_type, "")
        context.update({prefix + key: getattr(party, key) for key in ("phone", "wechat", "qq")})
        context[prefix + "nickname"] = party.display_name
        context[prefix + ("contact" if order_type == "DG" else "contact_name")] = party.contact_name
        if order_type == "TH":
            context["supplier_note"] = party.note
            context["supplier_source"] = party.source
        else:
            context[prefix + "source"] = payload.customer_input.source
    if order_type in {"HS", "DG"}:
        raw_note = payload.customer_note if payload.customer_note is not None else payload.note
        context["dg_note" if order_type == "DG" else "note"] = party.note if party else raw_note
    return context


def prepare_order_inputs(
    session: Session, *, order_type: str, account_snapshot: dict[str, Any] | None,
    account_id: int | None, form_extra: Mapping[str, Any] | None, trade_date: date,
    note: str | None, historical_import: bool, form_context: Mapping[str, Any] | None = None,
    existing_account: Account | None = None,
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    # 账号资料的唯一输入是 account_snapshot；库存账号引用只传 account_id。
    if account_snapshot is not None and account_id is not None:
        raise Validation(
            "账号快照与库存账号不能同时提交",
            details={"account_snapshot": True, "account_id": account_id},
        )
    if account_snapshot is not None:
        account_snapshot = _normalize_account_snapshot(
            account_snapshot, allow_missing_account=historical_import
        )
        game_labels, channel_labels = game_reference_labels(session)
        game_value = account_snapshot.get("game_type")
        channel_value = account_snapshot.get("channel_region")
        if game_value in game_labels:
            account_snapshot["game_type_label"] = game_labels[game_value]
        if channel_value in channel_labels:
            account_snapshot["channel_region_label"] = channel_labels[channel_value]
        validate_account_profile_scope(
            BUSINESS_CLASSIFICATION[order_type]["business_type"],
            account_snapshot.get("account_description"), None,
        )
    # 账号/产品扩展值以库存账号为事实来源；落订单前拆出账号字段，避免订单与库存双写。
    snapshot_extra = dict((account_snapshot or {}).get("extra_values") or {})
    submitted_extra = dict(form_extra or {})
    merged_extra = {**snapshot_extra, **submitted_extra}
    account_values = ({key: getattr(existing_account, key) for key in
        ("game_account", "game_password", "game_type", "channel_region", "bound_phone", "has_secondary")}
        if existing_account is not None else {})
    if not historical_import:
        account_fields = session.scalars(select(OrderFormField).where(
            OrderFormField.order_type_code == order_type,
            OrderFormField.field_key.in_(("game_account", "game_password", "game_type", "channel_region", "bound_phone_owner")),
            OrderFormField.is_active.is_(True),
        )).all()
        values = {**merged_extra, **account_values, **(account_snapshot or {}), **(form_context or {})}
        proof = session.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == order_type, OrderFormField.field_key == "business_proof_images",
            OrderFormField.is_custom.is_(False), OrderFormField.is_active.is_(True),
        ))
        uploaded = (form_context or {}).get("business_proof_images")
        if uploaded and not proof:
            raise Validation("当前表单未启用业务凭证")
        if proof and field_is_required(proof, values) and not uploaded:
            raise Validation(f"请上传{proof.label}", details={"field_key": proof.field_key})
        for account_field in account_fields:
            value = (account_snapshot or {}).get(account_field.field_key, account_values.get(account_field.field_key, merged_extra.get(account_field.field_key)))
            values[account_field.field_key] = value
        for account_field in account_fields:
            value = values.get(account_field.field_key)
            provided = value is not None and value != "" if account_field.field_key == "game_password" else has_field_value(value)
            if field_is_required(account_field, values) and not provided:
                raise Validation(f"字段 {account_field.label} 必填", details={"field_key": account_field.field_key})
    if account_snapshot is not None and "bound_phone" in account_snapshot and "bound_phone" not in merged_extra:
        merged_extra["bound_phone"] = account_snapshot.get("bound_phone")
    form_extra = validate_form_extra(
        session,
        order_type_code=order_type,
        values=merged_extra,
        context={
            **account_values,
            **(account_snapshot or {}),
            "has_secondary": (
                "Y" if ((account_snapshot or {}).get("has_secondary") if account_snapshot is not None else account_values.get("has_secondary")) is True
                else "N" if ((account_snapshot or {}).get("has_secondary") if account_snapshot is not None else account_values.get("has_secondary")) is False
                else None
            ),
            "game_account_note": (account_snapshot or {}).get("note"),
            "trade_date": trade_date,
            "note": note,
            **(form_context or {}),
        },
    )
    validate_business_responsible(
        session,
        order_type_code=order_type,
        values=merged_extra,
        context={**account_values, **(account_snapshot or {}), **(form_context or {}), "trade_date": trade_date, "note": note},
    )
    validate_compensation_required(session, values=merged_extra)
    if not historical_import and merged_extra.get("delivery_responsible_ids") is not None:
        validate_business_responsible(
            session, order_type_code=order_type, values=merged_extra,
            field_key="delivery_responsible_ids", fallback_label="交付操作人",
        )
    account_field_keys = set(session.scalars(
        select(OrderFormField.field_key).where(
            OrderFormField.order_type_code == order_type,
            OrderFormField.is_custom.is_(True),
            OrderFormField.is_active.is_(True),
            OrderFormField.section == "ACCOUNT_PRODUCT",
        )
    ).all())
    if account_snapshot is not None:
        account_values = {
            **snapshot_extra,
            **{key: value for key, value in form_extra.items() if key in account_field_keys},
        }
        if account_values:
            account_snapshot["extra_values"] = account_values
        else:
            account_snapshot.pop("extra_values", None)
        form_extra = {
            key: value for key, value in form_extra.items() if key not in account_field_keys
        }
    return account_snapshot, form_extra
