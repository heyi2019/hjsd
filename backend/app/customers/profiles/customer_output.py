from __future__ import annotations

from sqlalchemy.orm import Session

from app.customers.shared.list_profit import profits_for_visible_pairs
from app.domain.parties import Customer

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


def customer_rows(db: Session, customers, user: CurrentUser, *, activity=None) -> list[dict]:
    if not user.has(PERM_CUSTOMER_READ):
        activity = {}
    elif activity is None:
        activity = get_customer_activity_summary(db, [item.id for item in customers], user=user)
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
    pairs: list[tuple[int, int]] = []
    activity = get_customer_activity_summary(db, [item.id for item in customers], user=user, profit_pairs=pairs)
    profits = profits_for_visible_pairs(db, pairs, user)
    rows = customer_rows(db, customers, user, activity=activity)
    for row in rows:
        row["cumulative_profit"] = profits.get(row["id"], 0)
    return rows
