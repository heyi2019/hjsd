"""订单详情中的订单补充字段编辑。"""
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.shared.orders.order_access import assert_orders_visible
from app.shared.options.option_snapshots import update_option_label_snapshot
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.security import CurrentUser
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.business.orders.editing.dates.shift import shift_accounting_dates
from app.business.orders.editing.system_offsale_metadata import validate_system_offsale_metadata_edit
from app.settings.auth.order_ownership import require_order_operator
from app.shared.forms.form_field_rules import validate_business_responsible, validate_delivery_options
from app.business.shared.order_detail.timestamps import business_timestamp

from .schemas import ExecutionOrderEditItem


def apply_order_edits(db: Session, account: Account, target_order_id: int, items: list[ExecutionOrderEditItem], user: CurrentUser, *, profile_changes: dict | None = None) -> None:
    for item in items:
        if item.order_id != target_order_id:
            raise NotFound("订单不存在")
        order = db.scalar(select(Order).where(Order.id == item.order_id).with_for_update().execution_options(populate_existing=True))
        if order is None or order.account_id != account.id:
            raise NotFound("订单不存在")
        assert_orders_visible(db, [order], user)
        changed = item.model_fields_set & {"note", "occurred_at", "form_extra"}
        if set(item.expected) != changed:
            raise Validation("订单资料的并发检查字段不完整")
        for field in changed:
            expected = item.expected[field]
            if field == "occurred_at":
                actual = business_timestamp(order.trade_date, order.created_at).isoformat() if order.created_at else None
                expected = str(expected).replace(" ", "T") if expected is not None else None
                if actual and expected:
                    try:
                        actual = datetime.fromisoformat(actual)
                        expected = datetime.fromisoformat(expected)
                    except ValueError as exc:
                        raise Validation("订单原业务时间格式无效") from exc
            elif field == "form_extra":
                if not isinstance(expected, dict) or set(expected) != set(item.form_extra or {}):
                    raise Validation("订单扩展资料的并发检查字段不完整")
                actual = {key: (order.form_extra or {}).get(key) for key in expected}
            else:
                actual = order.note
            if actual != expected:
                raise Conflict("订单资料已被其他人修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT, details={"field": field})
        before = {"note": order.note, "trade_date": order.trade_date.isoformat(), "occurred_at": order.created_at.isoformat() if order.created_at else None, "operator": order.created_by, "form_extra": order.form_extra}
        shift_info = {}
        if "note" in item.model_fields_set:
            order.note = item.note
        if "form_extra" in item.model_fields_set and item.form_extra is not None:
            validate_system_offsale_metadata_edit(order, item.form_extra)
            validate_delivery_options(db, values=item.form_extra, existing=order.form_extra)
            next_extra = {**(order.form_extra or {}), **item.form_extra}
            profile_context = {key: getattr(account, key, None) for key in ("game_type", "game_account", "game_password", "channel_region", "bound_phone")}
            validate_business_responsible(db, order_type_code=order.order_type, values=next_extra,
                context={**profile_context, **(profile_changes or {}), "trade_date": order.trade_date, "note": order.note})
            for uid in sorted(set(next_extra["business_responsible_ids"]) - set(order.business_operator_ids)):
                require_order_operator(db, uid, nowait=True)
            order.option_label_snapshot = update_option_label_snapshot(db, order.option_label_snapshot, order.form_extra, next_extra, scopes=(order.order_type,)) or None
            order.form_extra = next_extra
        if "occurred_at" in item.model_fields_set and item.occurred_at is not None:
            occurred_at = item.occurred_at.replace(tzinfo=None)
            before["inventory_entry_at"] = (
                account.inventory_entry_at.isoformat() if account.inventory_entry_at else None
            )
            order.created_at = occurred_at
            if occurred_at.date() != order.trade_date:
                shift_info = shift_accounting_dates(db, order, actor=user.username, user=user, new_trade_date=occurred_at.date())
            else:
                buy = db.scalar(
                    select(OrderEvent)
                    .where(OrderEvent.order_id == order.id, OrderEvent.event_type == "BUY", OrderEvent.is_posted.is_(True))
                    .order_by(OrderEvent.id.desc()).limit(1)
                )
                if buy is not None:
                    account.buy_date = buy.occurred_on
                account.inventory_entry_at = (
                    business_timestamp(buy.occurred_on, buy.posted_at or buy.created_at) if buy else occurred_at
                )
            order.trade_date = occurred_at.date()
            account.updated_by = user.username
        order.updated_by = user.username
        after = {"note": order.note, "trade_date": order.trade_date.isoformat(), "occurred_at": order.created_at.isoformat() if order.created_at else None, "operator": order.created_by, "form_extra": order.form_extra, **shift_info}
        if "occurred_at" in item.model_fields_set:
            after["inventory_entry_at"] = account.inventory_entry_at.isoformat() if account.inventory_entry_at else None
        record_audit(db, action="ORDER_UPDATE", entity_type="inventory_order_edit", entity_id=order.order_no, actor=user.username, before=before, after=after)
