"""按同一划转来源读取配对流水；只对单笔查账请求执行。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_CASHFLOW_READ, PERM_CASHFLOW_READ_STUDIO
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.finance.cashflow.cashflow_schemas import CashflowOut, TransferPeer
from app.finance.shared.cashflow_filters import _apply_cashflow_filters


def attach_transfer_peer(db: Session, row: CashflowOut, user: CurrentUser) -> None:
    if row.source_type != "TRANSFER":
        return
    if not row.source_id or not row.source_id.strip():
        row.transfer_pair_state = "missing"
        return
    if row.source_id != row.source_id.strip():
        row.transfer_pair_state = "ambiguous"
        return
    others = (Cashflow.source_type == "TRANSFER", Cashflow.source_id == row.source_id,
              Cashflow.id != row.id)
    ledgers = [ledger for ledger, permission in (("BUSINESS", PERM_CASHFLOW_READ), ("STUDIO", PERM_CASHFLOW_READ_STUDIO))
               if user.has(permission)]
    # 候选数必须包含不可见和已删除的对侧，避免误判缺失而允许补录。
    # 只从经过账户、订单归属和账簿过滤的子查询中取对侧明细。
    candidates = select(Cashflow.id, Cashflow.pool_id, Cashflow.ledger_type, Cashflow.deleted_at).where(
        *others
    ).limit(2).subquery()
    details = (
        select(Cashflow.id, Cashflow.flow_no, Cashflow.amount, Cashflow.direction, Cashflow.occurred_on,
               Pool.name.label("pool_name"))
        .join(Pool, Pool.id == Cashflow.pool_id)
        .outerjoin(Order, Order.id == Cashflow.order_id)
        .where(*others, Cashflow.ledger_type.in_(ledgers))
    )
    visible = _apply_cashflow_filters(details, session=db, user=user).subquery()
    peers = db.execute(
        select(candidates, visible.c.id.label("visible_id"), visible.c.flow_no, visible.c.amount,
               visible.c.direction, visible.c.occurred_on, visible.c.pool_name)
        .outerjoin(visible, candidates.c.id == visible.c.id)
    ).all()
    if len(peers) != 1:
        row.transfer_pair_state = "ambiguous" if peers else "missing"
        return
    peer = peers[0]
    if not user.can_see_pool(peer.pool_id) or peer.ledger_type not in ledgers:
        row.transfer_pair_state = "restricted"
        return
    if peer.deleted_at is not None:
        row.transfer_pair_state = "ambiguous"
        row.transfer_pair_issue = "deleted"
        return
    if peer.visible_id is None:
        row.transfer_pair_state = "restricted"
        return
    if peer.amount != row.amount:
        row.transfer_pair_issue = "amount"
    elif peer.occurred_on != row.occurred_on:
        row.transfer_pair_issue = "date"
    if row.transfer_pair_issue or peer.direction == row.direction or peer.pool_id == row.pool_id:
        row.transfer_pair_state = "ambiguous"
        return
    row.transfer_pair_state = "paired"
    row.transfer_peer = TransferPeer(flow_no=peer.flow_no, pool_id=peer.pool_id, pool_name=peer.pool_name,
                                    amount=peer.amount, direction=peer.direction)
