"""客户与合作方合并时锁定待迁移的业务记录。"""
from collections.abc import Sequence

from sqlalchemy import Select, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.errors import Conflict
from app.domain.parties import OrderCounterpartyRole, OrderCustomerRole


def lock_merge_rows[T](session: Session, statement: Select[tuple[T]], label: str) -> Sequence[T]:
    # 编辑先锁业务记录再校验档案。合并已持有档案锁，反向等待会死锁；
    # 跳过上锁记录又会使仍指向来源的记录漏迁，因此发生冲突时整笔退回。
    try:
        return session.scalars(
            statement.with_for_update(nowait=True).execution_options(populate_existing=True)
        ).all()
    except OperationalError as exc:
        if getattr(exc.orig, "sqlstate", None) == "55P03":
            raise Conflict(f"关联{label}正在更新，请稍后重试合并") from exc
        raise


def lock_merge_roles[T: (OrderCustomerRole, OrderCounterpartyRole)](
    session: Session, model: type[T], source_id: int, target_id: int,
) -> tuple[Sequence[T], set[tuple[int, str]]]:
    """双方参与关系都须锁定，避免目标角色被删除后仍按重复角色删除来源。"""
    party_id = OrderCustomerRole.customer_id if model is OrderCustomerRole else OrderCounterpartyRole.counterparty_id
    roles = lock_merge_rows(session, select(model).where(party_id == source_id).order_by(model.id), "订单角色")
    if not roles:
        return roles, set()
    matches = select(model).where(
        party_id == target_id, model.order_id.in_({role.order_id for role in roles}),
    ).order_by(model.id)
    targets = lock_merge_rows(session, matches, "订单角色")
    return roles, {(row.order_id, row.role) for row in targets}
