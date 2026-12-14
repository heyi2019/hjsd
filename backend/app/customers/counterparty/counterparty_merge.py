"""合作方合并：保留来源档案，仅迁移订单角色和押金归属。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ErrorCode, Validation
from app.core.input_validation import required_text
from app.customers.counterparty.counterparties import get_counterparty
from app.domain.enums import AuditAction, CounterpartyStatus
from app.domain.parties import Counterparty, OrderCounterpartyRole
from app.domain.trade_models.deposit_rebate import Deposit
from app.shared.audit import record_audit


def merge_counterparties(
    session: Session, source_id: int, target_id: int, *, reason: str, actor: str,
) -> Counterparty:
    reason = required_text(reason, field="reason", message="合作方合并必须填写原因")
    if source_id == target_id:
        raise Validation("不能合并到自身", code=ErrorCode.MERGE_TARGET_INVALID)
    # 顺序锁定双方，与订单、押金选择合作方时的共享锁互斥。
    parties = {key: get_counterparty(session, key, for_update=True) for key in sorted((source_id, target_id))}
    source, target = parties[source_id], parties[target_id]
    if source.status == CounterpartyStatus.MERGED.value:
        raise Validation("来源合作方已合并", code=ErrorCode.MERGE_TARGET_INVALID)
    if target.status != CounterpartyStatus.ACTIVE.value:
        raise Validation("目标合作方必须为正常状态", code=ErrorCode.MERGE_TARGET_INVALID)
    if source.type != target.type:
        raise Validation("只允许合并相同类型的合作方", code=ErrorCode.MERGE_TARGET_INVALID)

    roles = session.scalars(select(OrderCounterpartyRole).where(
        OrderCounterpartyRole.counterparty_id == source_id
    ).order_by(OrderCounterpartyRole.id).with_for_update().execution_options(populate_existing=True)).all()
    existing = set(session.execute(select(OrderCounterpartyRole.order_id, OrderCounterpartyRole.role).where(
        OrderCounterpartyRole.counterparty_id == target_id,
        OrderCounterpartyRole.order_id.in_({row.order_id for row in roles}),
    ).with_for_update()).all()) if roles else set()
    before_roles = [{"id": row.id, "order_id": row.order_id, "role": row.role} for row in roles]
    duplicates = 0
    for row in roles:
        if (row.order_id, row.role) in existing:
            session.delete(row)
            duplicates += 1
        else:
            row.counterparty_id = target_id

    deposits = session.scalars(select(Deposit).where(Deposit.counterparty_id == source_id)
                               .order_by(Deposit.id).with_for_update().execution_options(populate_existing=True)).all()
    for deposit in deposits:
        deposit.counterparty_id = target_id
        deposit.updated_by = actor

    before = {"status": source.status, "roles": before_roles, "deposit_ids": [row.id for row in deposits]}
    source.status = CounterpartyStatus.MERGED.value
    source.merged_into_id = target_id
    source.updated_by = actor
    session.flush()
    record_audit(
        session, action=AuditAction.COUNTERPARTY_MERGE, entity_type="counterparty",
        entity_id=source.counterparty_no, actor=actor, reason=reason, before=before,
        after={"status": source.status, "target_counterparty_id": target_id,
               "target_counterparty_no": target.counterparty_no, "migrated_roles": len(roles) - duplicates,
               "deduplicated_roles": duplicates, "migrated_deposits": len(deposits)},
    )
    return target
