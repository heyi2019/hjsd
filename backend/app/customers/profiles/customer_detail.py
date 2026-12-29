"""customers.customer_detail：客户详情聚合与活动摘要。"""
from __future__ import annotations

from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from sqlalchemy import Integer, any_, cast, func, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import PERM_INSTALLMENT_READ, CurrentUser
from app.shared.scope import owner_scope_filter
from app.domain.enums import OrderStatus
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.order import Order, OrderEvent

from app.customers.profiles.customer_ops.queries import get_customer
from .customer_ops.detail_orders import load_customer_orders
from .customer_ops.detail_installments import load_installment_items
from .customer_ops.detail_audit import load_audit_items
from .customer_ops.detail_profits import attach_order_profits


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
    orders, sold_ids = load_customer_orders(session, customer, user)
    if user is None or user.has(PERM_INSTALLMENT_READ):
        order_ids = [item["order_id"] for item in orders]
        installment_items, paid_total, receivable_total, remaining_total, overdue_period_count = load_installment_items(
            session, order_ids, orders, customer_id,
        )
    else:
        installment_items = []
        paid_total = receivable_total = remaining_total = overdue_period_count = None
    audit_items = load_audit_items(session, customer, user)
    cumulative_profit, restricted = attach_order_profits(session, orders, sold_ids, user)
    return {
        "overview": _build_overview(
            orders, cumulative_profit, restricted, paid_total, receivable_total,
            remaining_total, overdue_period_count,
        ),
        "business": orders,
        "installments": installment_items,
        "audit": audit_items,
    }
