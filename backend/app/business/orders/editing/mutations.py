"""订单受控更新。"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from typing import Any
from app.shared.audit import record_audit
from app.shared.options.option_snapshots import update_option_label_snapshot
from app.core.security import CurrentUser
from app.settings.auth.order_ownership import require_order_operator
from app.shared.forms.form_field_rules import validate_business_responsible, validate_form_extra
from app.shared.orders.order_access import get_order
from sqlalchemy.orm import Session
from app.core.errors import Validation
from app.domain.trade_models.order import Order
from app.domain.enums import AuditAction
from app.business.orders.editing.system_offsale_metadata import SYSTEM_OFFSALE_METADATA_KEYS, validate_system_offsale_metadata_edit

from app.business.orders.editing.dates.shift import shift_accounting_dates
from .dates.installment import validate_edited_installment_dates

_UNSET = object()


def _audit_value(value: Any) -> Any:
    """把订单快照转换为 JSON 可持久化的值。"""
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, dict):
        return {key: _audit_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_audit_value(item) for item in value]
    return value



def update_order(
    session: Session,
    order_id: int,
    *,
    actor: str,
    trade_date: date | None | object = _UNSET,
    note: str | None | object = _UNSET,
    form_extra: Mapping[str, Any] | None | object = _UNSET,
    user: CurrentUser | None = None,
) -> Order:
    """受控编辑订单主字段。

    成交日期随时可改：改日期时按天数差平移本单全部事件与资金流水的 occurred_on，
    并按新成交日重取返点/提成规则快照，保证账期与规则口径一致。
    账号快照、订单编号、业务类型、库存账号关联和状态仍属不可编辑字段。
    """
    order = get_order(session, order_id, user, for_update=True)
    if trade_date is not _UNSET and trade_date is None:
        raise Validation("订单日期不能清空", details={"field": "trade_date"})
    if form_extra is not _UNSET and form_extra:
        validate_system_offsale_metadata_edit(order, form_extra)
        if "business_responsible_ids" in form_extra:
            validate_business_responsible(session, order_type_code=order.order_type, values=form_extra)
            for uid in sorted(set(form_extra["business_responsible_ids"]) - set(order.business_operator_ids)):
                require_order_operator(session, uid, nowait=True)
    checked_extra = (
        validate_form_extra(
            session, order_type_code=order.order_type,
            values=form_extra, existing=order.form_extra,
        )
        if form_extra is not _UNSET and form_extra else None
    )
    if checked_extra:
        # 账期平移后的系统下架时间由订单自身保留，不能被请求中的旧快照覆盖。
        checked_extra = {key: value for key, value in checked_extra.items() if key not in SYSTEM_OFFSALE_METADATA_KEYS}
    before = {
        "trade_date": order.trade_date,
        "account_snapshot": order.account_snapshot,
        "note": order.note,
    }
    changed_extra_keys = set()
    if form_extra is not _UNSET and form_extra:
        existing_extra = order.form_extra or {}
        changed_extra_keys = {key for key, value in form_extra.items() if existing_extra.get(key) != value}
        if changed_extra_keys:
            before["form_extra"] = {key: existing_extra.get(key) for key in sorted(changed_extra_keys)}
    if form_extra is not _UNSET and form_extra and "business_responsible_ids" in form_extra:
        before["business_responsible_ids"] = (order.form_extra or {}).get("business_responsible_ids")
    shift_info: dict[str, int] = {}
    if trade_date is not _UNSET and trade_date != order.trade_date:
        shift_info = shift_accounting_dates(
            session, order, actor=actor, user=user, new_trade_date=trade_date  # type: ignore[arg-type]
        )
        validate_edited_installment_dates(session, order.id)
    if trade_date is not _UNSET:
        order.trade_date = trade_date
    if note is not _UNSET:
        order.note = note
    order.updated_by = actor
    session.flush()
    if checked_extra:
        # 将扩展字段合并进订单 form_extra。
        previous_extra = dict(order.form_extra or {})
        order.form_extra = {**previous_extra, **checked_extra}
        order.option_label_snapshot = update_option_label_snapshot(session, order.option_label_snapshot, previous_extra, order.form_extra, scopes=(order.order_type,)) or None
    record_audit(
        session,
        action=AuditAction.ORDER_UPDATE,
        entity_type="order",
        entity_id=order.order_no,
        actor=actor,
        before=_audit_value(before),
        after=_audit_value({
            "trade_date": order.trade_date,
            "account_snapshot": order.account_snapshot,
            "note": order.note,
            **({"form_extra": {key: (order.form_extra or {}).get(key) for key in sorted(changed_extra_keys)}}
               if changed_extra_keys else {}),
            **({"business_responsible_ids": (order.form_extra or {}).get("business_responsible_ids")}
               if "business_responsible_ids" in before else {}),
                **shift_info,
        }),
    )
    return order
