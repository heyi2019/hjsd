"""分期更正收款后，撤出已失效的结清动作，保留原经办人和发生日期。"""
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.domain.foundation import AuditLog, BusinessOperationOperator
from app.domain.trade_models.installment import Installment
from app.shared.audit import record_audit

_REOPEN_STATUSES = ("PENDING", "ACTIVE", "OVERDUE", "DEFAULTED")


def is_settlement_reopen(log: AuditLog) -> bool:
    """列表和订单详情直接复用已批量载入的审计，兼容旧版未归档的操作。"""
    return (log.entity_type == "installment" and log.action == "ORDER_UPDATE"
            and (log.before_json or {}).get("status") == "SETTLED"
            and (log.after_json or {}).get("status") in _REOPEN_STATUSES)


def last_reopened_id(db: Session, inst_no: str) -> int:
    """按审计顺序区分结清轮次，不能按可补录或可更正的业务日排序。"""
    return db.scalar(select(func.max(AuditLog.id)).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id == inst_no,
        AuditLog.action == "ORDER_UPDATE", AuditLog.before_json["status"].as_string() == "SETTLED",
        AuditLog.after_json["status"].as_string().in_(_REOPEN_STATUSES),
    )) or 0


def settlement_superseded(db: Session, inst_no: str, operation_key: str) -> bool:
    """历史更正只重开状态、未归档操作人时，旧动作不得约束后续收款。"""
    reopened = last_reopened_id(db, inst_no)
    if not reopened:
        return False
    kind = AuditLog.after_json["action"].as_string()
    return db.scalar(select(AuditLog.id).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id == inst_no,
        AuditLog.action == "INSTALLMENT_EARLY_SETTLE", AuditLog.id > reopened,
        kind == "CONFIRM_RECOVERY" if operation_key == "CONFIRM_RECOVERY" else kind.is_distinct_from("CONFIRM_RECOVERY"),
    ).limit(1)) is None


def retire_settlement_actions(session: Session, item: Installment, actor: str) -> bool:
    """调用者已锁定合约并确认重开。返回是否应恢复违约追偿。"""
    operations = session.scalars(select(BusinessOperationOperator).where(
        BusinessOperationOperator.entity_type == "installment",
        BusinessOperationOperator.entity_id == item.inst_no,
        BusinessOperationOperator.operation_key.in_(("DEFAULT", "SETTLE", "CONFIRM_RECOVERY")),
    ).with_for_update().execution_options(populate_existing=True)).all()
    defaulted = any(op.operation_key in {"DEFAULT", "CONFIRM_RECOVERY"} for op in operations)
    latest = {}
    for log_id, action, kind in session.execute(select(
        AuditLog.id, AuditLog.action, AuditLog.after_json["action"].as_string(),
    ).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id == item.inst_no,
        AuditLog.action.in_(("INSTALLMENT_EARLY_SETTLE", "INSTALLMENT_DEFAULT")),
    ).order_by(AuditLog.id)):
        if action == "INSTALLMENT_DEFAULT" or kind == "CONFIRM_RECOVERY":
            defaulted = True
        if action == "INSTALLMENT_EARLY_SETTLE":
            latest["CONFIRM_RECOVERY" if kind == "CONFIRM_RECOVERY" else "SETTLE"] = log_id
    for op in operations:
        if op.operation_key == "DEFAULT":
            continue
        key = op.operation_key
        # 旧数据缺少审计时用负的动作编号，避免与其他审计编号碰撞。
        op.operation_key = f"{key}:history:{latest.get(key, -op.id)}"
        op.updated_by = actor
        record_audit(session, action="ORDER_UPDATE", entity_type="installment_operation_operators",
                     entity_id=item.inst_no, actor=actor, before={"operation_key": key},
                     after={"operation_key": op.operation_key}, reason="更正分期实收后原结清动作失效")
    return defaulted
