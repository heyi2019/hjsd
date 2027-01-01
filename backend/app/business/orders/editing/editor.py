"""订单详情编辑总编排。

这里只编排一次保存事务；具体写入分别位于 events、cashflows、orders 和 parties。
"""
import json
from decimal import Decimal

from app.business.orders.event_processing.delivery_validation import validate_edited_delivery_dates
from app.business.shared.listing_state import require_unlisted_inventory, validate_edited_listing_times
from app.business.shared.recovered_sale import reconcile_resale
from sqlalchemy import literal, select
from app.business.orders.inventory_dates import inventory_events, validate_inventory_dates
from app.shared.orders.order_access import assert_orders_visible
from sqlalchemy.orm import Session, with_expression

from app.core.errors import Conflict, ErrorCode, PermissionDenied, Validation
from app.core.security import CurrentUser
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.business.inventory.profile import update_account_profile

from .schemas import ExecutionEditRequest
from .dates.installment import validate_edited_installment_dates
from .cashflows import apply_cashflow_edits, check_linked_cashflow_snapshots, lock_edit_pools
from .cashflow_event_edits import prepare_cashflow_event_edits
from .events import validate_event_edits
from .event_writes import apply_event_edits
from .operation_creates import apply_operation_event_creates
from .orders import apply_order_edits
from .parties import apply_party_edits
from .system_offsale_time import apply_system_offsale_time_change, prepare_system_offsale_time_change


def _checked_profile(account: Account, profile: dict, expected: dict[str, object]) -> dict:
    """只比较实际修改字段；同字段变化时拒绝整次保存。"""
    if set(profile) != set(expected):
        raise Validation("账号资料的并发检查字段不完整")
    for field, value in profile.items():
        previous = expected[field]
        if field in {"extra_values", "form_extra"}:
            if not isinstance(value, dict) or not isinstance(previous, dict) or set(value) != set(previous):
                raise Validation("账号扩展资料的并发检查字段不完整", details={"field": field})
            for key, original in previous.items():
                actual = (account.form_extra or {}).get(key)
                if json.dumps(actual, sort_keys=True, ensure_ascii=False) != json.dumps(original, sort_keys=True, ensure_ascii=False):
                    raise Conflict("账号资料已被其他人修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT, details={"field": field})
        elif json.dumps(getattr(account, field), sort_keys=True, ensure_ascii=False) != json.dumps(previous, sort_keys=True, ensure_ascii=False):
            raise Conflict("账号资料已被其他人修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT, details={"field": field})

    if "form_extra" in profile:
        # 以锁定后的当前值校验必填字段，只覆盖本次修改的字段。
        changed_extras = profile.get("extra_values") or {}
        current = {key: value for key, value in (account.form_extra or {}).items() if key not in changed_extras}
        profile["form_extra"] = {**current, **profile["form_extra"]}
    return profile


def edit_execution_detail(db: Session, order_id: int, payload: ExecutionEditRequest, user: CurrentUser) -> None:
    """保存订单详情编辑，所有变更在当前请求事务内完成。"""
    if payload.profile is not None and "game_password" in payload.profile.model_fields_set and not user.can_view_game_password():
        raise PermissionDenied("当前角色无权修改游戏密码")
    if payload.profile is not None and payload.expected_profile is None:
        raise Validation("账号资料修改必须提供并发检查原值")
    order = db.scalar(select(Order).where(Order.id == order_id).with_for_update().execution_options(populate_existing=True))
    if order is None or order.account_id is None:
        raise Validation("订单未关联库存账号", details={"order_id": order_id})
    assert_orders_visible(db, [order], user)
    account = db.scalar(
        select(Account).options(with_expression(Account.linked_order_type, literal(order.order_type)))
        .where(Account.id == order.account_id).with_for_update().execution_options(populate_existing=True)
    )
    if account is None:
        raise Validation("订单未关联库存账号", details={"order_id": order_id})
    for item in payload.new_events:
        if item.operation_type == "UNLIST" and (item.form_extra or {}).get("platform_unlist_scope") == "SYSTEM":
            raise Validation("本系统下架请通过下架操作执行")
    if len({item.id for item in payload.events}) != len(payload.events):
        raise Validation("同一执行记录不能重复修改")
    if len({item.flow_no for item in payload.cashflows}) != len(payload.cashflows):
        raise Validation("同一资金明细不能重复修改")
    if len({item.order_id for item in payload.orders}) != len(payload.orders):
        raise Validation("同一订单不能重复修改")

    for item in payload.events:
        fields = {field for field in ("occurred_at", "form_extra", "operator_user_ids") if getattr(item, field) is not None}
        if "note" in item.model_fields_set:
            fields.add("note")
        if fields and (item.expected is None or not fields <= item.expected.keys()):
            raise Validation("执行记录的并发检查字段不完整")
    for item in payload.cashflows:
        fields = {field for field in ("amount", "pool_id", "occurred_at") if getattr(item, field) is not None}
        fields.update(item.model_fields_set & {"operator_user_ids", "note"})
        if not fields <= item.expected.keys():
            raise Validation("资金明细的并发检查字段不完整")

    payload = prepare_cashflow_event_edits(db, order_id, payload, user)
    lock_edit_pools(db, order_id, payload, user)
    shifted_days = next(((item.occurred_at.date() - order.trade_date).days for item in payload.orders
                         if item.order_id == order_id and item.occurred_at is not None), 0)
    # 先平移订单日期及其关联账期，再应用本次对具体事件、流水的明确修改。
    apply_order_edits(db, account, order_id, payload.orders, user,
                      profile_changes=payload.profile.model_dump(exclude_unset=True) if payload.profile is not None else None)
    if payload.orders:
        db.flush()
    event_changes, cost_delta = validate_event_edits(db, account, order_id, payload, user, shifted_days)
    checked_flows = check_linked_cashflow_snapshots(payload.cashflows, event_changes, shifted_days)
    if payload.profile is not None:
        profile = payload.profile.model_dump(exclude_unset=True)
        assert payload.expected_profile is not None
        profile = _checked_profile(account, profile, payload.expected_profile)
        if "form_extra" not in profile and profile.keys() - {"account_description", "account_images"}:
            changed_extras = profile.get("extra_values") or {}
            profile["form_extra"] = {key: value for key, value in (account.form_extra or {}).items() if key not in changed_extras}
        if profile.keys() - {"account_description", "account_images"}:
            profile.setdefault("form_extra", {})
        update_account_profile(
            db,
            account.id,
            actor=user.username,
            user=user,
            **profile,
        )
    elif payload.expected_profile is not None:
        raise Validation("账号资料的并发检查缺少修改内容")
    system_offsale_change = prepare_system_offsale_time_change(db, order, event_changes)
    previous_amounts = {c.event.id: c.event.amount for c in event_changes
                        if c.event.event_type in {"BUY", "SELL"}
                        and (c.item.amount != c.event.amount or c.item.occurred_at is not None)}
    if previous_amounts and order.order_type == "DG":
        from app.business.shared.cancellation.refund_basis import commission_receipts
        previous_amounts.update(commission_receipts(db, (c.event for c in event_changes if c.event.id in previous_amounts)))
    apply_event_edits(db, event_changes, user.username)
    if system_offsale_change is not None:
        apply_system_offsale_time_change(db, order, system_offsale_change, user.username)
    changed_listings = {
        c.event.id for c in event_changes if c.event.event_type == "OPERATE"
        and (c.event.form_extra or {}).get("operation_type") in {"CONSIGNMENT", "UNLIST"}
        and (c.item.occurred_at is not None or c.item.form_extra is not None)
    }
    if system_offsale_change:
        changed_listings.update(event.id for event in system_offsale_change.linked_events)
    validate_edited_listing_times(db, order_id, changed_listings)
    apply_operation_event_creates(db, order_id, payload.new_events, user.username, user)
    if payload.cashflows:
        db.flush()
    was_in_stock = account.status == "WAITING"
    cost_delta += apply_cashflow_edits(db, account.id, order, payload.cashflows, user, shifted_days, checked_flows=checked_flows,
                                       previous_amounts=previous_amounts)
    retired = was_in_stock and account.status == "VOID"
    if retired:
        require_unlisted_inventory(db, order_id)
    if (retired or changed_listings or system_offsale_change is not None or shifted_days or any(item.occurred_at is not None for item in payload.cashflows)
            or any(c.item.occurred_at is not None and c.event.event_type in {"BUY", "SELL", "CANCEL", "DELIVER"}
                   for c in event_changes)):
        validate_edited_installment_dates(db, order_id)
        timeline = inventory_events(db, order_id)
        validate_edited_delivery_dates(timeline, {
            c.event.id for c in event_changes
            if c.item.occurred_at is not None and c.event.event_type in {"BUY", "SELL", "DELIVER"}
        })
        validate_inventory_dates(db, order, events=timeline)
    if event_changes or payload.cashflows:
        from app.business.profit_allocation.rules.matching import assign_sale_rule
        from app.shared.orders.profit_allocation import allocation_dates

        db.flush()
        reconcile_resale(db, order, user.username)
        sale_date = allocation_dates(db, [order.id]).get(order.id)
        if sale_date is not None:
            assign_sale_rule(db, order, sale_date)
    apply_party_edits(db, account.id, order, payload.parties, user)

    account.cost_amount = Decimal(str(account.cost_amount)) + cost_delta
    if account.cost_amount < 0:
        raise Validation("修改后库存成本不能为负数")
    if event_changes or cost_delta:
        account.updated_by = user.username
    db.flush()
