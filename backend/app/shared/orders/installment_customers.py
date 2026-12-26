"""分期列表、参与方检索、客户详情及经营分析共用的售出客户范围。"""
from sqlalchemy import and_, cast, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session, aliased

from app.domain.foundation import AuditLog
from app.domain.parties import Customer, OrderCustomerRole
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.order_sale import latest_posted_sale

REPAYMENT_ROLES = ("INSTALLMENT_CUSTOMER", "BUYER")


def cancelled_installment_condition(order_id):
    """旧订单缺失原售出事件时，已终止合约仍是曾经售出的依据。"""
    previous = aliased(Installment)
    return select(previous.id).where(
        previous.order_id == order_id, previous.status == "CANCELLED",
    ).correlate(OrderCustomerRole).exists()


def repeated_sale_condition(order_id):
    """全款退款后转分期也属于再售，不能只统计分期合约。"""
    sale = aliased(OrderEvent)
    return select(sale.id).where(
        sale.order_id == order_id, sale.event_type == "SELL", sale.is_posted.is_(True),
    ).offset(1).correlate(Installment, OrderCustomerRole).exists()


def _snapshots(entity, number, kind, actions):
    """按单据和工作室查找客户快照，空数组也是有效快照。"""
    log = aliased(AuditLog)
    return select(log.after_json["customer_ids"]).where(
        log.entity_type == kind, log.entity_id == number, log.team_id.is_not_distinct_from(entity.team_id),
        log.action.in_(actions), log.after_json["customer_ids"].is_not(None),
    ).order_by(log.id.desc()).limit(1).correlate(entity)


def _matches_snapshot(entity, number, kind, actions):
    role = OrderCustomerRole
    snapshot = cast(_snapshots(entity, number, kind, actions).scalar_subquery(), JSONB)
    # 客户可连续合并。角色会迁移或去重，审计仍保留来源客户 ID。
    source = aliased(Customer)
    ancestors = select(source.id).where(source.merged_into_id == role.customer_id).correlate(role).cte(
        recursive=True, nesting=True,
    )
    ancestors = ancestors.union(select(source.id).join(ancestors, source.merged_into_id == ancestors.c.id))
    merged = select(ancestors.c.id).where(
        snapshot.contains(func.jsonb_build_array(ancestors.c.id)),
    ).correlate(entity).exists()
    return or_(snapshot.contains(func.jsonb_build_array(role.customer_id)), merged)


def installment_customer_condition():
    """套用在已按订单关联的客户角色上。售出方等非还款角色仍按整单关联。"""
    sibling = aliased(Installment)
    multiple = select(sibling.id).where(
        sibling.order_id == Installment.order_id, sibling.id != Installment.id,
    ).correlate(Installment).exists()
    # 已终止且留存快照时，回库期间新增的角色也不能追挂到旧合约。
    frozen = _snapshots(Installment, Installment.inst_no, "installment", ("INSTALLMENT_CANCEL",)).exists()
    # 仅一次售出时兼容旧单补录；多份旧约缺少明确归属时不猜测。
    return or_(OrderCustomerRole.role.not_in(REPAYMENT_ROLES),
               and_(~multiple, ~repeated_sale_condition(Installment.order_id),
                    or_(Installment.status != "CANCELLED", ~frozen)),
               _matches_snapshot(Installment, Installment.inst_no, "installment",
                                 ("INSTALLMENT_CREATE", "INSTALLMENT_CANCEL", "ORDER_UPDATE")))


def installment_customer_ids(session: Session, installment_id: int) -> list[int]:
    """终止时固定当次仍有效的客户，避免再售新角色和已解绑旧角色混入。"""
    role = OrderCustomerRole
    return list(session.scalars(
        select(role.customer_id).join(Installment, Installment.order_id == role.order_id)
        .where(Installment.id == installment_id, role.role.in_(REPAYMENT_ROLES), installment_customer_condition())
        .distinct().order_by(role.customer_id)
    ))


def sale_customer_query():
    """有效合约按合约归属，全款再售按最后一笔售出归属，单次售出兼容历史订单角色。"""
    role = OrderCustomerRole
    full_sale = or_(
        and_(~repeated_sale_condition(role.order_id), ~cancelled_installment_condition(role.order_id)),
        _matches_snapshot(OrderEvent, OrderEvent.event_no, "order_event", ("EVENT_POST", "ORDER_UPDATE")),
    )
    return (
        select(role.order_id, role.customer_id).select_from(role)
        .join(Order, Order.id == role.order_id)
        .outerjoin(Installment, and_(Installment.order_id == Order.id, Installment.status != "CANCELLED"))
        .outerjoin(OrderEvent, OrderEvent.id == latest_posted_sale(OrderEvent.id).scalar_subquery())
        .where(role.role.in_(REPAYMENT_ROLES),
               or_(and_(Installment.id.is_not(None), installment_customer_condition()),
                   and_(Installment.id.is_(None), full_sale)))
    )
