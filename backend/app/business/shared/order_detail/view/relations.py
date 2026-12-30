"""订单详情的参与方、返点和扩展字段查询。"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from sqlalchemy import String, any_, cast, literal, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.domain.parties import Customer, Counterparty, OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.order import Order
from app.domain.trade_models.form_config import OrderFormField
from app.shared.orders.rebate_links import rebate_timestamps
from app.shared.orders.rebate_postings import posted_rebates

from .execution_schemas import ExecutionCounterpartyOut, ExecutionCustomerOut, ExecutionRebateOut


@dataclass(frozen=True)
class DetailRelations:
    order_extra_values: dict[int, dict[str, object]]
    field_defs_by_type: dict[str, dict[str, Any]]
    customers_by_order: dict[int, list[ExecutionCustomerOut]]
    counterparties_by_order: dict[int, list[ExecutionCounterpartyOut]]
    rebates_by_order: dict[int, list[ExecutionRebateOut]]


def load_relations(db: Session, orders: list[Order], *, include_rebates: bool = True) -> DetailRelations:
    order_ids = [order.id for order in orders]
    order_extra_values = {order.id: dict(order.form_extra or {}) for order in orders}
    # 详情只展开已保存的额外字段，订单编辑所需的完整表单由配置接口提供。
    field_keys = {key for values in order_extra_values.values() for key in values}
    field_defs = list(db.scalars(
        select(OrderFormField).where(
            OrderFormField.order_type_code.in_({order.order_type for order in orders}),
            OrderFormField.is_active.is_(True),
            OrderFormField.field_key == any_(cast(list(field_keys), ARRAY(String))),
        )
    ).all()) if field_keys else []
    field_defs_by_type: dict[str, dict[str, Any]] = {}
    for definition in field_defs:
        field_defs_by_type.setdefault(definition.order_type_code, {})[definition.field_key] = definition

    customers_by_order: dict[int, list[ExecutionCustomerOut]] = {}
    counterparties_by_order: dict[int, list[ExecutionCounterpartyOut]] = {}
    rebates_by_order: dict[int, list[ExecutionRebateOut]] = {}
    if not order_ids:
        return DetailRelations(order_extra_values, field_defs_by_type, customers_by_order, counterparties_by_order, rebates_by_order)

    # 两类参与方只读展示所需字段。保留同一人多个角色，按各自关联记录的创建顺序展示。
    customers = (
        select(literal(True).label("is_customer"), OrderCustomerRole.id.label("role_id"),
               OrderCustomerRole.order_id, OrderCustomerRole.role, Customer.id, Customer.display_name)
        .join(Customer, Customer.id == OrderCustomerRole.customer_id)
        .where(OrderCustomerRole.order_id.in_(order_ids))
    )
    counterparties = (
        select(literal(False), OrderCounterpartyRole.id, OrderCounterpartyRole.order_id,
               OrderCounterpartyRole.role, Counterparty.id, Counterparty.display_name)
        .join(Counterparty, Counterparty.id == OrderCounterpartyRole.counterparty_id)
        .where(OrderCounterpartyRole.order_id.in_(order_ids))
    )
    for customer, _, order_id, role, party_id, name in db.execute(
        customers.union_all(counterparties).order_by("role_id")
    ):
        if customer:
            customers_by_order.setdefault(order_id, []).append(
                ExecutionCustomerOut(id=party_id, display_name=name, role=role)
            )
        else:
            counterparties_by_order.setdefault(order_id, []).append(
                ExecutionCounterpartyOut(id=party_id, display_name=name, role=role)
            )
    rebates = posted_rebates(db, order_ids) if include_rebates else []
    timestamps = rebate_timestamps(db, rebates)
    for rebate in rebates:
        rebates_by_order.setdefault(rebate.source_order_id, []).append(
            ExecutionRebateOut(
                id=rebate.id,
                rebate_no=rebate.rebate_no,
                rebate_type=rebate.rebate_type,
                channel=rebate.channel,
                amount=rebate.amount,
                collected_on=rebate.collected_on,
                collected_at=timestamps[rebate.rebate_no],
            )
        )
    return DetailRelations(order_extra_values, field_defs_by_type, customers_by_order, counterparties_by_order, rebates_by_order)
