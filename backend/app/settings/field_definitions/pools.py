"""资金账户主数据服务。"""
from __future__ import annotations
from typing import cast
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session
from app.shared.audit import record_audit
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.schemas import MAX_DATABASE_ID
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, PoolStatus, PoolType
from app.domain.foundation import Pool
from app.domain.options import OptionSet
from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.order import OrderEvent
from app.shared.option_codes import allocate_option_code
from ._common import _NOT_PROVIDED, _required_name, _required_pool_type, _snapshot
# --------------------------------------------------------------------- 资金账户
def list_pools(session: Session, *, include_disabled: bool = True, user: CurrentUser | None = None) -> list[Pool]:
    stmt = select(Pool).order_by(Pool.sort_order, Pool.id)
    if not include_disabled:
        stmt = stmt.where(Pool.status == PoolStatus.ACTIVE.value)
    if user is not None and not user.is_admin and user.owner_scope != "ALL":
        stmt = stmt.where(Pool.id.in_(sorted(user.pool_ids)))
    return list(session.scalars(stmt))
def reorder_pools(session: Session, ids: list[int], expected_ids: list[int], *, actor: str) -> list[Pool]:
    session.execute(select(func.pg_advisory_xact_lock(1212831572, 2)))
    rows = list(session.scalars(select(Pool).order_by(Pool.sort_order, Pool.id).with_for_update().execution_options(populate_existing=True)))
    current = [row.id for row in rows]
    if current != expected_ids:
        raise Conflict("资金账户顺序已变更，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    if len(ids) != len(current) or set(ids) != set(current):
        raise Validation("资金账户排序列表不完整")
    by_id = {row.id: row for row in rows}
    for index, pool_id in enumerate(ids):
        by_id[pool_id].sort_order = index
    record_audit(session, action=AuditAction.POOL_UPDATE, entity_type="Pool", entity_id="order",
                 actor=actor, before={"order": current}, after={"order": ids})
    session.flush()
    return [by_id[pool_id] for pool_id in ids]


def _resolve_default_pool(active: list[Pool]) -> Pool | None:
    marked = [pool for pool in active if pool.is_default]
    if len(marked) == 1:
        return marked[0]
    return active[0] if len(active) == 1 else None


def get_default_pool(session: Session) -> Pool | None:
    """落账默认池：优先 `is_default` 且活动；否则回退到唯一活动池。"""
    active = list(session.scalars(select(Pool).where(Pool.status == PoolStatus.ACTIVE.value)))
    return _resolve_default_pool(active)


def require_default_pool(session: Session) -> Pool:
    """未显式指定 pool_id 时的落账池（2026-11-17 删除业务↔池路由后）。"""
    active = list(session.scalars(select(Pool).where(Pool.status == PoolStatus.ACTIVE.value)))
    pool = _resolve_default_pool(active)
    if pool is None:
        marked = [item.id for item in active if item.is_default]
        raise Validation(
            "未配置唯一的默认资金账户（is_default 或唯一活动池）",
            code=ErrorCode.POOL_ROUTE_MISSING,
            details={"active_pool_ids": [item.id for item in active], "default_pool_ids": marked},
        )
    return pool


def _switch_default_pool(session: Session, pool: Pool) -> None:
    """把 pool 设为唯一默认资金账户；其余池的 is_default 一并清掉。"""
    # 所有默认账户切换共享同一事务锁；等待后再查询，避免并发请求各自看到旧默认值。
    session.execute(select(func.pg_advisory_xact_lock(1212831572, 1)))
    session.flush()
    for other in session.scalars(select(Pool).where(Pool.is_default.is_(True)).execution_options(populate_existing=True)):
        if other.id != pool.id:
            other.is_default = False
    # 唯一索引逐语句检查，须先清除旧标记，再写入新的默认账户。
    session.flush()
    pool.is_default = True


def _validate_pool_type_enabled(session: Session, value: str) -> None:
    row = session.scalar(select(OptionSet).where(OptionSet.code == "POOL_TYPE"))
    if row and any(item.get("value") == value and item.get("disabled") for item in (row.options or [])):
        raise Validation("资金账户类型已停用，请重新选择", details={"field": "pool_type"})


def create_pool(
    session: Session,
    *,
    name: str,
    actor: str,
    pool_type: str = PoolType.OTHER.value,
    is_default: bool = False,
    note: str | None = None,
) -> Pool:
    """新增资金账户：新增池无需改代码（PRD §1.2）。"""
    session.execute(select(func.pg_advisory_xact_lock(1212831572, 2)))
    normalized_name = _required_name(name, field="name")
    _validate_pool_type_enabled(session, pool_type)
    normalized = allocate_option_code(session, "fund-pool", "pool", list(session.scalars(select(Pool.code))))
    pool = Pool(
        code=normalized,
        sort_order=(session.scalar(select(func.max(Pool.sort_order))) or 0) + 1,
        name=normalized_name,
        pool_type=_required_pool_type(pool_type),
        status=PoolStatus.ACTIVE.value,
        is_default=False,
        note=note,
        created_by=actor,
        updated_by=actor,
    )
    session.add(pool)
    if is_default:
        _switch_default_pool(session, pool)
    session.flush()
    record_audit(
        session,
        action=AuditAction.POOL_CREATE,
        entity_type="Pool",
        entity_id=pool.id,
        actor=actor,
        after=_snapshot(pool, ("code", "name", "pool_type", "status", "is_default")),
    )
    return pool


def _validate_pool_id(pool_id: int) -> None:
    if isinstance(pool_id, bool) or not isinstance(pool_id, int) or not 0 < pool_id <= MAX_DATABASE_ID:
        raise Validation("pool_id 必须为有效的正整数", details={"field": "pool_id"})


def update_pool(
    session: Session,
    pool_id: int,
    *,
    actor: str,
    expected: dict,
    name: str | None = None,
    note: str | None | object = _NOT_PROVIDED,
    pool_type: str | None = None,
    is_default: bool | None = None,
) -> Pool:
    """V18：`code` 永久不可修改，只有显示名/备注/用途可更新。"""
    _validate_pool_id(pool_id)
    session.execute(select(func.pg_advisory_xact_lock(1212831572, 1)))
    if is_default:
        # 与启停操作串行，等待后再读取账户的最新状态。
        session.execute(select(func.pg_advisory_xact_lock(1212831573, pool_id)))
    session.flush()
    pool = session.get(Pool, pool_id, populate_existing=True)
    if pool is None:
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    if expected != _snapshot(pool, ("name", "pool_type", "note", "is_default")):
        raise Conflict("资金账户已被其他人修改，请重新加载后再编辑", code=ErrorCode.VERSION_CONFLICT)
    if is_default and not pool.is_default and pool.status != PoolStatus.ACTIVE.value:
        raise Validation("停用的资金账户不能设为默认，请先启用", details={"field": "is_default"})
    next_name = _required_name(name, field="name") if name is not None else pool.name
    next_pool_type = (
        _required_pool_type(pool_type) if pool_type is not None else pool.pool_type
    )
    if pool_type is not None and next_pool_type != pool.pool_type:
        _validate_pool_type_enabled(session, next_pool_type)
    before = _snapshot(pool, ("name", "note", "pool_type", "is_default"))
    if name is not None:
        pool.name = next_name
    if note is not _NOT_PROVIDED:
        pool.note = cast(str | None, note)
    if pool_type is not None:
        pool.pool_type = next_pool_type
    if is_default is not None:
        if is_default:
            _switch_default_pool(session, pool)
        else:
            pool.is_default = False
    pool.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.POOL_UPDATE,
        entity_type="Pool",
        entity_id=pool.id,
        actor=actor,
        before=before,
        after=_snapshot(pool, ("name", "note", "pool_type", "is_default")),
    )
    return pool


def set_pool_status(session: Session, pool_id: int, status: str, *, actor: str) -> Pool:
    """启用/停用；停用后禁止新业务登记，历史押金按原流程处理。"""
    if status not in PoolStatus.values():
        raise Validation("资金账户状态取值非法", details={"status": status})
    _validate_pool_id(pool_id)
    # 与落账共享同一事务锁：等待未提交的写入结束，再读取最新状态。
    session.execute(select(func.pg_advisory_xact_lock(1212831573, pool_id)))
    pool = session.get(Pool, pool_id, populate_existing=True)
    if pool is None:
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    before = _snapshot(pool, ("status",))
    pool.status = status
    pool.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.POOL_DISABLE,
        entity_type="Pool",
        entity_id=pool.id,
        actor=actor,
        before=before,
        after=_snapshot(pool, ("status",)),
    )
    return pool
def _has_cashflow(session: Session, pool_id: int) -> bool:
    """判断资金账户是否有流水；数据库异常必须阻止删除。"""
    return bool(session.scalar(select(select(Cashflow.id).where(Cashflow.pool_id == pool_id).exists())))
def delete_pool(session: Session, pool_id: int, *, actor: str) -> None:
    session.execute(select(func.pg_advisory_xact_lock(1212831572, 2)))
    """V17：有流水的池禁止物理删除，只能停用。"""
    _validate_pool_id(pool_id)
    # 与账户编辑和默认切换先取得同一全局锁，再按账户锁等待记账。
    session.execute(select(func.pg_advisory_xact_lock(1212831572, 1)))
    session.execute(select(func.pg_advisory_xact_lock(1212831573, pool_id)))
    pool = session.get(Pool, pool_id, populate_existing=True)
    if pool is None:
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    if _has_cashflow(session, pool_id):
        raise Validation(
            "该资金账户已产生流水，只能停用不能删除",
            code=ErrorCode.POOL_HAS_TRANSACTIONS,
            details={"pool_id": pool_id, "pool_code": pool.code},
        )
    has_references = session.scalar(select(or_(*(
        select(model.id).where(model.pool_id == pool_id).exists()
        for model in (Reconciliation, BalanceSnapshot, Deposit, OrderEvent)
    ))))
    if has_references:
        raise Validation(
            "该资金账户已有关联业务记录，只能停用不能删除",
            code=ErrorCode.POOL_HAS_TRANSACTIONS,
            details={"pool_id": pool_id, "pool_code": pool.code},
        )
    before = _snapshot(pool, ("code", "name", "status"))
    session.delete(pool)
    session.flush()
    record_audit(
        session,
        action=AuditAction.POOL_DELETE,
        entity_type="Pool",
        entity_id=pool_id,
        actor=actor,
        before=before,
    )
def assert_pool_usable(session: Session, pool_id: int) -> Pool:
    """新业务登记前的池校验：存在且启用。"""
    _validate_pool_id(pool_id)
    # 同一账户的多个写入可以并行；状态切换须等所有写入事务结束。
    session.execute(select(func.pg_advisory_xact_lock_shared(1212831573, pool_id)))
    pool = session.get(Pool, pool_id, populate_existing=True)
    if pool is None:
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    if pool.status != PoolStatus.ACTIVE.value:
        raise Validation(
            f"资金账户 {pool.code} 已停用，不可用于新记录",
            code=ErrorCode.POOL_DISABLED,
            details={"pool_code": pool.code},
        )
    return pool
