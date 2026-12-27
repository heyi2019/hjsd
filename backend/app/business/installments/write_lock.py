"""分期写入前锁定并复核当前合约、收款计划及交付资料。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.installments.queries.contract_access import get_installment
from app.business.shared.installments.payments import lock_schedule
from app.business.shared.installments.reopen import last_reopened_id, retire_settlement_actions
from app.business.installments.queries.order_context import binding_context
from app.business.shared.installments.revision import installment_revision
from app.core.errors import Conflict, ErrorCode
from app.core.security import CurrentUser
from app.core.write_revision import check_revision
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order


def lock_installment_for_write(
    db: Session, installment_id: int, user: CurrentUser | None, *,
    expected_revision: str | None, reopen_actor: str | None = None, from_order: bool = False,
    delivery: dict[str, str | None] | None = None,
    require_plan: bool = False,
) -> tuple[Installment, list[InstallmentSchedule] | None]:
    """先锁订单和合约，核对版本后才归档旧结清动作，写入沿用同一份锁定数据。"""
    item = get_installment(db, installment_id, user, for_update=True)
    rows = lock_schedule(db, item) if require_plan or (expected_revision is not None and not from_order) else None
    if expected_revision is not None or delivery is not None:
        _check_revision(db, item, expected_revision, rows, from_order=from_order, delivery=delivery)
    if (reopen_actor and item.status in {"PENDING", "ACTIVE", "OVERDUE"}
            and last_reopened_id(db, item.inst_no)
            and retire_settlement_actions(db, item, reopen_actor)):
        item.status = "DEFAULTED"
    return item, rows


def _check_revision(
    db: Session, item: Installment, expected: str | None,
    rows: list[InstallmentSchedule] | None, *,
    from_order: bool, delivery: dict[str, str | None] | None,
) -> None:
    context = None
    if not from_order and item.status == "SETTLED":
        order = db.get_one(Order, item.order_id)
        phone = None
        if order.account_id is not None:
            # 手机号可能取自库存，锁定后再按列表相同口径读取。
            phone = db.scalar(select(Account.bound_phone).where(Account.id == order.account_id).with_for_update())
        context = binding_context(order, phone)
    if expected is None:
        # 旧客户端可首次补录或原样提交，改写已有换绑资料需要刷新后确认。
        if context and delivery is not None:
            for key in ("bound_phone", "bound_phone_owner"):
                value = (delivery[key] or "").strip()
                if value and context[key] and value != context[key]:
                    raise Conflict("换绑资料与当前记录不一致，请刷新后重新核对。", code=ErrorCode.VERSION_CONFLICT)
        return
    check_revision(expected, installment_revision(item, () if from_order else rows or (), order_context=context),
                   "分期合约或换绑资料" if context else "分期合约或收款计划")
