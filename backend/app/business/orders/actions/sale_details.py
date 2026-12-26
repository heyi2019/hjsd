"""售出时将买家与交付资料写入当前事务。"""
from collections.abc import Mapping

from app.domain.enums import CONSIGNMENT_ORDER_TYPE
from sqlalchemy.orm import Session

from app.core.errors import PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_ORDER_UPDATE
from app.shared.orders.order_access import get_order
from app.business.orders.creation.create_roles.roles import add_customer_role
from app.business.shared.delivery_fields import DELIVERY_FIELDS
from app.business.orders.participants import resolve_customer_role
from app.business.orders.participant_schema import CustomerDraftInput


def sale_form_context(
    db: Session,
    customer_input: CustomerDraftInput | None,
    delivery_form_extra: Mapping[str, object] | None,
) -> dict[str, object]:
    """还原售出表单中的客户与交付字段，供条件必填校验使用。"""
    delivery = delivery_form_extra or {}
    context = {key: delivery.get(key) for key in DELIVERY_FIELDS}
    context.update({
        "customer_nickname": customer_input.display_name if customer_input else None,
        "customer_contact_name": customer_input.contact_name if customer_input else None,
        "customer_phone": customer_input.phone if customer_input else None,
        "customer_wechat": customer_input.wechat if customer_input else None,
        "customer_qq": customer_input.qq if customer_input else None,
        "customer_source": customer_input.source if customer_input else None,
        "note": customer_input.note if customer_input else None,
    })
    if customer_input and customer_input.resolution and customer_input.resolution.action == "USE":
        from app.domain.parties import Customer

        customer = db.get(Customer, customer_input.resolution.record_id)
        if customer is not None:
            for field in ("source", "contact_name", "phone", "wechat", "qq"):
                context["customer_" + field] = getattr(customer, field)
    return context


def apply_sale_details(
    db: Session, order_id: int, *, customer_input: CustomerDraftInput | None,
    delivery_form_extra: dict[str, object] | None, user: CurrentUser,
) -> int | None:
    if (customer_input or delivery_form_extra) and not user.has(PERM_ORDER_UPDATE):
        raise PermissionDenied("当前角色无权更新订单参与方或交付资料")
    if customer_input:
        # 售出还会写订单，先取得与售出事件相同的锁，避免新增买家后再升级外键锁。
        order = get_order(db, order_id, user, for_update=True)
        expected_role = "CONSIGNOR" if order.order_type == CONSIGNMENT_ORDER_TYPE else "BUYER"
        if customer_input.role != expected_role:
            raise Validation("售出客户角色与订单业务类型不匹配")
        customer_id, role = resolve_customer_role(db, customer_input, user, require_create_permission=True)
        add_customer_role(db, order_id, customer_id, role, actor=user.username, user=user)
        return customer_id
    return None
