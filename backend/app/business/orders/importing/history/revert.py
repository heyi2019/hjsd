"""检查关联与后续变更后，在同一事务中撤回订单导入。"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import Integer, any_, bindparam, cast, delete, func, select, union_all, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.security import (
    CurrentUser, PERM_FINANCE_ORDER_EVENT_POST, PERM_ORDER_EVENT_POST, PERM_ORDER_UPDATE,
    PERM_ORDER_ALLOCATION_MANAGE,
)
from app.domain.attachments import Attachment
from app.domain.base import Base
from app.domain.foundation import AuditLog, Pool
from app.domain.notifications import Notification
from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit
from app.shared.orders.order_access import assert_orders_visible
from app.shared.user_identity import actor_display_names, own_actor_names
from .batches import _CREATE, _ENTITY, _REVERT, _view
from app.shared.team_scope import team_filter
from .snapshot import SNAPSHOT_TABLES, snapshot_digest, snapshot_orders


def _restore_value(column, value):
    if value is None:
        return None
    kind = column.type.python_type
    if kind is datetime:
        return datetime.fromisoformat(value)
    if kind is date:
        return date.fromisoformat(value)
    if kind is Decimal:
        return Decimal(value)
    return value


def _check_external_references(session: Session, created: dict[str, list[int]]) -> None:
    """数据库外键即使配置为 SET NULL 或 CASCADE，也不能悄悄改动批次外数据。"""
    batches = {name: any_(cast(ids, ARRAY(Integer))) for name, ids in created.items() if ids}
    checks = []
    for table in Base.metadata.tables.values():
        for foreign_key in table.foreign_keys:
            # 核算日期是订单的派生行，撤回订单时由外键级联清理。
            if table.name == "order_report_dates" and foreign_key.parent.name == "order_id":
                continue
            target = foreign_key.column.table.name
            if target not in batches or foreign_key.column.name != "id":
                continue
            query = select(1).select_from(table).where(team_filter(session, table), foreign_key.parent == batches[target])
            if table.name in batches:
                query = query.where(~(table.c.id == batches[table.name]))
            checks.append(query)
    if checks and session.execute(union_all(*checks).limit(1)).first():
        raise Validation("导入后已有其他业务关联，不能直接撤回")


def _assert_revert_permissions(user: CurrentUser, data: dict, current: dict) -> None:
    """从已校验的批次快照还原动作，旧批次也按当前权限检查。"""
    created, changed = data["created_rows"], data["changed_rows"]
    if (any(changed.values()) or data.get("updated")) and not user.has(PERM_ORDER_UPDATE):
        raise PermissionDenied("撤回已有资料的修改需要编辑订单权限")
    allocations = OrderProfitAllocation.__tablename__
    if (created.get(allocations) or changed.get(allocations)) and not (
        user.can_view_order_allocation() and user.has(PERM_ORDER_ALLOCATION_MANAGE)
    ):
        raise PermissionDenied("无权撤回分润变更")
    for table in ("cashflow", "order_events"):
        ids = {str(key) for key in created[table]} | set(changed[table])
        for snapshot in current.values():
            for key, row in snapshot[table].items():
                if key not in ids:
                    continue
                previous = changed[table].get(key, {})
                for pool in (row.get("pool_id"), previous.get("pool_id")):
                    if pool is not None and not user.can_see_pool(pool):
                        raise PermissionDenied("无权操作导入涉及的资金账户")
                if table == "order_events":
                    kind = row["event_type"]
                    if not user.has(PERM_ORDER_EVENT_POST) and not (
                        kind in {"BUY", "SELL"} and user.has(PERM_FINANCE_ORDER_EVENT_POST)
                    ):
                        raise PermissionDenied("无权撤回订单事件")
                    if not user.can_change_action(kind) or not user.can_change_action(previous.get("event_type", kind)):
                        raise PermissionDenied("无权撤回售出或退款动作")
                elif row.get("source_type") in {"ORDER_EVENT", "INSTALLMENT"}:
                    if not user.can_change_action(row["category"]):
                        raise PermissionDenied("无权撤回售出或退款流水")
                elif not user.has(PERM_ORDER_EVENT_POST):
                    raise PermissionDenied("无权撤回导入的资金明细")


def revert_import(session: Session, batch_id: int, user: CurrentUser) -> dict:
    with session.begin_nested():
        entry = session.scalar(select(AuditLog).where(
            AuditLog.id == batch_id, AuditLog.entity_type == _ENTITY, AuditLog.action == _CREATE,
        ).with_for_update())
        if entry is None:
            raise NotFound("导入记录不存在")
        if not user.is_admin and entry.actor not in own_actor_names(session, user):
            raise PermissionDenied("只能撤回本人导入的记录")
        if session.scalar(select(AuditLog.id).where(
            AuditLog.entity_type == _ENTITY, AuditLog.action == _REVERT, AuditLog.entity_id == str(batch_id),
        )):
            raise Validation("该批次已经撤回")
        data = entry.after_json or {}
        if not data.get("reversible"):
            raise Validation(data.get("reason") or "该批次不能自动撤回")
        numbers = data["numbers"]
        orders = session.scalars(select(Order).where(Order.order_no.in_(numbers)).order_by(Order.id).with_for_update().execution_options(populate_existing=True)).all()
        assert_orders_visible(session, orders, user)
        created, changed = data["created_rows"], data["changed_rows"]
        cash_ids = created["cashflow"] + [int(key) for key in changed["cashflow"]]
        earliest_flow: dict[int, date] = {}
        if cash_ids:
            if not (user.has(PERM_ORDER_EVENT_POST) or user.has(PERM_FINANCE_ORDER_EVENT_POST)):
                raise PermissionDenied("当前角色无权撤回订单资金流水")
            flows = session.scalars(select(Cashflow).where(Cashflow.id.in_(cash_ids))).all()
            for flow in flows:
                if not user.can_see_pool(flow.pool_id):
                    raise PermissionDenied("无权操作导入涉及的资金账户")
                earliest_flow[flow.pool_id] = min(earliest_flow.get(flow.pool_id, flow.occurred_on), flow.occurred_on)
            if earliest_flow:
                # 与对账采用相同的账户锁；等待后再检查快照，避免并发固化旧余额。
                session.scalars(select(Pool.id).where(Pool.id.in_(earliest_flow)).order_by(Pool.id)
                                .with_for_update(key_share=True)).all()
        current = snapshot_orders(session, numbers)
        if any(number not in current or snapshot_digest(current[number]) != expected for number, expected in data["hashes"].items()):
            raise Validation("导入后订单或关联记录已发生变化，不能直接撤回")
        _assert_revert_permissions(user, data, current)
        if earliest_flow:
            latest_snapshots = session.execute(
                select(BalanceSnapshot.pool_id, func.max(BalanceSnapshot.snapshot_on))
                .where(BalanceSnapshot.pool_id.in_(earliest_flow))
                .group_by(BalanceSnapshot.pool_id)
            ).all()
            if any(day >= earliest_flow[pool_id] for pool_id, day in latest_snapshots):
                raise Validation("导入涉及已对账的资金流水，不能直接撤回")
        created_ids = {name: set(ids) for name, ids in created.items()}
        references: dict[str, list[str]] = {"order": [], "order_event": [], "cashflow": []}
        for item in current.values():
            for table, entity, field in (("orders", "order", "order_no"), ("order_events", "order_event", "event_no"),
                                         ("cashflow", "cashflow", "flow_no")):
                references[entity].extend(row[field] for row in item[table].values() if row["id"] in created_ids[table])
        if references["order"] and session.scalar(select(Notification.id).where(
            Notification.entity_type == "order", Notification.entity_id.in_(references["order"]),
        ).limit(1)):
            raise Validation("导入后已有订单通知，不能直接撤回")
        for entity, identifiers in references.items():
            if not identifiers:
                continue
            if session.scalar(select(Attachment.id).where(
                Attachment.entity_type == entity, Attachment.entity_id.in_(identifiers),
                Attachment.deleted_at.is_(None),
            ).limit(1)):
                raise Validation("导入后已上传关联附件，不能直接撤回")
        for name, rows in changed.items():
            table = SNAPSHOT_TABLES[name]
            groups = {}
            for row_id, values in rows.items():
                params = {key: _restore_value(table.c[key], value) for key, value in values.items() if key != "team_id"}
                groups.setdefault(tuple(sorted(params)), []).append({"restore_id": int(row_id), **params})
            for keys, batch in groups.items():
                stmt = update(table).where(table.c.id == bindparam("restore_id")).values(
                    {key: bindparam(key) for key in keys}
                )
                session.execute(stmt, batch)
        _check_external_references(session, created)
        for table in reversed(Base.metadata.sorted_tables):
            ids = created.get(table.name, [])
            if ids:
                session.execute(delete(table).where(table.c.id.in_(ids)))
        record_audit(session, action=_REVERT, entity_type=_ENTITY, entity_id=entry.id, actor=user.username,
                     after={"file_name": data.get("file_name", ""), "orders": numbers})
        session.flush()
        names = actor_display_names(session, [entry.actor] if entry.actor else [])
        return {**_view(entry, True), "actor_display_name": names.get(entry.actor, entry.actor)}
