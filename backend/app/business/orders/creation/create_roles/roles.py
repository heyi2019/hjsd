"""为已有订单追加客户或合作方角色。"""
from __future__ import annotations

from sqlalchemy import and_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.shared.orders.order_access import assert_orders_visible, get_order
from app.shared.orders.installment_customers import REPAYMENT_ROLES, customer_snapshot, sale_customer_query
from app.shared.orders.order_sale import latest_posted_sale
from app.shared.audit import record_audit
from app.customers.counterparty.counterparties import assert_counterparty_usable
from app.customers.profiles.customer_merge import assert_customer_usable
from app.domain.parties import OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.business.orders._shared import _validate_participant_roles


def _link_current_sale(session: Session, order: Order, customer_id: int, role: str, actor: str) -> None:
    """售出后补录的客户只归本次售出。角色已在旧合约存在时，仍可明确关联本次。"""
    if order.status not in ("INSTALLMENT", "COMPLETED"):
        return
    contract, event = session.execute(
        select(Installment.inst_no, latest_posted_sale(OrderEvent.event_no).scalar_subquery())
        .select_from(Order).outerjoin(Installment, and_(
            Installment.order_id == Order.id, Installment.status != "CANCELLED",
        )).where(Order.id == order.id)
    ).one()
    if not (contract or event):
        return
    buyers = {(buyer, kind) for _, buyer, kind in session.execute(
        sale_customer_query().where(OrderCustomerRole.order_id == order.id)
    )}
    if (customer_id, role) not in buyers:
        record_audit(session, action="ORDER_UPDATE", entity_type="installment" if contract else "order_event",
                     entity_id=contract or event, actor=actor, reason="补关联本次售出客户",
                     before=customer_snapshot(buyers), after=customer_snapshot(buyers | {(customer_id, role)}))


def add_customer_role(
    session: Session, order_id: int, customer_id: int, role: str, *,
    actor: str, user: CurrentUser | None = None,
) -> Order:
    """向已有订单追加客户角色（按 order_id+customer_id+role 去重）；

    用于库存售出时把买家挂到来源单——来源单在入库时已建档，售出不再新建订单。
    """
    order = get_order(session, order_id, user)
    # 与建单同一套参与方护栏：角色合法、符合订单类型白名单、客户仍可用。
    # 缺任一校验都会让「售后追挂买家」绕过停用/合并客户与角色白名单。
    _validate_participant_roles(order.order_type, [(customer_id, role)], [])
    assert_customer_usable(session, customer_id, user=user)
    session.flush()
    inserted = session.scalar(
        insert(OrderCustomerRole).values(order_id=order_id, customer_id=customer_id, role=role)
        .on_conflict_do_nothing(index_elements=["order_id", "customer_id", "role"])
        .returning(OrderCustomerRole.id)
    )
    if inserted is not None:
        record_audit(session, action="ORDER_UPDATE", entity_type="order_participant", entity_id=order.order_no,
                     actor=actor, after={"entity_type": "customer", "entity_id": customer_id, "role": role})
    if role in REPAYMENT_ROLES:
        # 先让关联表唯一键处理并发重复提交，再串行合并本次售出的客户。
        # NO KEY UPDATE 与其他新增角色的外键锁兼容。等待期间订单可能已交接或回库。
        order = session.scalars(select(Order).where(Order.id == order_id)
                                .with_for_update(key_share=True).execution_options(populate_existing=True)).one()
        assert_orders_visible(session, [order], user)
        _link_current_sale(session, order, customer_id, role, actor)
    return order


def add_counterparty_role(
    session: Session, order_id: int, counterparty_id: int, role: str, *,
    actor: str, user: CurrentUser | None = None,
) -> Order:
    """向已有订单追加合作方角色（详情编辑使用）。"""
    order = get_order(session, order_id, user)
    _validate_participant_roles(order.order_type, [], [(counterparty_id, role)])
    assert_counterparty_usable(session, counterparty_id)
    session.flush()

    inserted = session.scalar(
        insert(OrderCounterpartyRole).values(order_id=order_id, counterparty_id=counterparty_id, role=role)
        .on_conflict_do_nothing(index_elements=["order_id", "counterparty_id", "role"])
        .returning(OrderCounterpartyRole.id)
    )
    if inserted is not None:
        record_audit(session, action="ORDER_UPDATE", entity_type="order_participant", entity_id=order.order_no,
                     actor=actor, after={"entity_type": "counterparty", "entity_id": counterparty_id, "role": role})
    return order
