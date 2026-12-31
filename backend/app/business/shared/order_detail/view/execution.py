"""订单详情执行视图的读取与装配。"""
from __future__ import annotations

from dataclasses import dataclass
from types import SimpleNamespace

from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from app.core.errors import NotFound
from app.core.security import CurrentUser, PERM_AUDIT_READ, PERM_FINANCE_READ
from app.domain.foundation import AuditLog
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.operator_display import OperatorDisplay
from app.shared.orders.order_access import get_order
from app.shared.orders.order_noncash import NoncashTotals, may_have_noncash
from app.shared.reminder_config import inventory_age_options_query
from app.business.inventory.profile import get_account
from app.business.inventory.router_output import _account_outputs
from app.business.inventory.schemas import AccountOut
from .execution_schemas import AccountAuditOut, AccountExecutionDetailOut, ActionOrderOut, OrderExecutionActionOut

from ..funding_access import can_change_funding
from .audit_refs import order_detail_audit_refs
from .assembler import active_consignment_outputs, build_order_outputs
from .derived import build_detail_view
from .history import append_history, history_labels
from .events import DetailEventContext, _event_occurrence, load_event_context
from .finance import build_finance_summary
from .relations import DetailRelations, load_relations


@dataclass(frozen=True)
class ExecutionPreloaded:
    relations: DetailRelations
    context: DetailEventContext
    noncash: dict[int, NoncashTotals]
    accounts: dict[int, AccountOut]
    audits: dict[int, list[AuditLog]]
    names: dict[int, str]
    labels: OperatorDisplay


def load_order_execution_detail(
    db: Session, order_id: int, user: CurrentUser,
) -> AccountExecutionDetailOut:
    """读取一个订单及其强绑定账号的全部详情数据。"""
    order = get_order(db, order_id, user)
    if order.account_id is None:
        raise NotFound("订单未关联库存账号")
    account = get_account(db, order.account_id, user)
    return assemble_order_execution_detail(db, order, account, user)


def load_order_execution_action(db: Session, order_id: int, user: CurrentUser, *, consignment: bool) -> OrderExecutionActionOut:
    order = get_order(db, order_id, user)
    if order.account_id is None:
        raise NotFound("订单未关联库存账号")
    account = get_account(db, order.account_id, user, include_images=False)
    action = ActionOrderOut(order_id=order.id, order_no=order.order_no, order_type=order.order_type, status=order.status)
    if not consignment:
        return OrderExecutionActionOut(orders=[action])

    events = list(db.scalars(select(OrderEvent).where(
        OrderEvent.order_id == order.id, OrderEvent.is_posted.is_(True),
        OrderEvent.event_type == "OPERATE",
    )))
    normalized = []
    for event in events:
        occurred_at, extra = _event_occurrence(event)
        normalized.append(SimpleNamespace(id=event.id, event_type=event.event_type, is_posted=True,
                                          occurred_at=occurred_at, form_extra=extra))
    listings = active_consignment_outputs(normalized, order.status)
    active_ids = {row["event_id"] for row in listings}
    active_events = [event for event in events if event.id in active_ids]
    labels = OperatorDisplay.load(db, ((event.operator_user_ids, None) for event in active_events))
    values = action.model_dump()
    values.update(active_consignments=listings, events=[
        {"id": event.id, "operator": labels.label(event.operator_user_ids) or "-"} for event in active_events
    ])
    account_out = _account_outputs(db, [account], user, loaded_orders=[order], include_images=False)[0]
    return OrderExecutionActionOut(account=account_out, orders=[ActionOrderOut.model_validate(values)])


def assemble_order_execution_detail(
    db: Session, order: Order, account: Account, user: CurrentUser, *,
    preloaded: ExecutionPreloaded | None = None,
) -> AccountExecutionDetailOut:
    # get_order 已完成当前用户的 owner scope 校验；订单与账号是一一绑定关系，
    # 这里直接复用已加载的订单，避免为同一详情重复查订单。
    orders = [order]
    if preloaded is not None:
        relations, context, noncash = preloaded.relations, preloaded.context, preloaded.noncash
    else:
        # 与库存账龄配置同次读取。存在任何返点、分期或回收来源时仍完整核验入账凭证及两端金额。
        age_options, has_noncash = db.execute(select(
            inventory_age_options_query().limit(1).scalar_subquery(), may_have_noncash([order.id]),
        )).one()
        noncash = None if has_noncash else {}
        relations = load_relations(db, orders, include_rebates=has_noncash)
        context = load_event_context(
            db, [order.id], include_contracts=has_noncash and user.has(PERM_AUDIT_READ) and user.has("installment.read"),
            responsible_ids={
                uid for uid in (relations.order_extra_values.get(order.id, {}).get("business_responsible_ids") or [])
                if isinstance(uid, int) and uid > 0
            },
        )
    all_events = context.events_by_order.get(order.id, [])
    def flow_visible(flow: Cashflow | None) -> bool:
        return (flow is not None and user.has(PERM_FINANCE_READ) and user.has("finance.detail.read")
                and flow.pool_id is not None and user.can_see_pool(flow.pool_id))

    complete = user.has(PERM_FINANCE_READ) and (user.is_admin or bool(user.pool_ids)) and all(
        flow_visible(flow) for flow in context.order_cashflows.get(order.id, [])
    ) and all(flow_visible(flow) for event in all_events for flow in event.cashflows)
    events = {order.id: [event.model_copy(update={
        "can_edit_funding": (
            user.can_change_action(event.event_type) and len(event.cashflows) <= 1 and (event.pool_id is None or user.can_see_pool(event.pool_id))
            and all(flow_visible(flow) and can_change_funding(user, flow.source_type, flow.pool_id, flow.category)
                    for flow in event.cashflows)
        ),
        "cashflows": [flow for flow in event.cashflows if flow_visible(flow)],
        "pool_id": event.pool_id if event.pool_id is None or (user.has(PERM_FINANCE_READ) and user.can_see_pool(event.pool_id)) else None,
    }) for event in all_events
        if event.event_type not in {"REBATE", "CANCEL"} or user.is_admin
        or (event.event_type == "CANCEL" and event.amount == 0)
        or any(flow_visible(flow) for flow in event.cashflows)]}
    visible_cashflows = {order.id: [flow for flow in context.order_cashflows.get(order.id, []) if flow_visible(flow)]}
    visible_rebate_nos = {
        context.rebate_no_by_event_no[event.event_no]
        for event in all_events
        if event.event_no in context.rebate_no_by_event_no and any(flow_visible(flow) for flow in event.cashflows)
    }
    unrestricted = user.has(PERM_FINANCE_READ) and user.is_admin
    visible_rebates = {order.id: [rebate for rebate in relations.rebates_by_order.get(order.id, [])
                                 if user.has("rebate.read") and (unrestricted or rebate.rebate_no in visible_rebate_nos)]}
    event_ids = [event.id for rows in events.values() for event in rows]
    audit: list[AccountAuditOut] = []
    audit_rows = []
    if user.has(PERM_AUDIT_READ):
        flow_nos = [flow.flow_no for flow in visible_cashflows[order.id]]
        refs = order_detail_audit_refs(order, account, event_ids, flow_nos)
        refs.update(("cashflow", number) for number in flow_nos)
        refs.update(("cashflow", flow.flow_no) for event in events[order.id] for flow in event.cashflows)
        if user.has("installment.read"):
            refs.update(("installment", number) for number in context.contracts.get(order.id, ()))
        if preloaded is not None:
            audit_rows = [row for row in preloaded.audits.get(order.id, [])
                          if (row.entity_type, row.entity_id) in refs]
        else:
            audit_rows = db.scalars(
                select(AuditLog).where(tuple_(AuditLog.entity_type, AuditLog.entity_id).in_(refs))
                .order_by(AuditLog.occurred_at.desc(), AuditLog.id.desc())
            ).all()
        if not (complete and user.can_view_order_allocation()):
            audit_rows = [row for row in audit_rows if row.action not in {"ORDER_PROFIT_CHANGE", "PROFIT_ALLOCATION_SET"}]
        audit = [AccountAuditOut(id=row.id, action=row.action, entity_type=row.entity_type, entity_id=row.entity_id, actor=row.actor, reason=row.reason, occurred_at=row.occurred_at) for row in audit_rows if row.entity_type not in {"cashflow", "installment"}]
    names_by_id = preloaded.names if preloaded is not None else context.responsible_names_by_id
    outputs = build_order_outputs(
        orders,
        order_extra_values=relations.order_extra_values,
        cashflows_by_order=visible_cashflows,
        customers_by_order=relations.customers_by_order,
        counterparties_by_order=relations.counterparties_by_order,
        rebates_by_order=visible_rebates,
        events_by_order=events,
        operator_names_by_order={
            order.id: [names_by_id[user_id] for user_id in (relations.order_extra_values.get(order.id, {}).get("business_responsible_ids") or []) if user_id in names_by_id]
            for order in orders
        },
    )
    outputs[0].can_shift_dates = (
        all(user.can_change_action(event.event_type) and (event.pool_id is None or user.can_see_pool(event.pool_id)) for event in all_events)
        and all(flow_visible(flow) and can_change_funding(user, flow.source_type, flow.pool_id, flow.category)
                for event in all_events for flow in event.cashflows)
        and all(flow_visible(flow) and can_change_funding(user, flow.source_type, flow.pool_id, flow.category)
                for flow in context.order_cashflows.get(order.id, []))
    )
    result = AccountExecutionDetailOut(
        account=preloaded.accounts[account.id] if preloaded is not None else _account_outputs(
            db, [account], user, loaded_orders=orders, responsible_names_by_id=names_by_id, age_options=age_options or [],
        )[0],
        finance_summary=build_finance_summary(
            db,
            order_ids=[order.id],
            event_cashflows={flow.flow_no: flow for event in all_events for flow in event.cashflows},
            order_cashflows={order.id: context.order_cashflows.get(order.id, [])},
            order_rebates=visible_rebates,
            deposit_loss_flow_nos=context.deposit_loss_flow_nos,
            noncash_by_order=noncash,
        ) if complete else None,
        orders=outputs,
        detail_view=build_detail_view(
            outputs,
            field_defs_by_type=relations.field_defs_by_type,
            account_description=account.account_description,
            account_images=account.account_images or [],
            deposit_loss_flow_nos=context.deposit_loss_flow_nos,
        ),
        audit=audit,
    )
    labels = preloaded.labels if preloaded is not None else history_labels(
        db, audit_rows, complete and user.can_view_order_allocation(),
    )
    append_history(result.detail_view.execution_rows, outputs[0], user, audit_rows, context, complete, labels)
    return result
