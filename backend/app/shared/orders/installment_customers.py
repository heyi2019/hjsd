"""分期列表、参与方检索及客户详情共用的合约客户范围。"""
from sqlalchemy import and_, cast, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import aliased

from app.domain.foundation import AuditLog
from app.domain.parties import Customer, OrderCustomerRole
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import OrderEvent

REPAYMENT_ROLES = ("INSTALLMENT_CUSTOMER", "BUYER")


def repeated_sale_condition(order_id):
    """全款退款后转分期也属于再售，不能只统计分期合约。"""
    return select(OrderEvent.id).where(
        OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True),
    ).offset(1).correlate(Installment).exists()


def installment_customer_condition():
    """套用在已按订单关联的客户角色上。售出方等非还款角色仍按整单关联。"""
    role = OrderCustomerRole
    log = aliased(AuditLog)
    snapshot = cast(select(log.after_json["customer_ids"]).where(
        log.entity_type == "installment", log.entity_id == Installment.inst_no,
        log.team_id.is_not_distinct_from(Installment.team_id), log.action == "INSTALLMENT_CREATE",
    ).order_by(log.id.desc()).limit(1).correlate(Installment).scalar_subquery(), JSONB)
    sibling = aliased(Installment)
    multiple = select(sibling.id).where(
        sibling.order_id == Installment.order_id, sibling.id != Installment.id,
    ).correlate(Installment).exists()
    # 客户可连续合并。角色会迁移或去重，审计仍保留来源客户 ID。
    source = aliased(Customer)
    ancestors = select(source.id).where(source.merged_into_id == role.customer_id).correlate(role).cte(
        recursive=True, nesting=True,
    )
    ancestors = ancestors.union(select(source.id).join(ancestors, source.merged_into_id == ancestors.c.id))
    merged = select(ancestors.c.id).where(
        snapshot.contains(func.jsonb_build_array(ancestors.c.id)),
    ).correlate(Installment).exists()
    # 仅一次售出时保留订单上后续补录的还款人；多份旧约缺少明确归属时不猜测。
    return or_(role.role.not_in(REPAYMENT_ROLES), and_(~multiple, ~repeated_sale_condition(Installment.order_id)),
               snapshot.contains(func.jsonb_build_array(role.customer_id)), merged)
