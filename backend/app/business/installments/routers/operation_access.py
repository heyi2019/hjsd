"""分期资金动作、合约最近填写值及幂等回放的账户范围。"""
from collections import defaultdict
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.installments.output_schema import InstallmentOut
from app.core.security import CurrentUser
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment


def without_mirrored_fields(snapshot: dict | None, fields: dict | None) -> dict | None:
    """合约保留的最近一次值不能重复导出，也不能绕过逐笔流水权限。"""
    if not snapshot or not fields:
        return snapshot
    return {key: value for key, value in snapshot.items() if key not in fields or fields[key] != value} or None


def _visible_settlements(
    keys: set[str], audits: Sequence[AuditLog], user: CurrentUser, pools: dict[str, int],
    *, replay_numbers: set[str] | None = None,
) -> set[str]:
    """提前结清可跨期，凭据归属整次收款。追偿确认没有新增流水，保留业务记录。"""
    payments = defaultdict(set)
    for log in audits:
        if log.action == "INSTALLMENT_PAYMENT" and log.request_id:
            number = (log.after_json or {}).get("flow_no")
            if number:
                payments[log.request_id].add(number)
    unmatched = keys.copy()
    visible = set()
    for log in reversed(audits):
        if not unmatched:
            break
        if log.action != "INSTALLMENT_EARLY_SETTLE":
            continue
        after = log.after_json or {}
        if after.get("action") == "CONFIRM_RECOVERY":
            continue
        numbers = payments.get(log.request_id, set())
        # 旧响应中的 SETTLE 可能已经归档，后来再次结清的流水不属于这次回放。
        if replay_numbers is not None and numbers and numbers.isdisjoint(replay_numbers):
            continue
        key = f"SETTLE:history:{log.id}"
        if key not in unmatched:
            key = "SETTLE"
        if key not in unmatched:
            continue
        unmatched.remove(key)
        if numbers:
            allowed = all(number in pools and user.can_see_pool(pools[number]) for number in numbers)
        elif after.get("pool_id") is not None and replay_numbers is None:
            allowed = user.can_see_pool(after["pool_id"])
        else:
            # 旧审计没有请求号，只有全部收款均可见时才可展示未能逐笔归属的结清资料。
            allowed = bool(pools) and all(user.can_see_pool(pool) for pool in pools.values())
        if allowed:
            visible.add(key)
    return visible


def _settlement_logs(db: Session, inst_no: str) -> Sequence[AuditLog]:
    return db.scalars(select(AuditLog).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id == inst_no,
        AuditLog.action.in_(("INSTALLMENT_EARLY_SETTLE", "INSTALLMENT_PAYMENT")),
    ).order_by(AuditLog.id)).all()


def can_view_current_settlement(db: Session, item: Installment, user: CurrentUser) -> bool:
    if user.is_admin:
        return True
    pools = dict(db.execute(select(Cashflow.flow_no, Cashflow.pool_id).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == item.inst_no,
        Cashflow.order_id == item.order_id, Cashflow.deleted_at.is_(None), Cashflow.category == "INSTALLMENT_PAYMENT",
    )).all())
    return "SETTLE" in _visible_settlements({"SETTLE"}, _settlement_logs(db, item.inst_no), user, pools)


def filter_settlement_access(
    item: InstallmentOut, audits: Sequence[AuditLog], user: CurrentUser, pools: dict[str, int],
    *, replay: bool = False,
) -> None:
    if user.is_admin:
        return
    keys = {op.operation_key for op in item.operation_operators if op.operation_key.split(":")[0] == "SETTLE"}
    if not keys:
        return
    recorded = {op.flow_no for op in item.operation_operators if op.flow_no} if replay else None
    visible = _visible_settlements(keys, audits, user, pools, replay_numbers=recorded)
    kept = []
    for op in item.operation_operators:
        if op.operation_key in keys and op.operation_key not in visible:
            item.form_extra = without_mirrored_fields(item.form_extra, op.form_extra)
        else:
            kept.append(op)
    item.operation_operators = kept


def filter_replayed_settlements(db: Session, item: InstallmentOut, user: CurrentUser, pools: dict[str, int]) -> None:
    if user.is_admin or not any(op.operation_key.split(":")[0] == "SETTLE" for op in item.operation_operators):
        return
    filter_settlement_access(item, _settlement_logs(db, item.inst_no), user, pools, replay=True)
