"""通知查询及工作台消息分页。"""
from __future__ import annotations

import base64
import json
from datetime import datetime
from typing import Any

from sqlalchemy.dialects.postgresql import JSONB, aggregate_order_by
from sqlalchemy import String, and_, case, cast, false, func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.notifications import Notification
from app.domain.attachments import Attachment
from app.core.security import CurrentUser, PERM_NOTIFICATION_PROFIT, PERM_INVENTORY_READ, PERM_ORDER_READ, PERM_INSTALLMENT_READ, PERM_DEPOSIT_READ, PERM_REPORT_READ
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.orders.profit_allocation import allocation_date_expression
from app.shared.scope import owner_scope_filter
from app.shared.reminder_config import read_reminder_config
from app.business.profit_allocation.ledger_status import matching_allocation_orders
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING, PROFIT_REMOVED
from .deposits import visible_deposits
from .inventory import mask_inventory_costs
from .schemas import NotificationOut
from app.business.installments.collections.promises import visible_promises
from app.business.installments.collections.followups import active_followups
from app.domain.foundation import AuditLog
from .service import INSTALLMENT_MISSED, INSTALLMENT_FOLLOWUP, DEPOSIT_OUTSTANDING, INSTALLMENT_DUE, INSTALLMENT_OVERDUE, INVENTORY_AGING, inbox_message


def visibility_filter(session: Session, user: CurrentUser, *, config: dict[str, Any] | None = None):
    """历史业务提醒始终遵守当前用户的权限及数据范围。"""
    profit_types = (PROFIT_PENDING, PROFIT_ALLOCATED, PROFIT_REMOVED)
    # 已更正、删除或已核实的流水不再提醒。消息正文不回显资金、账户和订单资料。
    files = select(func.jsonb_agg(aggregate_order_by(Attachment.id, Attachment.id))).where(
        Attachment.entity_type == "cashflow", Attachment.entity_id == Cashflow.flow_no,
        Attachment.deleted_at.is_(None), Attachment.content_type.like("image/%"),
    ).correlate(Cashflow).scalar_subquery()
    current_proof = select(Cashflow.id).join(AuditLog, and_(
        AuditLog.entity_type == "cashflow", AuditLog.entity_id == Cashflow.flow_no,
        AuditLog.action == "PROOF_NOTIFY",
    )).where(
        Cashflow.flow_no == Notification.entity_id, Cashflow.deleted_at.is_(None),
        AuditLog.after_json["notification_id"].as_integer() == Notification.id,
        AuditLog.after_json["amount"].as_string() == cast(Cashflow.amount, String),
        cast(AuditLog.after_json["attachment_ids"], JSONB) == func.coalesce(files, cast([], JSONB)),
    ).exists()
    proof = and_(Notification.notification_type == "PROOF_NOTIFY", Notification.entity_type == "cashflow", current_proof)
    other = Notification.notification_type.notin_(("PROOF_NOTIFY", "PROOF_CLOSED", DEPOSIT_OUTSTANDING, INSTALLMENT_DUE, INSTALLMENT_FOLLOWUP, INSTALLMENT_MISSED, INVENTORY_AGING, INSTALLMENT_OVERDUE, *profit_types))
    order_scope = owner_scope_filter(Order.owner_id, user, session)
    visible_orders = select(Order.order_no)
    if order_scope is not None:
        visible_orders = visible_orders.where(order_scope)
    cutoff = (config if config is not None else read_reminder_config(session))["profit_start_date"]
    pending_orders = visible_orders
    if cutoff is not None:
        allocation_day = allocation_date_expression()
        pending_orders = pending_orders.where(or_(allocation_day.is_(None), allocation_day >= cutoff))
    profit_visible = and_(
        Notification.notification_type.in_(profit_types), Notification.entity_type == "order",
        Notification.entity_id.in_(visible_orders),
        or_(Notification.notification_type != PROFIT_PENDING,
            Notification.entity_id.in_(pending_orders) if user.can_view_order_allocation() else False),
    ) if user.has(PERM_NOTIFICATION_PROFIT) and user.has_any((PERM_ORDER_READ, PERM_REPORT_READ)) else False
    if not user.has_any((PERM_INVENTORY_READ, PERM_INSTALLMENT_READ, PERM_DEPOSIT_READ, "deposit.read.studio")):
        return or_(other, proof, profit_visible)
    from app.business.inventory.visibility import account_visibility_filter
    visible_accounts = select(cast(Account.id, String))
    account_scope = account_visibility_filter(session, user)
    if account_scope is not None:
        visible_accounts = visible_accounts.where(account_scope)
    visible_schedules = select(cast(InstallmentSchedule.id, String)).join(
        Installment, Installment.id == InstallmentSchedule.installment_id,
    ).join(Order, Order.id == Installment.order_id)
    if order_scope is not None:
        visible_schedules = visible_schedules.where(order_scope)
    deposits = visible_deposits(user).with_only_columns(cast(Deposit.id, String))
    return or_(other, proof, profit_visible,
        and_(Notification.notification_type == DEPOSIT_OUTSTANDING, Notification.entity_type == "deposit", Notification.entity_id.in_(deposits)),
        and_(user.has(PERM_INVENTORY_READ), Notification.notification_type == INVENTORY_AGING, Notification.entity_type == "account", Notification.entity_id.in_(visible_accounts)),
        and_(user.has(PERM_INSTALLMENT_READ), Notification.notification_type == INSTALLMENT_MISSED,
             Notification.entity_type == "installment_followup",
             Notification.entity_id.in_(visible_promises(session, user).with_only_columns(cast(AuditLog.id, String)))),
        and_(user.has(PERM_INSTALLMENT_READ), Notification.notification_type == INSTALLMENT_FOLLOWUP,
             Notification.entity_type == "installment_followup",
             Notification.entity_id.in_(active_followups(session, user).with_only_columns(cast(AuditLog.id, String)))),
        and_(user.has(PERM_INSTALLMENT_READ), Notification.notification_type.in_((INSTALLMENT_OVERDUE, INSTALLMENT_DUE)), Notification.entity_type == "installment_schedule", Notification.entity_id.in_(visible_schedules)),
    )


def _notification_query(recipient_user_id: int, *, category: str):
    stmt = select(Notification).where(Notification.recipient_user_id == recipient_user_id)
    if category == "sale":
        stmt = stmt.where(Notification.notification_type.in_([PROFIT_PENDING, PROFIT_ALLOCATED, PROFIT_REMOVED]))
    elif category == "inventory":
        stmt = stmt.where(Notification.notification_type == INVENTORY_AGING)
    elif category == "funds":
        stmt = stmt.where(Notification.notification_type.in_((DEPOSIT_OUTSTANDING, "PROOF_NOTIFY")))
    elif category == "deposit":
        stmt = stmt.where(Notification.notification_type == DEPOSIT_OUTSTANDING)
    elif category == "contract":
        stmt = stmt.where(Notification.notification_type.in_((INSTALLMENT_OVERDUE, INSTALLMENT_DUE, INSTALLMENT_FOLLOWUP, INSTALLMENT_MISSED)))
    return stmt


def read_position(session: Session, *, user: CurrentUser, category: str, notification_id: int) -> tuple[datetime | None, int | None]:
    base = _notification_query(user.id, category=category).where(visibility_filter(session, user))
    item = session.scalar(base.where(Notification.id == notification_id))
    if item is None or item.read_at is None:
        return None, None
    older = or_(Notification.created_at < item.created_at, and_(Notification.created_at == item.created_at, Notification.id < item.id))
    next_id = session.scalar(base.with_only_columns(Notification.id).where(Notification.read_at.is_not(None), older).order_by(Notification.created_at.desc(), Notification.id.desc()).limit(1))
    return item.read_at, next_id


def _latest_phases(session: Session, base, config: dict[str, Any]):
    categories = {
        "profit_pending": (PROFIT_PENDING,),
        "profit_allocated": (),
        "profit_modified": (PROFIT_REMOVED,),
        "inventory": (INVENTORY_AGING,),
        "overdue": (INSTALLMENT_OVERDUE, INSTALLMENT_MISSED),
        "due": (INSTALLMENT_DUE, INSTALLMENT_FOLLOWUP),
        "deposit": (DEPOSIT_OUTSTANDING,),
    }
    ordinary_pins = []
    for group, types in categories.items():
        if not config[f"{group}_latest_visible"]:
            base = base.where(Notification.notification_type.notin_(types))
        elif config[f"{group}_latest_pinned"]:
            ordinary_pins.extend(kind for kind in types if kind != PROFIT_PENDING)

    pending_pin = None
    if config["profit_pending_latest_visible"] and config["profit_pending_latest_pinned"]:
        reminders = base.where(Notification.notification_type == PROFIT_PENDING, Notification.entity_type == "order")
        candidates = select(Order).where(Order.order_no.in_(reminders.with_only_columns(Notification.entity_id)))
        pending = matching_allocation_orders(session, candidates, "pending", reminder_config=config)
        # 再售可能给同一人创建多条提醒，同一订单只把最新的一条作为待办置顶。
        if pending:
            latest_ids = reminders.where(Notification.entity_id.in_([order.order_no for order in pending])).with_only_columns(
                func.max(Notification.id)
            ).group_by(Notification.entity_id).correlate(None)
            pending_pin = Notification.id.in_(latest_ids)

    allocated = and_(Notification.notification_type == PROFIT_ALLOCATED, Notification.title != "订单分润已修改")
    modified = and_(Notification.notification_type == PROFIT_ALLOCATED, Notification.title == "订单分润已修改")
    for group, condition in (("profit_allocated", allocated), ("profit_modified", modified)):
        if not config[f"{group}_latest_visible"]:
            base = base.where(~condition)
    unread = Notification.read_at.is_(None)
    pinned = or_(Notification.notification_type.in_(ordinary_pins),
                 allocated if config["profit_allocated_latest_pinned"] else false(),
                 modified if config["profit_modified_latest_pinned"] else false())
    has_pins = ordinary_pins or config["profit_allocated_latest_pinned"] or config["profit_modified_latest_pinned"]
    ordinary = and_(or_(unread, Notification.notification_type == "PROOF_NOTIFY"), ~pinned)
    if pending_pin is not None:
        ordinary = and_(ordinary, ~pending_pin)
    return base, {"pending": pending_pin, "pinned": and_(unread, pinned) if has_pins else None,
                  "unread": ordinary}


def inbox_page(session: Session, *, recipient_user_id: int, category: str, cursor: str | None, limit: int, user: CurrentUser | None = None) -> tuple[list[NotificationOut], str | None]:
    """按分页开始时的已读状态排序，期间状态变化不造成漏项或重复。"""
    snapshot = datetime.now()
    phase = "pending" if category == "latest" else "unread"
    before_time = None
    before_id = None
    if cursor:
        try:
            payload = json.loads(base64.urlsafe_b64decode(cursor.encode()).decode())
            if payload["category"] != category or payload["phase"] not in (("pending", "pinned", "unread") if category == "latest" else ("unread", "read")):
                raise ValueError()
            snapshot = datetime.fromisoformat(payload["snapshot"])
            before_time = datetime.fromisoformat(payload["time"])
            before_id = int(payload["id"])
            phase = payload["phase"]
            if snapshot.tzinfo or before_time.tzinfo or before_id < 1:
                raise ValueError()
        except (ValueError, KeyError, TypeError, UnicodeError, json.JSONDecodeError) as exc:
            raise Validation("通知分页游标无效") from exc
    base = _notification_query(recipient_user_id, category=category)
    config = read_reminder_config(session) if category == "latest" else None
    if user is not None:
        base = base.where(visibility_filter(session, user, config=config))
    if config is not None:
        base, phases = _latest_phases(session, base, config)
    else:
        phases = {"unread": or_(Notification.read_at.is_(None), Notification.read_at > snapshot),
                  "read": Notification.read_at <= snapshot}
    rows = []
    # 首页一次读取全部可见分组。未置顶的已读消息仍按原来的筛选规则排除。
    groups = [(key, condition) for key, condition in phases.items() if condition is not None]
    combined = category == "latest" and user is not None and not cursor
    if combined:
        priority = case(*[(condition, rank) for rank, (_, condition) in enumerate(groups)], else_=len(groups))
        stmt = base.where(or_(*(condition for _, condition in groups))).add_columns(priority)
        stmt = stmt.order_by(priority, Notification.created_at.desc(), Notification.id.desc()).limit(limit + 1)
        rows.extend((groups[rank][0], item) for item, rank in session.execute(stmt))
    for current in ([] if combined else list(phases)[list(phases).index(phase):]):
        if phases[current] is None:
            continue
        stmt = base.where(phases[current])
        if before_time is not None and current == phase:
            stmt = stmt.where(or_(Notification.created_at < before_time, and_(Notification.created_at == before_time, Notification.id < before_id)))
        page = session.scalars(stmt.order_by(Notification.created_at.desc(), Notification.id.desc()).limit(limit + 1 - len(rows)))
        rows.extend((current, item) for item in page)
        if len(rows) > limit:
            break
    items = [NotificationOut.model_validate(item).model_copy(update={
        "is_pinned": group in ("pending", "pinned"), "message": inbox_message(item),
    }) for group, item in rows[:limit]]
    mask_inventory_costs(session, user, items)
    proofs = [item for item in items if item.notification_type == "PROOF_NOTIFY"]
    if proofs and user is not None and user.has("order.read") and user.has("order.update"):
        orders = select(Cashflow.flow_no, Order.id, Order.account_id).join(Order, Order.id == Cashflow.order_id).where(
            Cashflow.flow_no.in_([item.entity_id for item in proofs]), Order.account_id.is_not(None),
        )
        scope = owner_scope_filter(Order.owner_id, user, session)
        if scope is not None:
            orders = orders.where(scope)
        order_ids = {number: (order, account) for number, order, account in session.execute(orders)}
        for item in proofs:
            item.proof_order_id, item.proof_account_id = order_ids.get(item.entity_id, (None, None))
    if len(rows) <= limit:
        return items, None
    last_phase, last = rows[limit - 1]
    data = {"category": category, "phase": last_phase, "time": last.created_at.isoformat(), "id": last.id, "snapshot": snapshot.isoformat()}
    return items, base64.urlsafe_b64encode(json.dumps(data).encode()).decode()
