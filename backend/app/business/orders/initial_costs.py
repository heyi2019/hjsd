"""订单建档时的初始费用写入。"""
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.cashflow_attributes import COST_ATTRIBUTES_BY_ORDER_TYPE
from app.domain.enums import CashflowSourceType, Direction
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.settings.field_definitions.pools import require_default_pool
from .creation.create_schema import InitialCostCreate


def post_initial_costs(
    session: Session, order: Order, costs: list[InitialCostCreate], *, actor: str, user: CurrentUser,
) -> None:
    default_pool_id = None
    for cost in costs:
        # 初始费用是支出资金明细；业务事件只记录
        # BUY/SELL/DELIVER/OPERATE 等业务事实。账号成本仍由这笔订单支出明细累计。
        if cost.pool_id is None and default_pool_id is None:
            default_pool_id = require_default_pool(session).id
        pool_id = cost.pool_id if cost.pool_id is not None else default_pool_id
        from app.business.collaboration import create_cashflow

        # 初始成本流水由 finance 域经 collaboration 注册点提供挂账器，
        # orders 不反向导入 finance，遵守后端分层契约。
        # 回收和提号分别使用各自的成本属性。
        initial_cost_attribute = COST_ATTRIBUTES_BY_ORDER_TYPE[order.order_type]
        create_cashflow(
            session,
            pool_id=pool_id,
            occurred_on=cost.occurred_on,
            direction=Direction.OUT.value,
            accounting_attribute=initial_cost_attribute,
            category=cost.flow_category or "OTHER",
            amount=cost.amount,
            source_type=CashflowSourceType.ORDER.value,
            source_id=order.order_no,
            actor=actor,
            order_id=order.id,
            note=cost.note,
            user=user,
        )
        account = session.get(Account, order.account_id) if order.account_id else None
        if account is not None:
            account.cost_amount = to_money(account.cost_amount) + to_money(cost.amount)
            account.updated_by = actor
