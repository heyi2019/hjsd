"""分期账号回收及处置记录。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date
from decimal import Decimal
from typing import Any
from app.core.input_validation import required_text
from app.shared.audit import record_audit
from app.core.security import CurrentUser
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import (
    Conflict,
    NotFound,
    Validation,
)
from app.core.money import to_money
from app.shared.operation_operators import upsert_operation_operators
from app.core.state_machine import INSTALLMENT_TRANSITIONS, transition
from app.domain.enums import AuditAction, InstallmentDispositionAction, InstallmentStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment, InstallmentDisposition, InstallmentSchedule
from app.domain.trade_models.order import Order

from app.business.shared.installments.dates import validate_recovery_date, validate_recovery_overdue
from .recovered_stock import create_recovered_stock
from ..write_lock import lock_installment_for_write
from app.business.installments.queries.contract_access import MissingInstallmentOrder, get_installment
from app.business.installments.form_fields import merge_form_extra
from app.business.installments.schedule_rules import prepare_overdue_action
from ..reconciliation import reconcile_installment
from app.shared.orders.installment_amounts import total_receivable
from app.settings.auth.order_ownership import require_order_operator
from app.business.shared.order_detail.timestamps import business_timestamp


def _recovery_source(
    session: Session, installment: Installment, occurred_on: date, locked_rows: Sequence[InstallmentSchedule],
) -> tuple[Order, Account]:
    if installment.status not in {
        InstallmentStatus.OVERDUE.value,
        InstallmentStatus.DEFAULTED.value,
    }:
        raise Validation("只有逾期或违约合约可以回收账号")
    if to_money(installment.paid_amount) >= total_receivable(installment):
        raise Validation("分期已收齐，请确认追偿结清，不能回收账号")
    order = session.get(Order, installment.order_id)
    if order is None:
        raise Validation("分期合约没有所属订单")
    if order.account_id is None:
        raise Validation("分期合约没有可回收的账号")
    account = session.get(Account, order.account_id)
    if account is None:
        raise NotFound("分期合约关联账号不存在")
    existing = session.scalar(
        select(InstallmentDisposition).where(
            InstallmentDisposition.installment_id == installment.id,
            InstallmentDisposition.action == InstallmentDispositionAction.RECOVER.value,
        )
    )
    if existing is not None:
        raise Conflict("该分期合约已登记回收")
    validate_recovery_overdue(session, installment, occurred_on, locked_rows=locked_rows)
    for uid in sorted(order.business_operator_ids):
        # 已锁原单，遇到先锁人员的停用交接时直接重试，避免反向等待。
        require_order_operator(session, uid, nowait=True)
    return order, account


def recover_account(
    session: Session,
    installment_id: int,
    *,
    occurred_on: date,
    recovery_cost: Decimal,
    actor: str,
    note: str,
    form_extra: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
) -> InstallmentDisposition:
    """登记账号回收并关闭原分期，不改写原分期应收。"""
    try:
        installment, locked_rows = lock_installment_for_write(
            session, installment_id, user, expected_revision=expected_revision,
            reopen_actor=actor, require_plan=True,
        )
    except MissingInstallmentOrder as exc:
        raise Validation("分期合约没有所属订单") from exc
    text_note = required_text(note, field="note", message="回收必须填写说明")
    cost = to_money(recovery_cost, field="recovery_cost")
    if cost < 0:
        raise Validation("回收成本不能为负数")
    validate_recovery_date(session, installment, occurred_on)
    checked = merge_form_extra(
        session, installment, scope="INSTRECOVER", values=form_extra,
        context={"occurred_on": occurred_on, "recovery_cost": cost, "note": note, "operator_user_ids": operator_user_ids},
    )
    assert locked_rows is not None
    prepare_overdue_action(installment, locked_rows)
    order, account = _recovery_source(session, installment, occurred_on, locked_rows)
    reconcile_installment(session, installment, locked_rows=locked_rows)
    new_order, posted_at = create_recovered_stock(
        session, installment, order, account, cost=cost, occurred_on=occurred_on, actor=actor,
    )
    installment.status = transition(
        INSTALLMENT_TRANSITIONS, installment.status, "CLOSE", entity="分期合约"
    )
    installment.bad_debt_amount = max(
        Decimal("0"),
        total_receivable(installment) - to_money(installment.paid_amount),
    )
    installment.updated_by = actor
    disposition = InstallmentDisposition(
        installment_id=installment.id,
        account_id=account.id,
        action=InstallmentDispositionAction.RECOVER.value,
        occurred_on=occurred_on,
        related_order_id=new_order.id,
        note=text_note,
        created_by=actor,
        updated_by=actor,
    )
    session.add(disposition)
    session.flush()
    record_audit(
        session,
        action=AuditAction.INSTALLMENT_RECOVER,
        entity_type="installment",
        entity_id=installment.inst_no,
        actor=actor,
        after={
            "account_id": account.id,
            "recovered_order_id": new_order.id,
            **({"form_extra": checked} if checked else {}),
            "recovery_cost": str(cost),
            "occurred_on": occurred_on.isoformat(),
            "status": installment.status,
            "bad_debt_amount": str(to_money(installment.bad_debt_amount)),
        },
        reason=text_note,
    )
    upsert_operation_operators(
        session,
        entity_type="installment",
        entity_id=installment.inst_no,
        operation_key="RECOVER",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=business_timestamp(occurred_on, posted_at),
    )
    return disposition


def list_dispositions(
    session: Session,
    installment_id: int,
    user: CurrentUser | None = None,
) -> list[InstallmentDisposition]:
    """返回分期账号处置历史，按发生时间和登记顺序排列。"""
    installment = get_installment(session, installment_id, user)
    return list(
        session.scalars(
            select(InstallmentDisposition)
            .where(InstallmentDisposition.installment_id == installment.id)
            .order_by(InstallmentDisposition.occurred_on, InstallmentDisposition.id)
        ).all()
    )
