"""business.inventory.router_output：库存账号列表/详情的输出装配（来源订单、扩展字段、入库操作人）。

只含只读查询与输出装配，不依赖 router 的权限注入与事务；
库存账号输出供库存接口和订单详情共用。
"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.shared.reminder_config import inventory_age_limits, inventory_age_options_query
from app.shared.orders.amount_scope import restricted_order_ids
from app.shared.scope import order_scope_filter, owner_scope_ids
from app.core.errors import Validation
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.users import User

from .transit_cost import cost_pool_ids, in_transit_cost_by_order_query
from .schemas import AccountOut

def _source_orders(
    db: Session, account_ids: list[int], user: CurrentUser | None = None
) -> dict[int, Order]:
    """读取库存账号的一对一来源订单，不按事件或时间猜测来源。"""
    if not account_ids:
        return {}
    stmt = select(Order).where(Order.account_id.in_(account_ids))
    scope = order_scope_filter(user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    orders = list(db.scalars(stmt.order_by(Order.trade_date.desc(), Order.id.desc())).all())
    if not orders:
        return {}
    result: dict[int, Order] = {}
    for order in orders:
        account_id = order.account_id
        if account_id is None:
            continue
        if account_id in result:
            raise Validation(
                "库存账号存在多个来源订单",
                details={"account_id": account_id},
            )
        result[account_id] = order
    return result


def _account_output(
    account: Account,
    source_order: Order | None = None,
    *,
    inventory_operator: str | None = None,
    age_limits: tuple[int, int] | None = None,
    include_images: bool = True,
) -> AccountOut:
    """统一补齐库存来源订单；业务模式、货源类型和库存状态均由模型推导。"""
    if include_images:
        output = AccountOut.model_validate(account)
    else:
        image_fields = {"secondary_images", "wallet_realname_images", "account_images"}
        values = {column.key: getattr(account, column.key) for column in Account.__table__.columns
                  if column.key in AccountOut.model_fields and column.key not in image_fields}
        values.update(inventory_status=account.inventory_status, inventory_type=account.inventory_type,
                      business_mode=account.business_mode)
        output = AccountOut.model_validate(values)
    output._age_limits = age_limits
    output.extra_values = dict(account.form_extra or {})
    if source_order is not None:
        output.source_order_id = source_order.id
        output.source_order_no = source_order.order_no
    # 入库操作人只取建单表单中的业务操作人；创建人不属于入库操作人。
    output.inventory_operator = inventory_operator or None
    return output


def _account_outputs(
    db: Session,
    accounts: list[Account],
    user: CurrentUser | None = None,
    *,
    loaded_orders: list[Order] | None = None,
    page_costs: dict[int, Decimal] | None = None,
    age_options: list[dict] | None = None,
    include_images: bool = True,
    responsible_names_by_id: dict[int, str] | None = None,
    page_restricted_ids: set[int] | None = None,
) -> list[AccountOut]:
    """批量补齐库存来源订单，避免列表逐账号查询。"""
    if loaded_orders is not None and user is not None:
        account_ids = {account.id for account in accounts}
        visible_owner_ids = owner_scope_ids(db, user)
        source_orders = {}
        for order in loaded_orders:
            if order.account_id not in account_ids or (visible_owner_ids is not None and visible_owner_ids.isdisjoint(order.business_operator_ids)):
                continue
            if order.account_id in source_orders:
                raise Validation("库存账号存在多个来源订单", details={"account_id": order.account_id})
            source_orders[order.account_id] = order
    else:
        source_orders = _source_orders(db, [account.id for account in accounts], user)
    responsible_ids = {
        int(item)
        for order in source_orders.values()
        for item in ((order.form_extra or {}).get("business_responsible_ids") or [])
        if isinstance(item, int) and item > 0
    }
    user_names = responsible_names_by_id if responsible_names_by_id is not None else ({
        item.id: item.display_name or item.username
        for item in db.scalars(select(User).where(User.id.in_(responsible_ids))).all()
    } if responsible_ids else {})
    if accounts and age_options is None:
        age_options = db.scalar(inventory_age_options_query())
    age_limits = inventory_age_limits(age_options)
    # 库存台账已按同一用户和当前页校验过资金范围，其他入口独立校验。
    restricted = page_restricted_ids
    if restricted is None:
        restricted = restricted_order_ids(db, list(source_orders.values()), user)
    outputs = [
        _account_output(
            account,
            source_orders.get(account.id),
            age_limits=age_limits,
            include_images=include_images,
            inventory_operator=(
                "、".join(
                    user_names[item]
                    for item in ((source_orders.get(account.id).form_extra or {}).get("business_responsible_ids") or [])
                    if isinstance(item, int) and item in user_names
                )
                if source_orders.get(account.id) else None
            ),
        )
        for account in accounts
    ]
    costs = page_costs or {}
    ids = {order.id for order in source_orders.values()} - restricted
    if page_costs is None and ids:
        totals = in_transit_cost_by_order_query(pool_ids=cost_pool_ids(user)).subquery()
        costs = dict(db.execute(select(totals.c.order_id, totals.c.cost).where(totals.c.order_id.in_(ids))).all())
    for row in outputs:
        if user is not None and not user.is_admin and (row.source_order_id is None or row.source_order_id in restricted):
            row.cost_amount = None
        elif row.source_order_id is not None:
            row.actual_cost = costs.get(row.source_order_id, Decimal("0.00"))
    return outputs


__all__ = [
    "_source_orders",
    "_account_output",
    "_account_outputs",
]
