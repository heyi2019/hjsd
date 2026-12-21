"""订单导入前后业务快照与变更校验摘要。"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
import hashlib
import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.team_scope import team_filter
from app.domain.parties import OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow, OrderProfitAllocation
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.order import Order, OrderEvent

_MODELS = (Order, Account, OrderEvent, Cashflow, RebateRecord, OrderProfitAllocation,
           OrderCustomerRole, OrderCounterpartyRole)
SNAPSHOT_TABLES = {model.__tablename__: model.__table__ for model in _MODELS}



def _json_value(value):
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    raise TypeError(f"无法保存导入记录字段类型：{type(value).__name__}")


def _clean(row) -> dict:
    return json.loads(json.dumps({k: v for k, v in row.items() if k != "team_id"}, ensure_ascii=False, default=_json_value))


def snapshot_orders(session: Session, numbers: list[str]) -> dict[str, dict[str, dict[str, dict]]]:
    """按订单批量读取受导入影响的实体，避免为每个订单逐条查询。"""
    if not numbers:
        return {}
    orders = session.execute(select(Order.__table__).where(team_filter(session, Order.__table__), Order.order_no.in_(numbers))).mappings().all()
    result = {row["order_no"]: {name: {} for name in SNAPSHOT_TABLES} for row in orders}
    by_order = {row["id"]: row["order_no"] for row in orders}
    account_orders = {row["account_id"]: row["order_no"] for row in orders if row["account_id"] is not None}
    for row in orders:
        result[row["order_no"]]["orders"][str(row["id"])] = _clean(row)
    if account_orders:
        for row in session.execute(select(Account.__table__).where(team_filter(session, Account.__table__), Account.id.in_(account_orders))).mappings():
            result[account_orders[row["id"]]]["stocks"][str(row["id"])] = _clean(row)
    if by_order:
        for model in _MODELS[2:]:
            foreign_key = model.source_order_id if model is RebateRecord else model.order_id
            for row in session.execute(select(model.__table__).where(team_filter(session, model.__table__), foreign_key.in_(by_order))).mappings():
                order_id = row["source_order_id"] if model is RebateRecord else row["order_id"]
                result[by_order[order_id]][model.__tablename__][str(row["id"])] = _clean(row)
    return result


def snapshot_digest(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def capture_before(session: Session, numbers: list[str]) -> dict:
    if numbers:
        orders = session.scalars(select(Order).where(Order.order_no.in_(numbers)).order_by(Order.id)
                                 .with_for_update().execution_options(populate_existing=True)).all()
        accounts = {order.account_id for order in orders if order.account_id is not None}
        if accounts:
            session.scalars(select(Account.id).where(Account.id.in_(accounts)).order_by(Account.id).with_for_update()).all()
    return snapshot_orders(session, numbers)

