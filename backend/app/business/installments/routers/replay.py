"""根据当前客户和资金账户权限过滤分期幂等回执。"""
from __future__ import annotations

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.installments.queries.contract_access import get_installment
from app.business.installments.schemas.outputs import InstallmentOut
from app.business.installments.queries.order_context import visible_customer_condition
from app.core.security import CurrentUser
from app.domain.foundation import IdempotencyRecord
from app.domain.parties import Customer
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.shared.idempotency import reserve_idempotency

from ..queries.operation_access import filter_settlement_access, settlement_logs, without_mirrored_fields


def reserve_installment_action(
    db: Session, installment_id: int, user: CurrentUser, action: str, key: str, payload: BaseModel,
) -> tuple[Installment, IdempotencyRecord | None, dict | None]:
    """先校验可见性。重复请求可能等待首笔事务，回放前重查订单归属。"""
    item = get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=f"installments/{installment_id}/{action}", key=key, payload=payload,
    )
    if replay is not None:
        item = get_installment(db, installment_id, user)
    return item, record, replay


def visible_replay(db: Session, item: InstallmentOut, user: CurrentUser) -> InstallmentOut:
    """保留幂等快照，并按当前档案及资金账户权限过滤客户和逐笔动作。"""
    if item.order and (item.order.party_customers or item.order.party_name):
        scope = visible_customer_condition(db, user)
        if scope is not None:
            ids = [party.id for party in item.order.party_customers]
            visible = set(db.scalars(select(Customer.id).where(Customer.id.in_(ids), scope))) if ids else set()
            item.order.party_customers = [party for party in item.order.party_customers if party.id in visible]
            item.order.party_name = "、".join(party.name for party in item.order.party_customers) or None
    if item.last_payment_pool_id is not None and not user.can_see_pool(item.last_payment_pool_id):
        item.last_payment_pool_id = None
    numbers = {op.flow_no for op in item.operation_operators if op.flow_no}
    pools = dict(db.execute(select(Cashflow.flow_no, Cashflow.pool_id).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == item.inst_no,
        Cashflow.order_id == item.order_id, Cashflow.deleted_at.is_(None), Cashflow.flow_no.in_(numbers),
    )).all()) if numbers else {}
    filter_settlement_access(item, lambda: settlement_logs(db, item.inst_no), user, pools, replay_numbers=numbers)
    allowed = {number for number, pool_id in pools.items() if user.can_see_pool(pool_id)}
    for op in item.operation_operators:
        if op.flow_no and op.flow_no not in allowed:
            item.form_extra = without_mirrored_fields(item.form_extra, op.form_extra)
    item.operation_operators = [op for op in item.operation_operators if not op.flow_no or op.flow_no in allowed]
    return item
