"""订单详情中的执行事件编辑。"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import and_, exists, select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser, PERM_ORDER_EVENT_POST
from app.core.errors import PermissionDenied
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.enums import CashflowSourceType
from app.domain.users import User
from app.shared.orders.order_access import get_order
from app.business.orders.event_processing.delivery_validation import delivery_voucher
from app.business.orders.option_status import validate_enabled_options
from app.business.shared.listing_state import active_listings, validate_listing_stamp, validate_unique_platforms
from app.business.shared.order_detail.view.events import _event_occurrence

from .expected import before_date_shift, check_expected
from .schemas import ExecutionEditItem, ExecutionEditRequest


@dataclass
class EventEdit:
    event: OrderEvent
    flow: Cashflow | None
    item: ExecutionEditItem
    rebate: RebateRecord | None
    linked_unlistings: list[OrderEvent]
    account: Account


@dataclass
class _EventEditContext:
    requested_event_ids: set[int]
    draft_ids_by_platform: dict[str, set[int]]
    rebates: dict[str, RebateRecord]
    active_operator_ids: set[int]
    order: Order | None
    active_listing_snapshot: object = None
    unlisting_snapshot: dict[str, list[OrderEvent]] | None = None


def _linked_unlistings(db: Session, order_id: int) -> dict[str, list[OrderEvent]]:
    events = db.scalars(select(OrderEvent).where(
        OrderEvent.order_id == order_id,
        OrderEvent.event_type == "OPERATE",
        OrderEvent.is_posted.is_(True),
    ).with_for_update()).all()
    result: dict[str, list[OrderEvent]] = {}
    for event in events:
        extra = event.form_extra or {}
        if extra.get("operation_type") == "UNLIST":
            result.setdefault(str(extra.get("consignment_event_id") or ""), []).append(event)
    return result


def _load_event_edit_context(
    db: Session, order_id: int, payload: ExecutionEditRequest, user: CurrentUser,
) -> _EventEditContext:
    """预载请求内共享的参与方、返点与平台草稿信息。"""
    requested_event_ids = {item.id for item in payload.events}
    draft_ids_by_platform: dict[str, set[int]] = {}
    for item in payload.events:
        proposed = (item.form_extra or {}).get("consignment_platforms")
        if isinstance(proposed, list):
            for value in proposed:
                if isinstance(value, str) and value.strip():
                    draft_ids_by_platform.setdefault(value.strip(), set()).add(item.id)
    rebate_event_ids = [item.id for item in payload.events]
    rebates: dict[str, RebateRecord] = {}
    if rebate_event_ids:
        rows = db.scalars(select(RebateRecord).join(OrderEvent, and_(
            OrderEvent.order_id == RebateRecord.source_order_id,
            OrderEvent.source_type == CashflowSourceType.REBATE.value,
            OrderEvent.source_id == RebateRecord.rebate_no,
        )).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "REBATE", OrderEvent.id.in_(rebate_event_ids))
          .order_by(RebateRecord.id).with_for_update(of=RebateRecord).execution_options(populate_existing=True)).all()
        rebates = {record.rebate_no: record for record in rows}
    requested_operator_ids = {
        operator_id
        for item in payload.events
        for operator_id in (item.operator_user_ids or [])
    }
    active_operator_ids = set(db.scalars(
        select(User.id).where(User.id.in_(requested_operator_ids), User.is_active.is_(True))
    ).all()) if requested_operator_ids else set()
    order = get_order(db, order_id, user) if payload.events else None
    return _EventEditContext(requested_event_ids, draft_ids_by_platform, rebates, active_operator_ids, order)


def _assert_event_fields_editable(
    db: Session, ctx: _EventEditContext, event: OrderEvent,
    item: ExecutionEditItem, order_id: int, account: Account,
) -> list[OrderEvent]:
    """校验禁改字段、上架平台与操作人，并返回关联下架记录。"""
    original_extra = event.form_extra or {}
    if event.event_type == "OPERATE" and original_extra.get("operation_type") in {"CONSIGNMENT", "UNLIST"}:
        if item.occurred_at is not None and item.occurred_at.tzinfo is not None:
            raise Validation("上下架时间须为不带时区的本地时间")
        if item.occurred_at is None and item.form_extra is not None:
            validate_listing_stamp(original_extra["operation_type"], event.occurred_on, item.form_extra)
    if event.event_type == "DELIVER" and "note" in item.model_fields_set:
        item.note = delivery_voucher(item.note)
    if (event.event_type == "DELIVER" and item.form_extra is not None
            and item.form_extra.get("delivery_direction") != original_extra.get("delivery_direction")):
        raise Validation("交付方向不能通过编辑执行记录修改或清空")
    if (event.event_type == "SELL" and item.form_extra is not None and "sale_mode" in item.form_extra
            and item.form_extra["sale_mode"] != original_extra.get("sale_mode")):
        raise Validation("售出方式不能通过编辑执行记录修改")
    if item.form_extra is not None and "sale_cancel_finalized" in item.form_extra and item.form_extra["sale_cancel_finalized"] != original_extra.get("sale_cancel_finalized"):
        raise Validation("售出取消状态不能通过编辑执行记录修改")
    if event.event_type == "OPERATE" and original_extra.get("operation_type") and item.form_extra is not None and item.form_extra.get("operation_type") != original_extra.get("operation_type"):
        raise Validation("运营记录的动作类型不能直接修改")
    if event.event_type == "OPERATE" and original_extra.get("operation_type") == "UNLIST" and item.form_extra is not None and item.form_extra.get("consignment_event_id") != original_extra.get("consignment_event_id"):
        raise Validation("下架记录关联的上架记录不能直接修改")
    if event.event_type == "OPERATE" and original_extra.get("operation_type") == "UNLIST" and (original_extra.get("consignment_event_id") is not None or original_extra.get("platform_unlist_scope") == "SYSTEM") and item.form_extra is not None:
        protected = ("operation_type", "consignment_event_id", "consignment_platforms", "platform_unlist_scope")
        if any(item.form_extra.get(key) != original_extra.get(key) for key in protected):
            raise Validation("已关联上架记录的下架平台及范围不能直接修改")
        if (original_extra.get("platform_unlist_scope") == "SYSTEM" and item.occurred_at is None
                and item.form_extra.get("platform_unlisted_at") != original_extra.get("platform_unlisted_at")):
            raise Validation("本系统下架时间请通过下架记录的时间字段修改")
    if event.event_type == "OPERATE" and original_extra.get("operation_type") == "UNLIST" and original_extra.get("platform_unlist_scope") != "SYSTEM" and item.form_extra is not None and item.form_extra.get("platform_unlist_scope") == "SYSTEM":
        raise Validation("本系统下架请通过下架操作执行")
    linked: list[OrderEvent] = []
    if event.event_type == "OPERATE" and (event.form_extra or {}).get("operation_type") == "CONSIGNMENT" and item.form_extra is not None:
        old_platforms = (event.form_extra or {}).get("consignment_platforms") or []
        new_platforms = item.form_extra.get("consignment_platforms") or []
        validate_unique_platforms(new_platforms)
        if isinstance(new_platforms, list):
            previous = {value.strip() for value in old_platforms if isinstance(value, str)} if isinstance(old_platforms, list) else set()
            validate_enabled_options(db, "INTERMEDIARY_PLATFORM",
                                     [value for value in new_platforms if isinstance(value, str) and value.strip() not in previous],
                                     field="consignment_platforms")
        if old_platforms != new_platforms:
            if ctx.active_listing_snapshot is None:
                ctx.active_listing_snapshot = active_listings(db, order_id)
            active = ctx.active_listing_snapshot
            other_active = {platform for listing_id, platform in active if listing_id != event.id}
            active_ids = {listing_id for listing_id, _ in active if listing_id != event.id}
            if isinstance(new_platforms, list) and any(
                isinstance(platform, str) and (
                    platform.strip() in other_active
                    or not active_ids.isdisjoint(ctx.draft_ids_by_platform.get(platform.strip(), ()))
                ) for platform in new_platforms
            ):
                raise Validation("该平台已上架，请先下架后再重新上架")
            if ctx.unlisting_snapshot is None:
                ctx.unlisting_snapshot = _linked_unlistings(db, order_id)
            linked = ctx.unlisting_snapshot.get(str(event.id), [])
            # 已关联下架的历史行可联动更正。未下架的行更换或追加平台会产生新上架。
            if (not linked and account.status != "WAITING" and isinstance(new_platforms, list)
                    and any(isinstance(value, str) and value.strip() not in previous for value in new_platforms)):
                raise Validation("账号已出库，不能登记寄售上架")
            if linked and (len(old_platforms) != 1 or len(new_platforms) != 1):
                raise Validation("已有下架记录的多平台上架不能直接修改平台，请先核对历史记录")
            if linked and any(item.id in ctx.requested_event_ids for item in linked):
                raise Validation("修改上架平台时不能同时编辑关联下架记录，请分开保存")
    if item.operator_user_ids is not None:
        ids = item.operator_user_ids
        if len(set(ids)) != len(ids):
            raise Validation("操作人不能重复选择")
        if not set(ids).issubset(ctx.active_operator_ids):
            raise Validation("所选操作人不存在或已停用")
    return linked


def _assert_event_linked_records(
    db: Session, event: OrderEvent, item: ExecutionEditItem,
    flows: list[Cashflow], flow: Cashflow | None, rebate: RebateRecord | None,
    order_id: int, user: CurrentUser,
) -> None:
    """校验关联流水、返点关联与售出/退款修改权限。"""
    if len(flows) > 1 and (item.amount != Decimal(str(event.amount))
                           or item.occurred_at is not None or item.operator_user_ids is not None):
        raise Validation("执行记录关联多笔流水，请先核对流水后再修改金额、时间或操作人")
    if flow is not None and not user.can_see_pool(flow.pool_id):
        raise NotFound("关联资金流水不存在")
    if event.event_type == "REBATE":
        if rebate is None or len(flows) != 1 or flow is None or flow.order_id != order_id or flow.direction != "IN" or flow.category != "REBATE":
            raise Validation("返点关联异常，请先通过返点记录核对修复")
        duplicate = db.scalar(select(OrderEvent.id).where(OrderEvent.id != event.id, OrderEvent.order_id == order_id,
            OrderEvent.event_type == "REBATE", OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
        if duplicate is not None or rebate.amount != event.amount or flow.amount != event.amount:
            raise Validation("返点关联或金额不一致，请先通过返点记录核对修复")
        if item.form_extra is not None and item.form_extra.get("rebate_type") != rebate.rebate_type:
            raise Validation("返点类型不能通过执行记录修改")
        if db.scalar(select(Cashflow.id).where(Cashflow.source_type == CashflowSourceType.REVERSAL.value,
                                                 Cashflow.source_id == flow.flow_no)) is not None:
            raise Validation("已冲销的返点不能编辑")
    if not user.can_change_action(event.event_type):
        raise PermissionDenied("无权更正售出或退款记录")
    amount_changed = item.amount != Decimal(str(event.amount))
    if flow is not None and (amount_changed or item.occurred_at is not None or item.operator_user_ids is not None):
        if not user.has(PERM_ORDER_EVENT_POST):
            raise PermissionDenied("无权修改关联资金流水")


def _assert_event_amount_change(
    db: Session, event: OrderEvent, item: ExecutionEditItem, flow: Cashflow | None,
    amount_changed: bool, date_changed: bool,
) -> Decimal:
    """校验金额/日期变更与冲销状态，返回库存成本增量。"""
    if amount_changed and (event.event_type not in {"BUY", "SELL", "REBATE"} or item.amount <= 0):
        raise Validation("该类型执行记录暂不支持修改金额")
    if flow is None:
        raise NotFound("关联资金流水不存在")
    if amount_changed and flow.accounting_attribute != "DG_REVENUE" and flow.amount != event.amount:
        raise Validation("执行记录与关联流水金额不一致，请先核对")
    if event.offset_event_id is not None or flow.source_type == CashflowSourceType.REVERSAL.value:
        raise Validation("已冲销或被冲销的记录不能直接修改")
    if event.event_type != "REBATE" and db.scalar(select(exists().where(Cashflow.source_type == CashflowSourceType.REVERSAL.value,
                                       Cashflow.source_id == flow.flow_no))):
        raise Validation("已冲销或被冲销的记录不能直接修改")
    if amount_changed and db.scalar(select(exists().where(
            OrderEvent.offset_event_id == event.id, ((OrderEvent.event_type != "CANCEL") | (OrderEvent.amount <= 0))))):
        raise Validation("已冲销或被冲销的记录不能直接修改")
    return item.amount - Decimal(str(event.amount)) if amount_changed and event.event_type == "BUY" else Decimal("0")


def validate_event_edits(
    db: Session,
    account: Account,
    order_id: int,
    payload: ExecutionEditRequest,
    user: CurrentUser,
    shifted_days: int = 0,
) -> tuple[list[EventEdit], Decimal]:
    changes: list[EventEdit] = []
    cost_delta = Decimal("0")
    ctx = _load_event_edit_context(db, order_id, payload, user)
    for item in payload.events:
        event = db.scalar(select(OrderEvent).where(OrderEvent.id == item.id, OrderEvent.order_id == order_id)
                          .with_for_update().execution_options(populate_existing=True))
        if event is None or ctx.order is None or ctx.order.account_id != account.id or not event.is_posted:
            raise NotFound("执行记录不存在")
        if item.expected is not None:
            occurred_at, extra = _event_occurrence(event)
            shifted_keys = ("listed_at", "platform_unlisted_at") if event.event_type == "OPERATE" else (("historical_sale_at",) if event.event_type == "SELL" else ())
            occurred_at, extra = before_date_shift(occurred_at, shifted_days, extra, shifted_keys)
            check_expected(item.expected, {"note": event.note, "occurred_at": occurred_at,
                           "operator_user_ids": event.operator_user_ids or [], "form_extra": extra}, "执行记录")
        if event.source_type == "INSTALLMENT_RECOVERY":
            if (item.expected_amount != Decimal(str(event.amount)) or item.amount != Decimal(str(event.amount))
                or (item.occurred_at is not None and item.occurred_at.replace(tzinfo=None) != (event.posted_at or event.created_at))
                or ("note" in item.model_fields_set and item.note != event.note)
                or (item.form_extra is not None and item.form_extra != (event.form_extra or {}))
                or (item.operator_user_ids is not None and item.operator_user_ids != (event.operator_user_ids or []))):
                raise Validation("分期回收成本不能通过订单事件直接修改")
            continue
        if Decimal(str(event.amount)) != item.expected_amount:
            raise Conflict("执行记录已被修改，请刷新后重试")
        linked = _assert_event_fields_editable(db, ctx, event, item, order_id, account)
        flows = db.scalars(select(Cashflow).where(
            Cashflow.source_type == CashflowSourceType.ORDER_EVENT.value,
            Cashflow.source_id == event.event_no,
        ).order_by(Cashflow.id).with_for_update().execution_options(populate_existing=True)).all()
        flow = flows[0] if flows else None
        rebate = ctx.rebates.get(event.source_id) if event.source_type == CashflowSourceType.REBATE.value else None
        _assert_event_linked_records(db, event, item, flows, flow, rebate, order_id, user)
        amount_changed = item.amount != Decimal(str(event.amount))
        date_changed = flow is not None and item.occurred_at is not None and item.occurred_at.date() != flow.occurred_on
        if not amount_changed and not date_changed:
            changes.append(EventEdit(event, flow, item, rebate, linked, account))
            continue
        cost_delta += _assert_event_amount_change(db, event, item, flow, amount_changed, date_changed)
        changes.append(EventEdit(event, flow, item, rebate, linked, account))
    # 买入、退款和建单费用可能同时更正，库存成本由编辑入口合并全部差额后校验。
    return changes, cost_delta
