"""修复仅存在一侧流水的内部划转。"""
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import AccountingAttribute, AuditAction, CashflowSourceType, Direction, ReconciliationStatus
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.finance.overview.calibrations import COUNTED_TRANSFER_REPAIR
from app.finance._common import _text
from app.settings.field_definitions.pools import assert_pool_usable
from app.shared.audit import record_audit
from app.shared.numbering import allocate_flow_no
from app.shared.operation_operators import upsert_operation_operators


def repair_transfer(
    session: Session,
    transfer_id: str,
    *,
    counterpart_pool_id: int,
    included_in_count: bool | None = None,
    actor: str,
    reason: str,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
) -> dict[str, Any]:
    """只为单边内部划转补齐缺失的一边，禁止把异常静默当成正常新划转。"""
    text_reason = _text(
        reason,
        field="reason",
        message="划转修复必须填写原因",
        type_message="划转修复必须填写原因",
    )
    transfer = _text(
        transfer_id,
        field="transfer_id",
        message="transfer_id 不能为空",
        type_message="transfer_id 必须为文本",
    )
    if transfer != transfer_id:
        raise Validation("划转编号首尾含空白，请人工核对，不能自动补录", details={"field": "transfer_id"})
    transfer_rows = select(Cashflow).where(
        Cashflow.source_type == CashflowSourceType.TRANSFER.value,
        Cashflow.source_id == transfer,
    ).order_by(Cashflow.id)
    # 锁住稳定的首条流水；等待后必须重新查询，才能看到其他事务刚补入的对端。
    if session.scalars(transfer_rows.limit(1).with_for_update()).first() is None:
        raise NotFound(f"划转 {transfer} 不存在", details={"transfer_id": transfer})
    rows = list(session.scalars(transfer_rows).all())
    if any(row.deleted_at is not None for row in rows):
        raise Validation("划转含已删除流水，请人工核查，不可补录", details={"transfer_id": transfer})
    if len(rows) == 2:
        raise Validation("该划转已完整，不能重复修复", details={"transfer_id": transfer})
    if len(rows) != 1:
        raise Validation("该划转不是单边记录，不能自动修复", details={"transfer_id": transfer})
    source = rows[0]
    if user is not None and (
        not user.can_see_pool(source.pool_id) or not user.can_see_pool(counterpart_pool_id)
    ):
        raise NotFound("资金账户不存在", details={"pool_id": counterpart_pool_id})
    target = assert_pool_usable(session, counterpart_pool_id)
    if target.id == source.pool_id:
        raise Validation("修复对端资金账户不能与原资金账户相同")
    if source.direction == Direction.OUT.value:
        direction = Direction.IN.value
    elif source.direction == Direction.IN.value:
        direction = Direction.OUT.value
    else:
        raise Validation("单边划转方向无效", details={"transfer_id": transfer})
    # 与同账户当日登记、转校准串行，普通差异也可能按原时点转为校准。
    session.execute(select(Pool.id).where(Pool.id == target.id).with_for_update())
    count = session.execute(select(
        Reconciliation.id, Reconciliation.adjust_balance, Reconciliation.unmatched_flow_ids,
    ).where(
        Reconciliation.pool_id == target.id,
        Reconciliation.reconciled_on == source.occurred_on,
        Reconciliation.calibration_flow_ids.is_not(None),
        or_(Reconciliation.adjust_balance.is_(True), Reconciliation.status == ReconciliationStatus.OPEN.value),
    )).first()
    requires_choice = count is not None and not count.unmatched_flow_ids
    if requires_choice and included_in_count is None:
        raise Validation("对方账户当日已有实盘，请核对这笔划转是否已计入实盘余额",
                         details={"field": "included_in_count", "calibrated": count.adjust_balance})
    if not requires_choice and included_in_count is not None:
        raise Validation("对方账户的对账状态已变化，请重新打开补录")
    flow = Cashflow(
        entry_source=COUNTED_TRANSFER_REPAIR if included_in_count else "TRANSFER_REPAIR",
        flow_no=allocate_flow_no(session, direction),
        pool_id=target.id,
        occurred_on=source.occurred_on,
        accounting_attribute=AccountingAttribute.INTERNAL_TRANSFER.value,
        category="TRANSFER",
        direction=direction,
        amount=to_money(source.amount),
        source_type=CashflowSourceType.TRANSFER.value,
        source_id=transfer,
        reviewed_by=source.reviewed_by,
        reviewed_at=source.reviewed_at,
        created_by=actor,
        updated_by=actor,
    )
    session.add(flow)
    session.flush()
    record_audit(
        session,
        action=AuditAction.TRANSFER_REPAIR,
        entity_type="transfer",
        entity_id=transfer,
        actor=actor,
        after={
            "source_flow_id": source.id,
            "repaired_flow_id": flow.id,
            "reconciliation_id": count.id if requires_choice else None,
            "included_in_count": included_in_count,
            "counterpart_pool_id": target.id,
            "amount": str(flow.amount),
        },
        reason=text_reason,
    )
    operation = upsert_operation_operators(
        session,
        entity_type="transfer",
        entity_id=transfer,
        operation_key="REPAIR",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=flow.created_at,
    )
    flow.operator_user_ids = list(operation.operator_user_ids)
    session.flush()
    return {
        "transfer_id": transfer,
        "source_pool_id": source.pool_id if source.direction == Direction.OUT.value else target.id,
        "target_pool_id": target.id if source.direction == Direction.OUT.value else source.pool_id,
        "amount": to_money(source.amount),
        "occurred_on": source.occurred_on,
        "cashflows": [source, flow],
    }
