from __future__ import annotations

from sqlalchemy import Integer, any_, cast, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.customers.shared.list_profit import list_profits
from app.domain.parties import Customer, OrderCustomerRole
from app.domain.trade_models.order import Order

from app.core.security import (
    PERM_CUSTOMER_READ,
    CurrentUser,
)
from app.customers.shared.party_fields import CUSTOMER_CONTACT_FIELDS, to_customer_out
from .customer_schemas import CustomerOut
from app.shared.user_identity import actor_display_names
from app.customers.profiles.customer_detail import get_customer_activity_summary
from app.customers.profiles.customer_ops.queries import get_customer_wechat_uids


def customer_output(db: Session, customer: Customer, user: CurrentUser) -> dict:
    row = customer_rows(db, [customer], user)[0]
    uids = get_customer_wechat_uids(db, [customer.id], user)
    return {**row, "wechat_uids": uids.get(customer.id, [])}


def customer_rows(db: Session, customers, user: CurrentUser) -> list[dict]:
    activity = get_customer_activity_summary(db, [item.id for item in customers], user=user) if user.has(PERM_CUSTOMER_READ) else {}
    names = actor_display_names(db, [item.created_by for item in customers if item.created_by])
    rows = [to_customer_out(item, activity_summary=activity.get(item.id), creator_names=names) for item in customers]
    if not user.can_read_customer_contacts():
        for row in rows:
            row["restricted_revision"] = CustomerOut.model_validate(row).revision
            for key in CUSTOMER_CONTACT_FIELDS:
                row.pop(key, None)
    return rows


def customer_list_rows(db: Session, customers, user: CurrentUser) -> list[dict]:
    """列表与导出共用同一可见订单范围和金额权限，受限金额保留为空。"""
    links = select(OrderCustomerRole.customer_id, Order.id).join(
        Order, Order.id == OrderCustomerRole.order_id
    ).where(OrderCustomerRole.customer_id == any_(cast([item.id for item in customers], ARRAY(Integer))))
    profits = list_profits(db, links, user)
    return [{**row, "cumulative_profit": profits.get(row["id"], 0)}
            for row in customer_rows(db, customers, user)]
