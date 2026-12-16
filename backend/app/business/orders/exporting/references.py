"""订单导出与回流核对共用的字典和关联资料查询。"""
from __future__ import annotations

from collections.abc import Iterator, Sequence
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.business.orders.router_outputs.detail import _order_details_output
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.settings.lists.services import labels as list_labels


def _detail_value_labels(db: Session) -> dict[str, dict[str, str]]:
    """订单详情的动态字典，供导出和回流核对使用。"""
    from app.domain.options import OptionSet
    from app.shared.games.game_references import game_reference_labels
    codes = ("COMPENSATION_TYPE", "INTERMEDIARY_PLATFORM", "INTERMEDIARY_TYPE")
    labels = list_labels.option_labels_by_code(db, codes)
    result = {code.lower(): labels[code] for code in codes if code in labels}
    platform = db.scalar(select(OptionSet).where(OptionSet.code == "INTERMEDIARY_PLATFORM"))
    result["intermediary_platform_behavior"] = {
        item["value"]: item["behavior"] for item in (platform.options or []) if item.get("behavior")
    } if platform else {}
    _games, result["channel_region"] = game_reference_labels(db)
    return result


def _account_export_profiles(db: Session, orders: Sequence[Order]) -> dict[int, dict[str, object]]:
    """批量读取当前库存资料；图片只取数量，不加载图片内容。"""
    account_ids = {order.account_id for order in orders if order.account_id is not None}
    if not account_ids:
        return {}
    image_count = case(
        (func.json_typeof(Account.account_images) == "array", func.json_array_length(Account.account_images)),
        else_=0,
    ).label("account_image_count")
    profiles = db.execute(select(
        Account.id, Account.channel_region, Account.bound_phone, Account.has_secondary,
        Account.account_description, image_count,
    ).where(Account.id.in_(account_ids))).mappings().all()
    return {profile["id"]: dict(profile) for profile in profiles}


_DETAIL_BATCH_SIZE = 500


def iter_order_export_details(
    db: Session, orders: Sequence[Order], user: CurrentUser,
) -> Iterator[tuple[Order, dict[str, Any], dict[str, object] | None]]:
    """分批加载详情和账号资料，供导出与回流核对共用。"""
    for start in range(0, len(orders), _DETAIL_BATCH_SIZE):
        batch = orders[start:start + _DETAIL_BATCH_SIZE]
        details = _order_details_output(db, batch, user)
        profiles = _account_export_profiles(db, batch)
        for order, detail in zip(batch, details, strict=True):
            yield order, detail.model_dump(mode="json"), profiles.get(order.account_id)


def _pool_name_map(db: Session) -> dict[int, str]:
    return {pool.id: pool.name for pool in db.scalars(select(Pool)).all()}


def user_name_map(db: Session) -> dict[int, str]:
    """全量用户 {id: 显示名}：用户量级很小，导出时一次取回翻经办人字段。"""
    return {
        user.id: user.display_name or user.username
        for user in db.scalars(select(User)).all()
    }
