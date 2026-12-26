"""合作方合并：保留来源档案，仅迁移订单角色和押金归属。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ErrorCode, Validation
from app.core.input_validation import required_text
from app.core.write_revision import check_revision
from app.customers.counterparty.counterparty_output import to_counterparty_out
from app.customers.counterparty.counterparty_schemas import CounterpartyOut
from app.customers.counterparty.counterparties import get_counterparty
from app.customers.shared.merge_locks import lock_merge_roles, lock_merge_rows
from app.domain.enums import AuditAction, CounterpartyStatus
from app.domain.parties import Counterparty, OrderCounterpartyRole
from app.domain.trade_models.deposit_rebate import Deposit
from app.shared.audit import record_audit


def merge_counterparties(
    session: Session, source_id: int, target_id: int, *, reason: str, actor: str,
    expected_revisions: tuple[str, str] | None = None,
) -> Counterparty:
    reason = required_text(reason, field="reason", message="合作方合并必须填写原因")
    if source_id == target_id:
        raise Validation("不能合并到自身", code=ErrorCode.MERGE_TARGET_INVALID)
    # 顺序锁定双方，与订单、押金选择合作方时的共享锁互斥。
    parties = {key: get_counterparty(session, key, for_update=True) for key in sorted((source_id, target_id))}
    source, target = parties[source_id], parties[target_id]
    if expected_revisions is not None:
        for item, expected, label in zip((source, target), expected_revisions, ("来源合作方资料", "目标合作方资料"), strict=True):
            check_revision(expected, CounterpartyOut.model_validate(to_counterparty_out(item)).revision, label)
    if source.status == CounterpartyStatus.DISABLED.value:
        raise Validation("已拉黑合作方不可合并，请先解除拉黑", code=ErrorCode.MERGE_TARGET_INVALID)
    if source.status == CounterpartyStatus.MERGED.value:
        raise Validation("来源合作方已合并", code=ErrorCode.MERGE_TARGET_INVALID)
    if target.status != CounterpartyStatus.ACTIVE.value:
        raise Validation("目标合作方必须为正常状态", code=ErrorCode.MERGE_TARGET_INVALID)
    if source.type != target.type:
        raise Validation("只允许合并相同类型的合作方", code=ErrorCode.MERGE_TARGET_INVALID)

    deposits = lock_merge_rows(
        session, select(Deposit).where(Deposit.counterparty_id == source_id).order_by(Deposit.id), "押金",
    )
    roles, existing = lock_merge_roles(session, OrderCounterpartyRole, source_id, target_id)
    before_roles = [{"id": row.id, "order_id": row.order_id, "role": row.role} for row in roles]
    duplicates = 0
    for row in roles:
        if (row.order_id, row.role) in existing:
            session.delete(row)
            duplicates += 1
        else:
            row.counterparty_id = target_id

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
