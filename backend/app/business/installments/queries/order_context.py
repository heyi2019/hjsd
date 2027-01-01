"""合约关联的订单、账号、换绑快照及可见还款人。"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence

from sqlalchemy import Integer, any_, cast, false, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.core.security import PERM_CUSTOMER_READ, CurrentUser
from app.domain.foundation import AuditLog
from app.domain.parties import Customer, OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.order_classification import BUSINESS_CLASSIFICATION
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.orders.installment_customers import REPAYMENT_ROLES, installment_payers
from app.shared.scope import owner_scope_filter


def visible_customer_condition(session: Session, user: CurrentUser | None):
    """还款人档案与订单独立授权，列表、导出及幂等回放共用。"""
    if user is None:
        return None
    if not user.has(PERM_CUSTOMER_READ):
        return false()
    return owner_scope_filter(Customer.owner_id, user, session)


def binding_context(order: Order, account_phone: str | None) -> dict[str, str | None]:
    """交付明确清空的值不能回退到库存或旧快照。列表与写入版本校验共用。"""
    snapshot = order.account_snapshot or {}
    delivery = order.form_extra or {}
    return {
        "bound_phone": delivery.get("sell_bound_phone", account_phone or snapshot.get("bound_phone")),
        "bound_phone_owner": delivery.get("sell_bound_phone_owner", snapshot.get("bound_phone_owner")),
    }


def installment_order_context(
    session: Session,
    orders: list[Order],
    items: Sequence[Installment] | None = None,
    *, accounts: dict[int, Account] | None = None,
    user: CurrentUser | None = None, audits: dict[str, list[AuditLog]] | None = None,
) -> dict[int, dict[str, object]]:
    """传入合约时按合约 ID 组装；未建约时仅按订单 ID 组装。"""
    if not orders:
        return {}

    order_ids = [order.id for order in orders]
    if accounts is None:
        account_ids = [order.account_id for order in orders if order.account_id is not None]
        accounts = {
            account.id: account
            for account in session.execute(
                select(Account.id, Account.game_type, Account.game_account, Account.bound_phone)
                .where(Account.id == any_(cast(account_ids, ARRAY(Integer))))
            ).all()
        } if account_ids else {}

    party_names: dict[int, dict[str, list[dict[str, object]]]] = defaultdict(lambda: defaultdict(list))
    if items is not None:
        payers = installment_payers(
            Installment.id == any_(cast([item.id for item in items], ARRAY(Integer))),
            order_ids=order_ids,
        ).subquery()
        role_order = payers.c.role_id
        party_query = (
            select(payers.c.contract_id, payers.c.role, Customer.id, Customer.display_name)
            .select_from(payers)
            .join(Customer, Customer.id == payers.c.customer_id)
        )
    else:
        role_order = OrderCustomerRole.id
        party_query = (
            select(OrderCustomerRole.order_id, OrderCustomerRole.role, Customer.id, Customer.display_name)
            .join(Customer, Customer.id == OrderCustomerRole.customer_id)
            .where(OrderCustomerRole.order_id == any_(cast(order_ids, ARRAY(Integer))),
                   OrderCustomerRole.role.in_(REPAYMENT_ROLES))
        )
    scope = visible_customer_condition(session, user)
    if scope is not None:
        party_query = party_query.where(scope)
    for key, role, customer_id, name in session.execute(party_query.order_by(role_order)):
        party_names[key][role].append({"id": customer_id, "name": name})
    parties = {
        order_id: names.get("INSTALLMENT_CUSTOMER") or names["BUYER"]
        for order_id, names in party_names.items()
    }

    archived = {}
    cancelled = [item for item in items or () if item.status == "CANCELLED"]
    if cancelled:
        actions = ("INSTALLMENT_CREATE", "INSTALLMENT_CANCEL")
        if audits is None:
            audits = defaultdict(list)
            for log in session.scalars(select(AuditLog).where(
                AuditLog.entity_type == "installment", AuditLog.entity_id.in_([item.inst_no for item in cancelled]),
                AuditLog.action.in_(actions),
            ).order_by(AuditLog.id)):
                audits[log.entity_id].append(log)
        for item in cancelled:
            for log in reversed(audits.get(item.inst_no, ())):
                if log.team_id == item.team_id and log.action in actions:
                    snapshot = log.after_json or {}
                    archived[item.id] = snapshot.get("bound_phone"), snapshot.get("bound_phone_owner")
                    break
    result: dict[int, dict[str, object]] = {}
    by_id = {order.id: order for order in orders}
    for row in (orders if items is None else items):
        order = by_id[row.order_id] if items is not None else row
        account = accounts.get(order.account_id)
        snapshot = order.account_snapshot or {}
        result[row.id] = {
            "id": order.id,
            "order_no": order.order_no,
            "order_type": order.order_type,
            "trade_date": order.trade_date,
            "account_game_type": (account.game_type if account else None) or snapshot.get("game_type"),
            "account_game_account": (account.game_account if account else None) or snapshot.get("game_account"),
            "account_business_mode": BUSINESS_CLASSIFICATION.get(order.order_type, {}).get("business_mode") if account else None,
            "party_name": "、".join(str(item["name"]) for item in parties[row.id]) if row.id in parties else None,
            "party_customers": parties.get(row.id, []),
            **binding_context(order, account.bound_phone if account else None),
        }
        if items is not None and row.status == "CANCELLED":
            result[row.id]["bound_phone"], result[row.id]["bound_phone_owner"] = archived.get(row.id, (None, None))
    return result
