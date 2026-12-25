"""按同一划转来源读取配对流水；只对单笔查账请求执行。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_CASHFLOW_READ, PERM_CASHFLOW_READ_STUDIO
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.finance.cashflow.cashflow_schemas import CashflowOut, TransferPeer
from ._shared import _apply_cashflow_filters


def attach_transfer_peer(db: Session, row: CashflowOut, user: CurrentUser) -> None:
    if row.source_type != "TRANSFER":
        return
    if not row.source_id:
        row.transfer_pair_state = "missing"
        return
    others = (Cashflow.source_type == "TRANSFER", Cashflow.source_id == row.source_id,
              Cashflow.id != row.id, Cashflow.deleted_at.is_(None))
    peer_ids = db.scalars(select(Cashflow.id).where(*others).limit(2)).all()
    if len(peer_ids) != 1:
        row.transfer_pair_state = "ambiguous" if peer_ids else "missing"
        return
    ledgers = [ledger for ledger, permission in (("BUSINESS", PERM_CASHFLOW_READ), ("STUDIO", PERM_CASHFLOW_READ_STUDIO))
               if user.has(permission)]
    stmt = select(Cashflow, Pool.name).join(Pool, Pool.id == Cashflow.pool_id).outerjoin(Order, Order.id == Cashflow.order_id)
    result = db.execute(_apply_cashflow_filters(stmt, session=db, user=user).where(
        Cashflow.id == peer_ids[0], *others, Cashflow.ledger_type.in_(ledgers))).first()
    if result is None:
        row.transfer_pair_state = "restricted"
        return
    peer, name = result
    if peer.direction == row.direction or peer.pool_id == row.pool_id:
        row.transfer_pair_state = "ambiguous"
        return
    row.transfer_pair_state = "paired"
    row.transfer_peer = TransferPeer(flow_no=peer.flow_no, pool_id=peer.pool_id, pool_name=name,
                                    amount=peer.amount, direction=peer.direction)
