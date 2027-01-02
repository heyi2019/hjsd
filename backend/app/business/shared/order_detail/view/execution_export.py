"""库存导出的订单详情批量预取与逐条失败隔离。"""
from __future__ import annotations

import logging
from collections.abc import Callable

from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_AUDIT_READ
from app.domain.foundation import AuditLog
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.shared.orders.order_noncash import noncash_totals_by_order
from app.shared.scope import order_scope_filter
from app.business.inventory.router_output import _account_outputs
from app.business.inventory.schemas import AccountOut
from .audit_refs import order_detail_audit_refs
from .events import load_event_context
from .relations import load_relations
from .history import history_labels
from .execution import ExecutionPreloaded, assemble_order_execution_detail, load_order_execution_detail
from .execution_schemas import AccountExecutionDetailOut


def _visible_order_accounts(db: Session, order_ids: list[int], user: CurrentUser) -> dict[int, tuple[Order, Account]]:
    # 可见订单本身就是账号可见范围的依据，批量查询避免每条额外检查账号。
    stmt = select(Order, Account).join(Account, Account.id == Order.account_id).where(Order.id.in_(order_ids))
    scope = order_scope_filter(user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    return {order.id: (order, account) for order, account in db.execute(stmt).all()}


def load_order_execution_details_for_export(
    db: Session, order_ids: list[int], user: CurrentUser, *,
    account_outputs_by_order: dict[int, AccountOut] | None = None,
) -> list[AccountExecutionDetailOut | None]:
    """分块预取只读关系；失败时逐行回退，保留库存导出的错误隔离。"""
    if not order_ids:
        return []
    if len(order_ids) > 500:
        return [
            item
            for start in range(0, len(order_ids), 500)
            for item in load_order_execution_details_for_export(
                db, order_ids[start:start + 500], user, account_outputs_by_order=account_outputs_by_order,
            )
        ]
    try:
        # 任一查询失败时只回滚保存点，不污染调用方事务。
        with db.begin_nested():
            visible: list[Order] = []
            accounts: list[Account] = []
            validated_rows: list[tuple[Order, Account] | None] = []
            pairs = _visible_order_accounts(db, order_ids, user)
            seen_order_ids: set[int] = set()
            for order_id in order_ids:
                pair = pairs.get(order_id)
                validated_rows.append(pair)
                if pair is not None and order_id not in seen_order_ids:
                    order, account = pair
                    visible.append(order)
                    accounts.append(account)
                    seen_order_ids.add(order_id)
            ids = [order.id for order in visible]
            relations = load_relations(db, visible)
            context = load_event_context(
                db, ids, include_contracts=user.has(PERM_AUDIT_READ) and user.has("installment.read"),
            )
            responsible_ids = {
                uid for values in relations.order_extra_values.values()
                for uid in (values.get("business_responsible_ids") or [])
                if isinstance(uid, int) and uid > 0
            }
            names = {item.id: item.display_name or item.username for item in db.scalars(
                select(User).where(User.id.in_(responsible_ids))
            ).all()} if responsible_ids else {}
            account_outputs = {}
            missing_orders, missing_accounts = [], []
            for order, account in zip(visible, accounts, strict=True):
                output = (account_outputs_by_order or {}).get(order.id)
                if output is not None and output.id == account.id and output.source_order_id == order.id:
                    account_outputs[account.id] = output
                else:
                    missing_orders.append(order)
                    missing_accounts.append(account)
            if missing_accounts:
                account_outputs.update({
                    account.id: output for account, output in zip(
                        missing_accounts, _account_outputs(db, missing_accounts, user, loaded_orders=missing_orders,
                                                          responsible_names_by_id=names), strict=True,
                    )
                })
            audit_by_order = {}
            if user.has(PERM_AUDIT_READ):
                refs_by_order = {}
                for order, account in zip(visible, accounts, strict=True):
                    refs = order_detail_audit_refs(
                        order, account,
                        (event.id for event in context.events_by_order.get(order.id, [])),
                        (flow.flow_no for flow in context.order_cashflows.get(order.id, [])),
                    )
                    refs.update(("installment", number) for number in context.contracts.get(order.id, ()))
                    refs.update(("cashflow", flow.flow_no) for flow in context.order_cashflows.get(order.id, ()))
                    refs.update(("cashflow", flow.flow_no) for event in context.events_by_order.get(order.id, ()) for flow in event.cashflows)
                    refs_by_order[order.id] = refs
                refs = list(set().union(*refs_by_order.values())) if refs_by_order else []
                audit_by_ref = {}
                for start in range(0, len(refs), 5000):
                    query = select(AuditLog).where(
                        tuple_(AuditLog.entity_type, AuditLog.entity_id).in_(refs[start:start + 5000])
                    )
                    for row in db.scalars(query).all():
                        audit_by_ref.setdefault((row.entity_type, row.entity_id), []).append(row)
                for order_id, keys in refs_by_order.items():
                    rows = {row.id: row for key in keys for row in audit_by_ref.get(key, [])}
                    audit_by_order[order_id] = sorted(rows.values(), key=lambda row: (row.occurred_at, row.id), reverse=True)
            preloaded = ExecutionPreloaded(
                relations, context, noncash_totals_by_order(db, order_ids=ids),
                account_outputs, audit_by_order, names,
                history_labels(db, (log for logs in audit_by_order.values() for log in logs),
                               user.can_view_order_allocation()),
            )
            results = []
            for validated in validated_rows:
                if validated is None:
                    results.append(None)
                    continue
                order, account = validated
                results.append(assemble_order_execution_detail(
                    db, order, account, user, preloaded=preloaded,
                ))
            return results
    except Exception as exc:
        return recover_export_details(db, order_ids, user, load_order_execution_detail, type(exc).__name__)


def recover_export_details(
    db: Session, order_ids: list[int], user: CurrentUser,
    load: Callable, batch_error: str,
) -> list[AccountExecutionDetailOut | None]:
    """逐单保存点隔离异常，不记录原始 SQL、参数或业务标识。"""
    results = []
    failures = 0
    for order_id in order_ids:
        try:
            with db.begin_nested():
                detail = load(db, order_id, user)
            results.append(detail)
        except Exception:
            failures += 1
            results.append(None)
    logging.getLogger(__name__).warning(
        "库存导出逐单回退：批量异常 %s，批次 %d，逐单异常 %d", batch_error, len(order_ids), failures,
    )
    return results
