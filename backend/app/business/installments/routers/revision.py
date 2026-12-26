"""分期写入前锁定并复核当前合约、收款计划及交付资料。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.installments._shared import get_installment
from app.business.installments.operation_schema import DeliverIn
from app.business.installments.queries.order_context import installment_order_context
from app.business.shared.installment_revision import installment_revision
from app.core.errors import Conflict, ErrorCode
from app.core.security import CurrentUser
from app.core.write_revision import check_revision
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import InstallmentSchedule
from app.domain.trade_models.order import Order


def check_installment_revision(
    db: Session, installment_id: int, user: CurrentUser, expected: str | None,
    *, from_order: bool = False, delivery: DeliverIn | None = None,
) -> None:
    if expected is None and delivery is None:
        return
    item = get_installment(db, installment_id, user, for_update=True)
    context = None
    if not from_order and item.status == "SETTLED":
        order = db.get_one(Order, item.order_id)
        if order.account_id is not None:
            # 手机号可能取自库存，锁定后再按列表相同口径读取。
            db.get(Account, order.account_id, with_for_update=True, populate_existing=True)
        context = installment_order_context(db, [order], [item], user=user)[item.id]
    if expected is None:
        # 旧客户端可首次补录或原样提交，改写已有换绑资料需要刷新后确认。
        if context and delivery is not None:
            for key in ("bound_phone", "bound_phone_owner"):
                value = (getattr(delivery, key) or "").strip()
                if value and context[key] and value != context[key]:
                    raise Conflict("换绑资料与当前记录不一致，请刷新后重新核对。", code=ErrorCode.VERSION_CONFLICT)
        return
    rows = [] if from_order else db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == installment_id,
    ).execution_options(populate_existing=True)).all()
    check_revision(expected, installment_revision(item, rows, order_context=context),
                   "分期合约或换绑资料" if context else "分期合约或收款计划")
