"""分期列表、参与方检索、客户详情及经营分析共用的售出客户范围。"""
from sqlalchemy import Integer, String, and_, any_, cast, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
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


def customer_snapshot(pairs) -> dict:
    """ID 保持旧审计格式，角色按当次售出留存，避免之后补录其他角色改变优先级。"""
    records = set(pairs)
    return {
        "customer_ids": sorted({key for key, _ in records}),
        "customer_roles": {role: sorted(key for key, value in records if value == role) for role in REPAYMENT_ROLES},
    }


def _snapshots(entity, number, kind, actions):
    """按单据和工作室查找客户快照，空数组也是有效快照。"""
    log = aliased(AuditLog)
    # 新快照明确区分买家、分期客户。旧快照只有客户 ID，仍按现存关联和合并历史识别。
    ids = func.coalesce(
        func.jsonb_extract_path(cast(log.after_json["customer_roles"], JSONB), cast(OrderCustomerRole.role, String)),
        cast(log.after_json["customer_ids"], JSONB),
    )
    return select(ids).where(
        log.entity_type == kind, log.entity_id == number, log.team_id.is_not_distinct_from(entity.team_id),
        log.action.in_(actions), log.after_json["customer_ids"].is_not(None),
    ).order_by(log.id.desc()).limit(1).correlate(entity, OrderCustomerRole)


def _customer_ancestors():
    # 客户可连续合并。角色会迁移或去重，审计仍保留来源客户 ID。
    source = aliased(Customer)
    ancestors = select(source.id).where(
        source.merged_into_id == OrderCustomerRole.customer_id,
    ).correlate(OrderCustomerRole).cte(recursive=True, nesting=True)
    return ancestors.union(
        select(source.id).join(ancestors, source.merged_into_id == ancestors.c.id)
    )


def _matches_snapshot(entity, number, kind, actions):
    role = OrderCustomerRole
    snapshot = cast(_snapshots(entity, number, kind, actions).scalar_subquery(), JSONB)
    ancestors = _customer_ancestors()
    merged = select(ancestors.c.id).where(
        snapshot.contains(func.jsonb_build_array(ancestors.c.id)),
    ).correlate(entity).exists()
    return or_(snapshot.contains(func.jsonb_build_array(role.customer_id)), merged)


def _legacy_addition():
    """旧合约没有终止名单时，只认建约后、终止前实际写入的同单补关联。"""
    created, ended, linked = aliased(AuditLog), aliased(AuditLog), aliased(AuditLog)
    role = OrderCustomerRole
    order = aliased(Order)
    recorded = linked.after_json["entity_id"].as_string()
    ancestors = _customer_ancestors()
    return select(linked.id).select_from(order).join(
        linked, and_(linked.entity_type == "order_participant", linked.entity_id == order.order_no,
                     linked.team_id.is_not_distinct_from(order.team_id), linked.action == "ORDER_UPDATE"),
    ).join(created, and_(
        created.entity_type == "installment", created.entity_id == Installment.inst_no,
        created.team_id.is_not_distinct_from(Installment.team_id), created.action == "INSTALLMENT_CREATE",
        created.id < linked.id,
    )).join(ended, and_(
        ended.entity_type == "installment", ended.entity_id == Installment.inst_no,
        ended.team_id.is_not_distinct_from(Installment.team_id), ended.action == "INSTALLMENT_CANCEL",
        ended.id > linked.id, ended.after_json["customer_ids"].is_(None),
    )).where(
        order.id == Installment.order_id, linked.after_json["entity_type"].as_string() == "customer",
        or_(recorded == cast(role.customer_id, String), recorded.in_(select(cast(ancestors.c.id, String)))),
        linked.after_json["role"].as_string() == role.role,
    ).correlate(Installment, role).exists()


def installment_customer_condition(*, batch_orders=None):
    """套用在已按订单关联的客户角色上。售出方等非还款角色仍按整单关联。"""
    sibling = aliased(Installment)
    if batch_orders is None:
        multiple = select(sibling.id).where(
            sibling.order_id == Installment.order_id, sibling.id != Installment.id,
        ).correlate(Installment).exists()
    else:
        # 在整份历史中判断同单多次建约，不可仅统计当前页的合约或排除已终止记录。
        multiple = Installment.order_id.in_(
            select(sibling.order_id).where(sibling.order_id == batch_orders)
            .group_by(sibling.order_id).having(func.count() > 1)
        )
    if batch_orders is None:
        repeated = repeated_sale_condition(Installment.order_id)
    else:
        # 一次取齐本页所有重复售出的订单，保留全款退款转分期的历史。
        sale = aliased(OrderEvent)
        repeated = Installment.order_id.in_(
            select(sale.order_id).where(sale.order_id == batch_orders, sale.event_type == "SELL",
                                        sale.is_posted.is_(True))
            .group_by(sale.order_id).having(func.count() > 1)
        )
    # 仅在履行的首次售出兼容整单补录。已终止合约不可套用后来全款再售时的客户。
    return or_(and_(Installment.status != "CANCELLED", ~multiple, ~repeated),
               and_(Installment.status == "CANCELLED", _legacy_addition()),
               _matches_snapshot(Installment, Installment.inst_no, "installment",
                                 ("INSTALLMENT_CREATE", "INSTALLMENT_CANCEL", "ORDER_UPDATE")))


def installment_payers(*conditions, order_ids: list[int] | None = None):
    """先在合约内选还款角色，再由调用方按档案权限或关键字筛选，不能因无权查看而换人。"""
    role = OrderCustomerRole
    batch_orders = any_(cast(order_ids, ARRAY(Integer))) if order_ids is not None else None
    if batch_orders is not None:
        conditions = (*conditions, role.order_id == batch_orders)
    is_payer = role.role == "INSTALLMENT_CUSTOMER"
    candidates = (
        select(Installment.id.label("contract_id"), role.id.label("role_id"), role.customer_id, role.role,
               is_payer.label("is_payer"), func.bool_or(is_payer).over(partition_by=Installment.id).label("has_payer"))
        .select_from(Installment).join(role, role.order_id == Installment.order_id)
        .where(*conditions, role.role.in_(REPAYMENT_ROLES),
               installment_customer_condition(batch_orders=batch_orders))
    ).subquery()
    return select(candidates.c.contract_id, candidates.c.role_id, candidates.c.customer_id, candidates.c.role).where(
        or_(candidates.c.is_payer, ~candidates.c.has_payer),
    )


def installment_customer_snapshot(session: Session, installment_id: int) -> dict:
    """终止时固定当次仍有效的客户，避免再售新角色和已解绑旧角色混入。"""
    role = OrderCustomerRole
    return customer_snapshot(session.execute(
        select(role.customer_id, role.role).join(Installment, Installment.order_id == role.order_id)
        .where(Installment.id == installment_id, role.role.in_(REPAYMENT_ROLES), installment_customer_condition())
    ))


def sale_customer_query():
    """有效合约按合约归属，全款再售按最后一笔售出归属，单次售出兼容历史订单角色。"""
    role = OrderCustomerRole
    full_sale = or_(
        and_(~repeated_sale_condition(role.order_id), ~cancelled_installment_condition(role.order_id)),
        _matches_snapshot(OrderEvent, OrderEvent.event_no, "order_event", ("EVENT_POST", "ORDER_UPDATE")),
    )
    return (
        select(role.order_id, role.customer_id, role.role).select_from(role)
        .join(Order, Order.id == role.order_id)
        .outerjoin(Installment, and_(Installment.order_id == Order.id, Installment.status != "CANCELLED"))
        .outerjoin(OrderEvent, OrderEvent.id == latest_posted_sale(OrderEvent.id).scalar_subquery())
        .where(role.role.in_(REPAYMENT_ROLES),
               or_(and_(Installment.id.is_not(None), installment_customer_condition()),
                   and_(Installment.id.is_(None), full_sale)))
    )
