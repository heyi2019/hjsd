"""合约催收跟进沿用客户需求的追加式历史，每人最新一条决定本人的下次提醒。"""
from sqlalchemy import String, cast, func, select

from app.domain.foundation import AuditLog
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES
from app.shared.scope import owner_scope_filter

ACTION = "INSTALLMENT_FOLLOWUP"
ENTITY = "installment_followup"


def records():
    return select(AuditLog).where(AuditLog.entity_type == ENTITY, AuditLog.action == ACTION)


def active_followups(db, user):
    latest = (records().where(AuditLog.after_json["user_id"].as_integer() == user.id)
              .with_only_columns(func.max(AuditLog.id)).group_by(AuditLog.entity_id))
    stmt = (
        select(AuditLog, Installment.inst_no)
        .join(Installment, cast(Installment.id, String) == AuditLog.entity_id)
        .join(Order, Order.id == Installment.order_id)
        .where(AuditLog.id.in_(latest), Installment.status.in_(FOLLOWUP_STATUSES),
               select(InstallmentSchedule.id).where(
                   InstallmentSchedule.installment_id == Installment.id,
                   InstallmentSchedule.received_amount + InstallmentSchedule.waived_amount < InstallmentSchedule.due_amount,
               ).exists(),
               AuditLog.after_json["user_id"].as_integer() == user.id,
               AuditLog.after_json["next_at"].as_string().is_not(None))
    )
    scope = owner_scope_filter(Order.owner_id, user, db)
    return stmt.where(scope) if scope is not None else stmt
