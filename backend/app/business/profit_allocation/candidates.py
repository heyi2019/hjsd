"""根据订单事实计算分润人员候选。"""
from __future__ import annotations

from collections.abc import Sequence
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, load_only

from app.core.errors import Validation
from app.domain.enums import OrderType
from app.shared.orders.order_filters import order_id_in
from app.shared.user_identity import user_ids_for_actors
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.users import User


def _ids(value: object) -> list[int]:
    if not isinstance(value, list):
        return []
    return list(dict.fromkeys(item for item in value if isinstance(item, int) and not isinstance(item, bool) and item > 0))


# 分润各档位「覆盖」开关：允许时，分润保存会把选中的人回写为订单操作人（入库/售出
# 会联动台账/库存的操作人展示），前端据此放开下拉为全量在职员工；不允许则锁定为
# 动作执行人候选。
_OVERRIDE_FIELD_KEYS = {
    "BUY": "business_responsible_ids",
    "SELL": "sell_responsible_ids",
    "OPERATION": "operation_responsible_ids",
}
_OVERRIDE_DEFAULTS = {
    "business_responsible_ids": True,
    "sell_responsible_ids": True,
    "operation_responsible_ids": False,
}


def allocation_override_flags(session: Session) -> dict[str, bool]:
    """各档位「覆盖」开关；未配置的字段回退默认（入库/售出覆盖、运营不覆盖）。"""
    configured = {
        row.field_key: row.override_allowed
        for row in session.scalars(
            select(OrderFormField).where(OrderFormField.order_type_code == "ALLOCATION")
        )
    }
    return {
        kind: configured.get(key, _OVERRIDE_DEFAULTS[key])
        for kind, key in _OVERRIDE_FIELD_KEYS.items()
    }


_ACTION_KEYS = {"BUY": "business_responsible_ids", "SELL": "sell_responsible_ids"}


def resolve_action_actor_ids(
    session: Session, order: Order, *, strict: bool = True, posted_events: Sequence[OrderEvent] | None = None
) -> dict[str, list[int]]:
    """保存分润只需查缺少表单负责人的最新入库、售出事件。"""
    if posted_events is None:
        missing = [kind for kind, key in _ACTION_KEYS.items() if not _ids((order.form_extra or {}).get(key))]
        latest_ids = select(func.max(OrderEvent.id)).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type.in_(missing),
            OrderEvent.is_posted.is_(True),
        ).group_by(OrderEvent.event_type)
        posted_events = session.scalars(select(OrderEvent).where(OrderEvent.id.in_(latest_ids))).all() if missing else []
    return _action_actors(session, [order], posted_events, strict=strict)[order.id]


def _action_actors(
    session: Session, orders: Sequence[Order], events: Sequence[OrderEvent], *, strict: bool,
) -> dict[int, dict[str, list[int]]]:
    """按表单负责人、最新动作操作人、登记账号的顺序解析，不混用在职与历史人员。"""
    configured = {(order.id, kind): _ids((order.form_extra or {}).get(key))
                  for order in orders for kind, key in _ACTION_KEYS.items()}
    latest: dict[tuple[int, str], OrderEvent] = {}
    for item in events:
        key = (item.order_id, item.event_type)
        if item.is_posted and key in configured and not configured[key]:
            if key not in latest or item.id > latest[key].id:
                latest[key] = item

    operators = {key: _ids(action.operator_user_ids) for key, action in latest.items()}
    ids = {uid for group in configured.values() for uid in group}
    ids.update(uid for group in operators.values() for uid in group)
    users = dict(session.execute(select(User.id, User.is_active).where(User.id.in_(ids))).all()) if ids else {}

    missing_sales = [order.id for order in orders if not configured[order.id, "SELL"]
                     and (order.id, "SELL") not in latest]
    contracts = dict(session.execute(select(Installment.order_id, Installment.created_by).where(
        order_id_in(Installment.order_id, missing_sales), Installment.contract_type == "STOCK_SALE",
        Installment.status != "CANCELLED",
    )).all()) if missing_sales else {}
    fallback = {action.created_by for key, action in latest.items()
                if not any(uid in users for uid in operators[key])}
    fallback.update(contracts.values())
    fallback.update(order.created_by for order in orders if not configured[order.id, "BUY"]
                    and (order.id, "BUY") not in latest and order.order_type in OrderType.values())
    creators = user_ids_for_actors(session, list(fallback))

    result = {}
    for order in orders:
        actors = {}
        for kind, field in _ACTION_KEYS.items():
            key = (order.id, kind)
            if configured[key]:
                active = [uid for uid in configured[key] if users.get(uid)]
                if strict and len(active) != len(configured[key]):
                    raise Validation(
                        f"{kind} 动作操作人不存在或已停用，无法绑定收益人",
                        details={"field": field, "user_ids": configured[key]},
                    )
                actors[kind] = active
            elif key in latest:
                action = latest[key]
                people = [uid for uid in operators[key] if uid in users]
                if not people and action.created_by in creators:
                    people = [creators[action.created_by]]
                if not people and strict:
                    raise Validation(
                        f"{kind} 动作执行人不存在，无法绑定收益人",
                        details={"event_id": action.id, "actor": action.created_by},
                    )
                actors[kind] = people
            elif kind == "SELL" and order.id in contracts:
                actor_id = creators.get(contracts[order.id])
                if actor_id is None and strict:
                    raise Validation("售出动作执行人不存在，无法绑定收益人")
                actors[kind] = [actor_id] if actor_id is not None else []
            elif kind == "BUY" and order.order_type in OrderType.values() and order.created_by in creators:
                actors[kind] = [creators[order.created_by]]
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
    for kind, key in {**_ACTION_KEYS, "OPERATE": "operation_responsible_ids"}.items():
        ids = [order.id for order in orders if not _ids((order.form_extra or {}).get(key))]
        if ids:
            filters.append((OrderEvent.event_type == kind) & order_id_in(OrderEvent.order_id, ids))
    events = session.scalars(select(OrderEvent).options(load_only(
        OrderEvent.id, OrderEvent.order_id, OrderEvent.event_type, OrderEvent.is_posted,
        OrderEvent.operator_user_ids, OrderEvent.created_by,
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
            "BUY": actors[order.id].get("BUY", []),
            "SELL": actors[order.id].get("SELL", []),
            "OPERATION": operation_operator_ids(operations.get(order.id, []), order.form_extra),
            "COMPANY": [],
        }
        for order in orders
    }


def allocation_candidates(session: Session, order: Order) -> dict[str, list[int]]:
    return allocation_candidates_by_order(session, [order])[order.id]
