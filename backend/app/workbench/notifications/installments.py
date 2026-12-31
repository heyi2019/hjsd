"""为当前用户生成可见分期合约的到期和逾期提醒。"""
from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import String, and_, cast, exists, func, or_, select
from sqlalchemy.orm import Session, aliased

from app.business.installments.collections.promises import missed_promises, visible_promises
from app.business.installments.collections.followups import active_followups
from app.core.time import now_second
from app.domain.foundation import AuditLog
from app.core.money import to_money
from app.core.security import CurrentUser, PERM_INSTALLMENT_READ
from app.domain.enums import AuditAction, InstallmentContractType, InstallmentStatus
from app.domain.notifications import Notification
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES, period_is_overdue
from app.shared.notification_rules import accepts, rule_for, still_notified
from app.shared.orders.order_filters import latest_sale_operator_matches
from app.shared.scope import owner_scope_filter
from app.shared.orders.installment_amounts import display_period, period_balance, period_unpaid
from app.workbench.notifications.service import INSTALLMENT_DUE, INSTALLMENT_OVERDUE, INSTALLMENT_FOLLOWUP, INSTALLMENT_MISSED, mark_read_batch
from ._writes import ReminderSync, add_numbered_notifications


def sync_overdue_installment_notifications_for_user(
    db: Session, user: CurrentUser, *, as_of: date | None = None, sync: ReminderSync | None = None,
) -> tuple[int, int, int]:
    """返回新增、自动已读和金额更新的提醒数，供工作台决定是否刷新。"""
    if not user.has(PERM_INSTALLMENT_READ):
        return 0, 0, 0

    # 与同用户同步和已读操作串行，允许通知外键的 KEY SHARE 锁。
    config = (sync or ReminderSync()).rules(db, user.id)
    now = now_second()
    today = as_of or now.date()
    follow = rule_for(config, "followup")
    notified = exists(select(Notification.id).where(
        still_notified(follow),
        Notification.recipient_user_id == user.id, Notification.notification_type == INSTALLMENT_FOLLOWUP,
        Notification.entity_id == cast(AuditLog.id, String),
    ))
    scheduled = active_followups(db, user).where(
        AuditLog.after_json["next_at"].as_string() <= now.isoformat(), ~notified,
    )
    followups = [(str(row.id), f"合约 {number} · 跟进时间 {row.after_json['next_at'][:16].replace('T', ' ')}")
                 for row, number in db.execute(scheduled)] if follow.get("enabled", True) and accepts(follow, user) else []
    created = add_numbered_notifications(db, user_id=user.id, notification_type=INSTALLMENT_FOLLOWUP,
                                         title="催收跟进提醒", entity_type="installment_followup", records=followups) if followups else 0
    missed_created, resolved, updated = _sync_missed(db, user, today, rule_for(config, "missed"))
    created += missed_created
    windows: list[int | None] = [None] if config["overdue_installments_enabled"] else []
    if config["installment_due_days"] is not None:
        windows.append(config["installment_due_days"])
    for lead in windows:
        rule = rule_for(config, "overdue" if lead is None else "due")
        if not rule.get("enabled", True) or not accepts(rule, user):
            continue
        owner_only = config["installment_owner_only"] or rule.get("audience") == "owner"
        added, reopened = _sync_periods(db, user, owner_only, today, lead, rule)
        created += added
        updated += reopened
    resolved += _resolve_obsolete_periods(db, user)
    return created, resolved, updated + _refresh_period_amounts(db, user)


def _sync_missed(db: Session, user: CurrentUser, today: date, rule) -> tuple[int, int, int]:
    missed = missed_promises(db, user, today)
    pending = {
        str(row.id): f"合约 {item.inst_no} · 承诺日 {row.after_json['promised_on']} · 尚欠 {state['remaining']}"
        for row, item, state in missed
    }
    existing = db.scalars(select(Notification).where(
        Notification.recipient_user_id == user.id, Notification.notification_type == INSTALLMENT_MISSED,
        Notification.entity_id.in_(visible_promises(db, user).with_only_columns(cast(AuditLog.id, String))),
    )).all()
    resolved = [item.id for item in existing if item.read_at is None and item.entity_id not in pending]
    if resolved:
        mark_read_batch(db, resolved, recipient_user_id=user.id, actor="system")
    if not rule.get("enabled", True) or not accepts(rule, user):
        return 0, len(resolved), 0
    cutoff = now_second() - timedelta(days=rule["repeat"]) if rule.get("repeat") else None
    latest = {item.entity_id: item for item in sorted(existing, key=lambda item: item.id)}
    sent = {key for key, item in latest.items() if not cutoff or item.read_at is None
            or item.updated_by == "system" or item.read_at > cutoff}
    updated = 0
    for notice in latest.values():
        if notice.entity_id not in pending:
            continue
        if notice.read_at is None:
            updated += _refresh_message(notice, pending[notice.entity_id])
        elif notice.updated_by == "system":
            # 历史冲销纠正履约状态后，恢复系统自动关闭的原提醒，保留人工已读。
            notice.read_at = None
            _refresh_message(notice, pending[notice.entity_id])
            updated += 1
    records = [(key, message) for key, message in pending.items() if key not in sent]
    created = add_numbered_notifications(db, user_id=user.id, notification_type=INSTALLMENT_MISSED,
                                      title="承诺还款失约提醒", entity_type="installment_followup",
                                      records=records) if records else 0
    return created, len(resolved), updated


def _refresh_message(notice: Notification, message: str) -> int:
    if notice.message == message:
        return 0
    notice.message = message
    notice.updated_by = "system"
    return 1


def _same_due_date(notice=Notification):
    # 兼容既有通知的到期日快照，保留 entity_id 供权限过滤和已还自动已读使用。
    return func.strpos(notice.message, " · 到期日 " + func.to_char(InstallmentSchedule.due_on, "YYYY-MM-DD") + " · ") > 0


def _resolve_obsolete_periods(db: Session, user: CurrentUser) -> int:
    # 只有同一接收人、同一期、同一到期日已经生成逾期提醒，才替代到期提醒。
    overdue = aliased(Notification)
    superseded = (Notification.notification_type == INSTALLMENT_DUE) & exists(
        select(overdue.id).where(
            overdue.recipient_user_id == Notification.recipient_user_id,
            overdue.notification_type == INSTALLMENT_OVERDUE,
            overdue.entity_type == Notification.entity_type,
            overdue.entity_id == Notification.entity_id,
            _same_due_date(overdue),
        ).correlate(Notification, InstallmentSchedule)
    )
    # 工作台可能在追偿收齐、确认结清和交付后才同步。普通结清仍按自动已读设置处理。
    was_defaulted = exists(select(AuditLog.id).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id == Installment.inst_no,
        AuditLog.action == AuditAction.INSTALLMENT_DEFAULT.value,
    ))
    recovered = (Installment.status == InstallmentStatus.DEFAULTED.value) | (
        Installment.status.in_((InstallmentStatus.SETTLED.value, InstallmentStatus.DELIVERED.value)) & was_defaulted
    )
    stmt = (
        select(Notification.id)
        .join(InstallmentSchedule, Notification.entity_id == cast(InstallmentSchedule.id, String))
        .join(Installment, Installment.id == InstallmentSchedule.installment_id)
        .join(Order, Order.id == Installment.order_id)
        .where(
            Notification.recipient_user_id == user.id,
            Notification.read_at.is_(None),
            Notification.notification_type.in_((INSTALLMENT_DUE, INSTALLMENT_OVERDUE)),
            Notification.entity_type == "installment_schedule",
            Installment.status.in_((InstallmentStatus.CANCELLED.value, InstallmentStatus.CLOSED.value))
            | superseded
            | (recovered & ~period_unpaid(InstallmentSchedule))
            | (Notification.message.contains(" · 到期日 ") & ~_same_due_date()),
        )
    )
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    ids = list(db.scalars(stmt))
    return len(mark_read_batch(db, ids, recipient_user_id=user.id, actor="system")) if ids else 0


def _period_message(schedule: InstallmentSchedule, inst_no: str, order_no: str, down_payment) -> str:
    remaining = to_money(period_balance(schedule))
    return (f"订单 {order_no} · 合约 {inst_no} · 第 {display_period(schedule.period_no, down_payment)} 期"
            f" · 到期日 {schedule.due_on} · 待还 {remaining}")


def _refresh_period_amounts(db: Session, user: CurrentUser) -> int:
    stmt = (
        select(Notification, InstallmentSchedule, Installment.inst_no, Order.order_no, Installment.down_payment)
        .join(InstallmentSchedule, Notification.entity_id == cast(InstallmentSchedule.id, String))
        .join(Installment, Installment.id == InstallmentSchedule.installment_id)
        .join(Order, Order.id == Installment.order_id)
        .where(
            Notification.recipient_user_id == user.id, Notification.read_at.is_(None),
            Notification.notification_type.in_((INSTALLMENT_DUE, INSTALLMENT_OVERDUE)),
            Notification.entity_type == "installment_schedule", _same_due_date(),
            Installment.status.not_in((InstallmentStatus.CANCELLED.value, InstallmentStatus.CLOSED.value)),
        )
    )
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    return sum(_refresh_message(notice, _period_message(schedule, inst_no, order_no, down_payment))
               for notice, schedule, inst_no, order_no, down_payment in db.execute(stmt))


def _sync_periods(db: Session, user: CurrentUser, owner_only: bool, today: date, lead: int | None, rule) -> tuple[int, int]:
    kind = INSTALLMENT_OVERDUE if lead is None else INSTALLMENT_DUE
    timing = period_is_overdue(InstallmentSchedule, today) if lead is None else (
        InstallmentSchedule.due_on.between(today, today + timedelta(days=lead))
        & period_unpaid(InstallmentSchedule)
    )
    matching_period = and_(
        Notification.recipient_user_id == user.id,
        Notification.notification_type == kind,
        Notification.entity_type == "installment_schedule",
        Notification.entity_id == cast(InstallmentSchedule.id, String),
        _same_due_date(),
    )
    if rule.get("repeat"):
        # 同一期可能有多条已读历史。仅以最新通知判定再次提醒和自动恢复。
        previous = aliased(Notification)
        last = select(func.max(previous.id)).where(
            previous.recipient_user_id == user.id, previous.notification_type == kind,
            previous.entity_type == "installment_schedule",
            previous.entity_id == cast(InstallmentSchedule.id, String), _same_due_date(previous),
        ).correlate(InstallmentSchedule).scalar_subquery()
        matching_period = and_(matching_period, Notification.id == last, or_(
            Notification.updated_by == "system", still_notified(rule)))
    stmt = (
        select(InstallmentSchedule, Installment.inst_no, Order.order_no, Installment.down_payment, Notification)
        .select_from(InstallmentSchedule)
        .join(Installment, Installment.id == InstallmentSchedule.installment_id)
        .join(Order, Order.id == Installment.order_id)
        .outerjoin(Notification, matching_period)
        .where(
            Installment.contract_type == InstallmentContractType.STOCK_SALE.value,
            Installment.status.in_(FOLLOWUP_STATUSES),
            timing,
            or_(Notification.id.is_(None), and_(Notification.read_at.is_not(None), Notification.updated_by == "system")),
        )
        .order_by(InstallmentSchedule.id)
    )
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    if owner_only:
        stmt = stmt.where(Order.owner_id == user.id)
    if rule.get("audience") == "operator":
        stmt = stmt.where(latest_sale_operator_matches([user.id]))
    records = []
    reopened = 0
    for schedule, inst_no, order_no, down_payment, notice in db.execute(stmt):
        message = _period_message(schedule, inst_no, order_no, down_payment)
        if notice is None:
            records.append((str(schedule.id), message))
        else:
            # 更正后重新欠款，仅恢复同一期、同一到期日且仍在当前提醒窗口的自动已读消息。
            notice.read_at = None
            _refresh_message(notice, message)
            reopened += 1
    added = add_numbered_notifications(db, user_id=user.id, notification_type=kind,
                                       title="分期逾期提醒" if lead is None else "分期到期提醒",
                                       entity_type="installment_schedule", records=records)
    return added, reopened
