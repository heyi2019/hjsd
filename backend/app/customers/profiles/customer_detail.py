"""customers.customer_detail：客户详情聚合与活动摘要。"""
from __future__ import annotations

from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import Integer, any_, cast, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import PERM_INSTALLMENT_READ, CurrentUser
from app.shared.scope import owner_scope_filter
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES, installment_display_status, period_is_overdue
from app.shared.orders.installment_customers import REPAYMENT_ROLES, installment_customer_condition
from app.domain.enums import OrderStatus
from app.domain.foundation import AuditLog
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.amount_scope import restricted_amount_ids
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.orders.installment_amounts import remaining_receivable, total_receivable

from app.customers.profiles.customer_ops.queries import get_customer

def get_customer_activity_summary(
    session: Session,
    customer_ids: Sequence[int],
    user: CurrentUser | None = None,
) -> dict[int, dict[str, Any]]:
    """从订单参与关系与事件时间线汇总客户列表的经营摘要。"""
    ids = {customer_id for customer_id in customer_ids if isinstance(customer_id, int)}
    summary = {
        customer_id: {
            "order_roles": [],
            "active_order_count": 0,
            "last_interaction_at": None,
        }
        for customer_id in ids
    }
    if not ids:
        return summary
    customer_id_array = cast(list(ids), ARRAY(Integer))
    stmt = select(
        OrderCustomerRole.customer_id,
        func.array_agg(OrderCustomerRole.role.distinct()),
        func.count(Order.id.distinct()).filter(
            Order.status.in_((OrderStatus.ACTIVE.value, OrderStatus.INSTALLMENT.value))
        ),
        func.max(Order.created_at),
    ).join(
        Order, Order.id == OrderCustomerRole.order_id
    ).where(OrderCustomerRole.customer_id == any_(customer_id_array)).group_by(OrderCustomerRole.customer_id)
    scope = owner_scope_filter(Order.owner_id, user, session) if user is not None else None
    if scope is not None:
        stmt = stmt.where(scope)
    for customer_id, roles, active_count, created_at in session.execute(stmt).all():
        summary[customer_id] = {
            "order_roles": sorted(roles),
            "active_order_count": int(active_count),
            "last_interaction_at": created_at,
        }

    event_stmt = select(OrderCustomerRole.customer_id, func.max(OrderEvent.created_at)).join(
        OrderEvent, OrderEvent.order_id == OrderCustomerRole.order_id
    ).join(Order, Order.id == OrderCustomerRole.order_id).where(
        OrderCustomerRole.customer_id == any_(customer_id_array)
    )
    if scope is not None:
        event_stmt = event_stmt.where(scope)
    event_stmt = event_stmt.group_by(OrderCustomerRole.customer_id)
    event_rows = session.execute(
        event_stmt
    ).all()
    for customer_id, created_at in event_rows:
        if created_at and (
            summary[customer_id]["last_interaction_at"] is None
            or created_at > summary[customer_id]["last_interaction_at"]
        ):
            summary[customer_id]["last_interaction_at"] = created_at
    return summary


def _load_customer_orders(session: Session, customer: Any, user: CurrentUser | None):
    """按角色行聚合客户订单，并记录已售订单集合供利润权限过滤。"""
    role_stmt = select(
        OrderCustomerRole.role,
        Order.id,
        Order.order_no,
        Order.order_type,
        Order.status,
        Order.trade_date,
        Order.owner_id,
        recognized_profit_date_expression(),
    ).join(
        Order, Order.id == OrderCustomerRole.order_id
    ).where(OrderCustomerRole.customer_id == customer.id)
    scope = owner_scope_filter(Order.owner_id, user, session) if user is not None else None
    if scope is not None:
        role_stmt = role_stmt.where(scope)
    role_rows = session.execute(
        role_stmt.order_by(Order.trade_date.desc(), Order.id.desc())
    ).all()
    business_by_order: dict[int, dict[str, Any]] = {}
    sold_ids: set[int] = set()
    for role, order_id, order_no, order_type, status, trade_date, owner_id, sale_date in role_rows:
        if sale_date is not None:
            sold_ids.add(order_id)
        item = business_by_order.setdefault(
            order_id,
            {
                "order_id": order_id,
                "order_no": order_no,
                "order_type": order_type,
                "status": status,
                "trade_date": trade_date,
                "owner_id": owner_id,
                "roles": [],
            },
        )
        if role not in item["roles"]:
            item["roles"].append(role)
    return list(business_by_order.values()), sold_ids


def _load_installment_items(
    session: Session, order_ids: list[int], orders: list[dict[str, Any]], customer_id: int,
):
    """汇总分期应收、已收、剩余与逾期期数，并生成明细行。"""
    # 先按合约确定全部有效还款人，再按当前客户筛选，避免把买家与指定分期客户重复计入。
    role = OrderCustomerRole
    is_payer = role.role == "INSTALLMENT_CUSTOMER"
    candidates = (
        select(Installment.id.label("contract_id"), role.customer_id, is_payer.label("is_payer"),
               func.bool_or(is_payer).over(partition_by=Installment.id).label("has_payer"))
        .select_from(Installment).join(role, role.order_id == Installment.order_id)
        .where(Installment.order_id.in_(order_ids), role.role.in_(REPAYMENT_ROLES), installment_customer_condition())
    ).subquery()
    contract_ids = select(candidates.c.contract_id).where(
        candidates.c.customer_id == customer_id, or_(candidates.c.is_payer, ~candidates.c.has_payer),
    )
    installments = session.scalars(
        select(Installment).where(Installment.id.in_(contract_ids)).order_by(Installment.id.desc())
    ).all() if order_ids else []
    collectible_ids = [item.id for item in installments if item.status in FOLLOWUP_STATUSES]
    overdue_by_installment = dict(session.execute(
        select(InstallmentSchedule.installment_id, func.count(InstallmentSchedule.id))
        .where(
            InstallmentSchedule.installment_id.in_(collectible_ids),
            period_is_overdue(InstallmentSchedule, date.today()),
        )
        .group_by(InstallmentSchedule.installment_id)
    ).all()) if collectible_ids else {}

    order_no_by_id = {item["order_id"]: item["order_no"] for item in orders}
    installment_items: list[dict[str, Any]] = []
    paid_total = Decimal("0.00")
    receivable_total = Decimal("0.00")
    remaining_total = Decimal("0.00")
    overdue_period_count = 0
    for item in installments:
        receivable = total_receivable(item)
        paid = to_money(item.paid_amount)
        cancelled = item.status == "CANCELLED"
        remaining = remaining_receivable(item)
        overdue_periods = 0 if cancelled else overdue_by_installment.get(item.id, 0)
        if not cancelled:
            paid_total += paid
            receivable_total += receivable
        remaining_total += remaining
        overdue_period_count += overdue_periods
        installment_items.append(
            {
                "id": item.id,
                "inst_no": item.inst_no,
                "order_id": item.order_id,
                "order_no": order_no_by_id.get(item.order_id),
                "contract_type": item.contract_type,
                "status": item.status,
                "display_status": installment_display_status(item.status, is_overdue=overdue_periods > 0),
                "principal": to_money(item.principal),
                "total_receivable": receivable,
                "paid_amount": paid,
                "remaining_amount": remaining,
                "overdue_periods": overdue_periods,
                "first_due_on": item.first_due_on,
            }
        )
    return installment_items, paid_total, receivable_total, remaining_total, overdue_period_count


def _load_audit_items(session: Session, customer: Any) -> list[dict[str, Any]]:
    audit_rows = session.scalars(
        select(AuditLog)
        .where(
            AuditLog.entity_type == "customer",
            AuditLog.entity_id == customer.customer_no,
        )
        .order_by(AuditLog.id.desc())
    ).all()
    return [
        {
            "id": row.id,
            "action": row.action,
            "entity_type": row.entity_type,
            "entity_id": row.entity_id,
            "actor": row.actor,
            "before": row.before_json,
            "after": row.after_json,
            "reason": row.reason,
            "request_id": row.request_id,
            "occurred_at": row.occurred_at,
        }
        for row in audit_rows
    ]


def _attach_order_profits(
    session: Session, orders: list[dict[str, Any]], sold_ids: set[int], user: CurrentUser | None,
) -> tuple[Decimal, Any]:
    """按金额可见范围附订单利润，并返回累计利润与受限标记。"""
    restricted = restricted_amount_ids(session, sold_ids, user)
    visible = sold_ids - restricted
    profits = order_cashflow_profit_by_order(session, order_ids=visible)
    for item in orders:
        item["profit"] = to_money(profits.get(item["order_id"], Decimal("0.00"))) if item["order_id"] in visible else None
    return sum(profits.values(), Decimal("0.00")), restricted


def _build_overview(
    orders: list[dict[str, Any]], cumulative_profit: Decimal, restricted: bool,
    paid_total: Decimal | None, receivable_total: Decimal | None, remaining_total: Decimal | None,
    overdue_period_count: int | None,
) -> dict[str, Any]:
    return {
        "order_count": len(orders),
        "active_order_count": sum(
            item["status"] in {OrderStatus.ACTIVE.value, OrderStatus.INSTALLMENT.value}
            for item in orders
        ),
        "completed_order_count": sum(
            item["status"] == OrderStatus.COMPLETED.value for item in orders
        ),
        "cancelled_order_count": sum(
            item["status"] == OrderStatus.CANCELLED.value for item in orders
        ),
        "last_trade_date": max((item["trade_date"] for item in orders), default=None),
        "cumulative_profit": None if restricted else to_money(cumulative_profit),
        "installment_paid_total": paid_total,
        "installment_receivable_total": receivable_total,
        "installment_remaining_total": remaining_total,
        "overdue_period_count": overdue_period_count,
    }


def get_customer_detail(
    session: Session, customer_id: int, user: CurrentUser | None = None
) -> dict[str, Any]:
    """返回客户详情页四个页签所需的聚合数据（CUS-01-03）。

    订单、分期金额和逾期数均从业务事实表实时汇总；这里不保存任何手工汇总值。
    """
    customer = get_customer(session, customer_id, user)
    orders, sold_ids = _load_customer_orders(session, customer, user)
    if user is None or user.has(PERM_INSTALLMENT_READ):
        order_ids = [item["order_id"] for item in orders]
        installment_items, paid_total, receivable_total, remaining_total, overdue_period_count = _load_installment_items(
            session, order_ids, orders, customer_id,
        )
    else:
        installment_items = []
        paid_total = receivable_total = remaining_total = overdue_period_count = None
    audit_items = _load_audit_items(session, customer)
    cumulative_profit, restricted = _attach_order_profits(session, orders, sold_ids, user)
    return {
        "overview": _build_overview(
            orders, cumulative_profit, restricted, paid_total, receivable_total,
            remaining_total, overdue_period_count,
        ),
        "business": orders,
        "installments": installment_items,
        "audit": audit_items,
    }
