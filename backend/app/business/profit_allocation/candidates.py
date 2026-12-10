"""根据订单事实计算分润人员候选。"""
from __future__ import annotations

from collections.abc import Sequence
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.enums import OrderType
from app.shared.user_identity import user_id_for_actor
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

def resolve_action_actor_ids(
    session: Session, order: Order, *, strict: bool = True, posted_events: Sequence[OrderEvent] | None = None
) -> dict[str, list[int]]:
    """动作执行人候选：入库取建单表单业务负责人；售出直接取售出(SELL)事件的
    operator_user_ids（售出操作人）；没有表单负责人/操作人时再回退 created_by。"""
    action_actor_ids: dict[str, list[int]] = {}
    # 入库取建单表单业务负责人；售出首选分润覆盖字段 sell_responsible_ids（覆盖开关
    # 允许时 write.py 回写），无覆盖值再回退 SELL 事件 operator_user_ids（售出操作人）。
    configured_keys = {"BUY": "business_responsible_ids", "SELL": "sell_responsible_ids"}
    configured_by_action = {
        action_type: [
            uid
            for uid in ((order.form_extra or {}).get(configured_key) or [])
            if isinstance(uid, int) and not isinstance(uid, bool) and uid > 0
        ]
        for action_type, configured_key in configured_keys.items()
    }
    configured_ids = {uid for values in configured_by_action.values() for uid in values}
    active_ids = set(session.scalars(
        select(User.id).where(User.id.in_(configured_ids), User.is_active.is_(True))
    ).all()) if configured_ids else set()
    missing_actions = [kind for kind, ids in configured_by_action.items() if not ids]
    latest_events = {}
    if missing_actions and posted_events is None:
        latest_ids = select(func.max(OrderEvent.id)).where(
            OrderEvent.order_id == order.id,
            OrderEvent.event_type.in_(missing_actions),
            OrderEvent.is_posted.is_(True),
        ).group_by(OrderEvent.event_type)
        latest_events = {item.event_type: item for item in session.scalars(
            select(OrderEvent).where(OrderEvent.id.in_(latest_ids))
        )}
    elif missing_actions:
        for item in posted_events or ():
            if item.order_id != order.id or not item.is_posted or item.event_type not in missing_actions:
                continue
            current = latest_events.get(item.event_type)
            if current is None or item.id > current.id:
                latest_events[item.event_type] = item
    event_actors = {kind: _ids(event.operator_user_ids) for kind, event in latest_events.items()}
    event_actor_ids = {uid for values in event_actors.values() for uid in values}
    existing_event_actors = set(session.scalars(
        select(User.id).where(User.id.in_(event_actor_ids))
    ).all()) if event_actor_ids else set()
    for action_type, configured_key in configured_keys.items():
        configured = configured_by_action[action_type]
        if configured:
            if strict and not set(configured).issubset(active_ids):
                raise Validation(
                    f"{action_type} 动作操作人不存在或已停用，无法绑定收益人",
                    details={"field": configured_key, "user_ids": configured},
                )
            action_actor_ids[action_type] = list(dict.fromkeys(uid for uid in configured if uid in active_ids))
            continue
        action = latest_events.get(action_type)
        if action is not None:
            candidates = [uid for uid in event_actors[action_type] if uid in existing_event_actors]
            if not candidates:
                actor_id = user_id_for_actor(session, action.created_by)
                if actor_id is None and strict:
                    raise Validation(
                        f"{action_type} 动作执行人不存在，无法绑定收益人",
                        details={"event_id": action.id, "actor": action.created_by},
                    )
                candidates = [int(actor_id)] if actor_id is not None else []
            action_actor_ids[action_type] = candidates
        elif action_type == "SELL":
            contract = session.scalar(
                select(Installment).where(
                    Installment.order_id == order.id,
                    Installment.contract_type == "STOCK_SALE",
                    Installment.status != "CANCELLED",
                )
            )
            if contract is not None:
                actor_id = user_id_for_actor(session, contract.created_by)
                if actor_id is None and strict:
                    raise Validation("售出动作执行人不存在，无法绑定收益人")
                action_actor_ids[action_type] = [int(actor_id)] if actor_id is not None else []
        elif action_type == "BUY" and order.order_type in OrderType.values():
            # 回收、提号、代挂都属于入库业务动作；DG 沿用标准 SELL
            # 资金事件，因此其入库收益人取建单操作人员。
            creator_id = user_id_for_actor(session, order.created_by)
            if creator_id is not None:
                action_actor_ids[action_type] = [int(creator_id)]
    return action_actor_ids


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


def allocation_candidates(session: Session, order: Order) -> dict[str, list[int]]:
    events = session.scalars(select(OrderEvent).where(
        OrderEvent.order_id == order.id, OrderEvent.is_posted.is_(True),
    ).order_by(OrderEvent.occurred_on, OrderEvent.id)).all()
    extra = order.form_extra or {}

    actors = resolve_action_actor_ids(session, order, strict=False, posted_events=events)
    buy = actors.get("BUY", [])
    sell = actors.get("SELL", [])
    operation = operation_operator_ids(events, extra)
    return {"BUY": buy, "SELL": sell, "OPERATION": operation, "COMPANY": []}
