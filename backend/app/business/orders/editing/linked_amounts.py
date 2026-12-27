"""按来源汇总订单收支更正，整批校验最终金额。"""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.business.shared.installments.payments import reversed_cashflow_condition
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit
from app.shared.deposit_amounts import deposit_status_from_amounts, outstanding_deposit_amount
from .installment_amounts import sync_installment_amounts
from .refund_amounts import sync_refund_amounts


def _sync_deposit(db: Session, order: Order, number: str, flows: list[Cashflow],
                  originals: dict[str, Decimal], actor: str) -> None:
    if not number.isdecimal() or len(number) > 18:
        raise Validation("押金来源编号无效")
    deposit = db.scalar(select(Deposit).where(
        Deposit.id == int(number), Deposit.source_order_id == order.id, Deposit.ledger_type == "BUSINESS",
    ).with_for_update().execution_options(populate_existing=True))
    if deposit is None or deposit.status == "CANCELLED" or any(f.pool_id != deposit.pool_id for f in flows):
        raise Validation("押金已取消或与来源订单、资金账户不一致")
    holds = [f for f in flows if f.category == "DEPOSIT_HOLD"]
    releases = [f for f in flows if f.category == "DEPOSIT_RELEASE"]
    if (len(holds) != 1 or holds[0].direction != "OUT" or any(f.direction != "IN" for f in releases)
            or originals.get(holds[0].flow_no, holds[0].amount) != deposit.paid_amount
            or sum(originals.get(f.flow_no, f.amount) for f in releases) != deposit.returned_amount):
        raise Validation("押金实缴或退还流水与押金记录不一致")
    before = {"pool_id": deposit.pool_id, "paid": str(deposit.paid_amount), "returned": str(deposit.returned_amount), "status": deposit.status}
    paid = holds[0].amount
    returned = sum((f.amount for f in releases), Decimal("0"))
    remaining = outstanding_deposit_amount(paid, returned, deposit.lost_amount)
    if remaining < 0:
        raise Validation("押金已退与已损失合计不能超过实缴金额")
    deposit.paid_amount, deposit.returned_amount = paid, returned
    deposit.status = deposit_status_from_amounts(paid, returned, deposit.lost_amount)
    deposit.updated_by = actor
    record_audit(db, action="ORDER_UPDATE", entity_type="deposit", entity_id=number, actor=actor,
                 before=before, after={"pool_id": deposit.pool_id, "paid": str(paid), "returned": str(returned), "status": deposit.status})


def sync_linked_amounts(db: Session, order: Order, originals: dict[str, Decimal], user: CurrentUser,
                        payment_fields: dict[str, set[str]], previous_amounts: dict[int, Decimal]) -> Decimal:
    if not originals:
        return sync_refund_amounts(db, order, [], originals, user, previous_amounts, payment_fields)
    groups = defaultdict(list)
    changed = set()
    matched = set()
    flows = db.scalars(select(Cashflow).where(
        Cashflow.order_id == order.id, Cashflow.source_type.in_(("DEPOSIT", "INSTALLMENT", "ORDER_EVENT")),
        or_(Cashflow.source_type != "INSTALLMENT",
            and_(Cashflow.deleted_at.is_(None), ~reversed_cashflow_condition())),
    ).order_by(Cashflow.id).execution_options(populate_existing=True)).all()
    for flow in flows:
        key = (flow.source_type, flow.source_id)
        groups[key].append(flow)
        if flow.flow_no in originals:
            changed.add(key)
            matched.add(flow.flow_no)
    if matched != originals.keys():
        raise Validation("资金明细来源已变化，请刷新后重试")
    refunds = []
    for source, number in sorted(changed):
        rows = groups[source, number]
        if source == "DEPOSIT":
            _sync_deposit(db, order, number, rows, originals, user.username)
        elif source == "INSTALLMENT":
            sync_installment_amounts(db, order, number, rows, originals, user.username, payment_fields)
        elif len(rows) == 1:
            refunds.append(rows[0])
        else:
            raise Validation("退款事件关联多笔流水，请先核对")
    return sync_refund_amounts(db, order, refunds, originals, user, previous_amounts, payment_fields) if refunds or previous_amounts else Decimal("0")
