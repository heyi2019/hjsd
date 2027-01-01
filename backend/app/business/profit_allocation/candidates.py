"""根据订单事实计算分润人员候选。"""
from __future__ import annotations

from collections.abc import Sequence
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, load_only

from app.business.shared.trade_operators import TRADE_OPERATOR_FIELDS
from app.core.errors import Validation
from app.shared.orders.order_filters import order_id_in
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.users import User


def _ids(value: object) -> list[int]:
    if not isinstance(value, list):
        return []
    return list(dict.fromkeys(item for item in value if isinstance(item, int) and not isinstance(item, bool) and item > 0))


# 分润保存只允许覆盖售出或运营人员。入库分润选择不改变订单可见范围。
ALLOCATION_OPERATOR_FIELDS = {**TRADE_OPERATOR_FIELDS, "OPERATION": "operation_responsible_ids"}


def allocation_override_flags(session: Session) -> dict[str, bool]:
    """各档位「覆盖」开关；未配置的字段回退默认（仅售出默认覆盖，入库归属不可由分润修改）。"""
    configured = {
        row.field_key: row.override_allowed
        for row in session.scalars(
            select(OrderFormField).where(OrderFormField.order_type_code == "ALLOCATION")
        )
    }
    return {
        kind: kind != "BUY" and configured.get(key, kind == "SELL")
        for kind, key in ALLOCATION_OPERATOR_FIELDS.items()
    }


def resolve_action_actor_ids(session: Session, order: Order, *, strict: bool = True, buy_recipients: list[int] | None = None) -> dict[str, list[int]]:
    """只有未设置负责人字段才查历史事件，明确清空的字段保留为空。"""
    missing = [kind for kind, key in TRADE_OPERATOR_FIELDS.items() if key not in (order.form_extra or {})]
    events = []
    if missing:
        latest_ids = select(func.max(OrderEvent.id)).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type.in_(missing),
            OrderEvent.is_posted.is_(True),
        ).group_by(OrderEvent.event_type)
        events = session.scalars(select(OrderEvent).options(load_only(
            OrderEvent.id, OrderEvent.order_id, OrderEvent.event_type, OrderEvent.operator_user_ids,
        )).where(OrderEvent.id.in_(latest_ids))).all()
    return _action_actors(session, [order], events, strict=strict, buy_recipients=buy_recipients)[order.id]


def _action_actors(
    session: Session, orders: Sequence[Order], events: Sequence[OrderEvent], *, strict: bool, buy_recipients: list[int] | None = None,
) -> dict[int, dict[str, list[int]]]:
    """按表单负责人、最新动作操作人的顺序解析，不混用在职与历史人员。"""
    configured = {(order.id, kind): _ids(order.form_extra[field])
                  for order in orders for kind, field in TRADE_OPERATOR_FIELDS.items()
                  if field in (order.form_extra or {})}
    if buy_recipients is not None:
        # 单单分润表单的入库人选只参与本次在职校验，不写回订单。
        configured[(orders[0].id, "BUY")] = _ids(buy_recipients)
    latest: dict[tuple[int, str], OrderEvent] = {}
    for item in events:
        if item.event_type not in TRADE_OPERATOR_FIELDS:
            continue
        key = (item.order_id, item.event_type)
        if key not in latest or item.id > latest[key].id:
            latest[key] = item

    operators = {key: _ids(action.operator_user_ids) for key, action in latest.items()}
    ids = {uid for group in configured.values() for uid in group}
    ids.update(uid for group in operators.values() for uid in group)
    users = dict(session.execute(select(User.id, User.is_active).where(User.id.in_(ids))).all()) if ids else {}

    result = {}
    for order in orders:
        actors = {}
        for kind, field in TRADE_OPERATOR_FIELDS.items():
            key = (order.id, kind)
            if key in configured:
                active = [uid for uid in configured[key] if users.get(uid)]
                if strict and len(active) != len(configured[key]):
                    raise Validation(
                        f"{kind} 动作操作人不存在或已停用，无法绑定收益人",
                        details={"field": field, "user_ids": configured[key]},
                    )
                actors[kind] = active
            else:
                actors[kind] = [uid for uid in operators.get(key, ()) if uid in users]
        result[order.id] = actors
    return result


def operation_operator_ids(events: Sequence[OrderEvent], extra: dict | None) -> list[int]:
    """运营操作人 = 覆盖回写的 operation_responsible_ids 优先；否则运营动作
    （OPERATE：寄售/下架/图片/描述）操作人 + 交付操作人（买号交付
    delivery_responsible_ids / 卖号交付 sell_delivery_responsible_ids）合并去重。

    返点(REBATE)事件的操作人不属于运营，不混入；入库操作人不再作为运营兜底。
    """
    override = _ids((extra or {}).get("operation_responsible_ids"))
    if override:
        return override
    operate = _ids([uid for event in events if event.event_type == "OPERATE"
                    for uid in (event.operator_user_ids or [])])
    delivery = _ids((extra or {}).get("delivery_responsible_ids"))
    sell_delivery = _ids((extra or {}).get("sell_delivery_responsible_ids"))
    return list(dict.fromkeys(operate + delivery + sell_delivery))


def allocation_candidates_by_order(session: Session, orders: Sequence[Order]) -> dict[int, dict[str, list[int]]]:
    if not orders:
        return {}
    # 已指定负责人时无需读取对应动作历史，未指定的运营动作保留完整时间顺序。
    filters = []
    for kind, key in TRADE_OPERATOR_FIELDS.items():
        ids = [order.id for order in orders if key not in (order.form_extra or {})]
        if ids:
            filters.append((OrderEvent.event_type == kind) & order_id_in(OrderEvent.order_id, ids))
    operation_ids = [order.id for order in orders if not _ids((order.form_extra or {}).get("operation_responsible_ids"))]
    if operation_ids:
        filters.append((OrderEvent.event_type == "OPERATE") & order_id_in(OrderEvent.order_id, operation_ids))
    events = session.scalars(select(OrderEvent).options(load_only(
        OrderEvent.id, OrderEvent.order_id, OrderEvent.event_type,
        OrderEvent.operator_user_ids,
    )).where(
        OrderEvent.is_posted.is_(True), or_(*filters),
    ).order_by(OrderEvent.occurred_on, OrderEvent.id)).all() if filters else []
    actors = _action_actors(session, orders, events, strict=False)
    operations: dict[int, list[OrderEvent]] = {}
    for item in events:
        if item.event_type == "OPERATE":
            operations.setdefault(item.order_id, []).append(item)
    return {
        order.id: {
            **actors[order.id],
            "OPERATION": operation_operator_ids(operations.get(order.id, []), order.form_extra),
            "COMPANY": [],
        }
        for order in orders
    }


def allocation_candidates(session: Session, order: Order) -> dict[str, list[int]]:
    return allocation_candidates_by_order(session, [order])[order.id]
