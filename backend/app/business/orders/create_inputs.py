"""建单输入中的账号快照和表单字段准备。"""
from collections.abc import Mapping
from datetime import date
from typing import Any

from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.inventory._common import validate_account_profile_scope
from app.business.orders.account_snapshot_schema import ImportedOrderAccountSnapshot, OrderAccountSnapshot
from app.core.errors import Validation
from app.domain.enums import OrderType
from app.domain.trade_models.form_config import OrderFormField
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from app.shared.form_field_rules import validate_business_responsible, validate_form_extra
from app.shared.game_references import game_reference_labels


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



def prepare_order_inputs(
    session: Session, *, order_type: str, account_snapshot: dict[str, Any] | None,
    account_id: int | None, form_extra: Mapping[str, Any] | None, trade_date: date,
    note: str | None, historical_import: bool,
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    # 账号资料的唯一输入是 account_snapshot；库存账号引用只传 account_id。
    if account_snapshot is not None and account_id is not None:
        raise Validation(
            "账号快照与库存账号不能同时提交",
            details={"account_snapshot": True, "account_id": account_id},
        )
    if account_snapshot is not None and order_type not in OrderType.values():
        raise Validation(f"业务类型 {order_type} 不支持订单账号快照")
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
    if account_snapshot is not None and "bound_phone" in account_snapshot and "bound_phone" not in merged_extra:
        merged_extra["bound_phone"] = account_snapshot.get("bound_phone")
    form_extra = validate_form_extra(
        session,
        order_type_code=order_type,
        values=merged_extra,
        context={
            **(account_snapshot or {}),
            "has_secondary": (
                "Y" if (account_snapshot or {}).get("has_secondary") is True
                else "N" if (account_snapshot or {}).get("has_secondary") is False
                else None
            ),
            "game_account_note": (account_snapshot or {}).get("note"),
            "trade_date": trade_date,
            "note": note,
        },
    )
    validate_business_responsible(
        session,
        order_type_code=order_type,
        values=merged_extra,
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
