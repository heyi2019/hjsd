"""业务台账与资金流水共用的订单关联方查询，按权限及客户数据范围过滤。"""
from sqlalchemy import or_, select

from app.core.like_pattern import like_contains
from app.core.security import PERM_COUNTERPARTY_READ, PERM_CUSTOMER_READ
from app.domain.parties import Counterparty, Customer, OrderCounterpartyRole, OrderCustomerRole
from app.shared.scope import owner_scope_filter


def order_party_keyword_conditions(session, order_id, keyword, user, *, include_source: bool, customer_filter=None):
    pattern, escape = like_contains(keyword)

    def matches(party, number):
        # 业务台账支持按来源搜索，资金流水仅匹配名称和编号。
        fields = (party.display_name, number, party.source) if include_source else (party.display_name, number)
        return or_(*(field.ilike(pattern, escape=escape) for field in fields))

    conditions = []
    if user is None or user.has(PERM_CUSTOMER_READ):
        customer = select(OrderCustomerRole.id).join(Customer, Customer.id == OrderCustomerRole.customer_id).where(
            OrderCustomerRole.order_id == order_id,
            matches(Customer, Customer.customer_no),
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
            matches(Counterparty, Counterparty.counterparty_no),
        ).exists())
    return conditions
