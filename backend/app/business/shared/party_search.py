"""订单关联方的关键词条件，沿用关联方的读取权限和客户数据范围。"""
from sqlalchemy import or_, select

from app.core.like_pattern import like_contains
from app.core.security import PERM_COUNTERPARTY_READ, PERM_CUSTOMER_READ
from app.domain.parties import Counterparty, Customer, OrderCounterpartyRole, OrderCustomerRole
from app.shared.scope import owner_scope_filter


def order_party_keyword_conditions(session, order_id, keyword, user, *, customer_filter=None):
    pattern, escape = like_contains(keyword)
    conditions = []
    if user is None or user.has(PERM_CUSTOMER_READ):
        customer = select(OrderCustomerRole.id).join(Customer, Customer.id == OrderCustomerRole.customer_id).where(
            OrderCustomerRole.order_id == order_id,
            or_(Customer.display_name.ilike(pattern, escape=escape),
                Customer.customer_no.ilike(pattern, escape=escape), Customer.source.ilike(pattern, escape=escape)),
        )
        if customer_filter is not None:
            customer = customer.where(customer_filter)
        if user is not None:
            scope = owner_scope_filter(Customer.owner_id, user, session)
            if scope is not None:
                customer = customer.where(scope)
        conditions.append(customer.exists())
    if user is None or user.has(PERM_COUNTERPARTY_READ):
        conditions.append(select(OrderCounterpartyRole.id).join(
            Counterparty, Counterparty.id == OrderCounterpartyRole.counterparty_id,
        ).where(
            OrderCounterpartyRole.order_id == order_id,
            or_(Counterparty.display_name.ilike(pattern, escape=escape),
                Counterparty.counterparty_no.ilike(pattern, escape=escape), Counterparty.source.ilike(pattern, escape=escape)),
        ).exists())
    return conditions
