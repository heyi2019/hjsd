"""订单列表客户的批量读取及日常导出显示。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.parties import Customer, OrderCustomerRole

_ROLE_LABELS = {
    "SELLER": "卖家", "BUYER": "买家", "CONSIGNOR": "寄售方",
    "PEER": "同行", "SUPPLIER": "供货方", "PLATFORM": "平台",
    "INSTALLMENT_CUSTOMER": "分期客户",
}


def format_order_customers(customers: list[dict[str, str]] | None) -> str:
    return " · ".join(f"{_ROLE_LABELS.get(item['role'], item['role'])} {item['name']}" for item in (customers or []))


def order_customers_by_order(db: Session, order_ids: list[int]) -> dict[int, list[dict[str, str]]]:
    if not order_ids:
        return {}
    rows = db.execute(
        select(OrderCustomerRole.order_id, OrderCustomerRole.role, Customer.display_name)
        .join(Customer, Customer.id == OrderCustomerRole.customer_id)
        .where(OrderCustomerRole.order_id.in_(order_ids))
        .order_by(OrderCustomerRole.id)
    ).all()
    result: dict[int, list[dict[str, str]]] = {}
    for order_id, role, name in rows:
        result.setdefault(order_id, []).append({"role": role, "name": name})
    return result
