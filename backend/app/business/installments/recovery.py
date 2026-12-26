"""分期账号回收及处置记录。"""

from __future__ import annotations

from collections.abc import Mapping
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
from app.core.state_machine import (
    ACCOUNT_TRANSITIONS,
    INSTALLMENT_TRANSITIONS,
    transition,
)
from app.domain.enums import (
    AuditAction,
    EventType,
    InstallmentDispositionAction,
    InstallmentStatus,
)
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import InstallmentDisposition
from app.domain.trade_models.order import Order, OrderEvent

from app.business.shared.installment_dates import validate_recovery_date, validate_recovery_overdue
from .write_lock import lock_installment_for_write
from ._shared import MissingInstallmentOrder, _merge_form_extra, get_installment, prepare_overdue_action
from .reconciliation import reconcile_installment
from app.shared.orders.installment_amounts import total_receivable
from app.business.inventory.identity import check_inventory_return
from app.business.inventory.account_create import create_account
from app.settings.auth.order_ownership import require_order_owner
from app.settings.field_definitions.order_types import require_order_type_by_code
from app.settings.field_definitions.sequences import next_order_no
from app.shared.business_numbering import event_no as next_event_no
from app.core.time import now_second
from app.business.shared.order_detail.timestamps import business_timestamp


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
    checked = _merge_form_extra(
        session, installment, scope="INSTRECOVER", values=form_extra,
        context={"occurred_on": occurred_on, "recovery_cost": cost, "note": note, "operator_user_ids": operator_user_ids},
    )
    assert locked_rows is not None
    prepare_overdue_action(installment, locked_rows)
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
    if order.owner_id is not None:
        # 已锁原单，遇到先锁人员的停用交接时直接重试，避免反向等待。
        require_order_owner(session, order.owner_id, nowait=True)
    reconcile_installment(session, installment, locked_rows=locked_rows)
    # 原库存保留已售状态，回收形成独立的库存和订单，避免重售改写原账。
    transition(ACCOUNT_TRANSITIONS, account.status, "RECOVER", entity="账号")
    check_inventory_return(session, account)
    new_account = create_account(
        session, actor=actor, game_account=account.game_account,
        game_type=account.game_type, business_mode=account.business_mode,
        inventory_type=account.inventory_type, game_password=account.game_password,
        camp_account=account.camp_account, channel_region=account.channel_region,
        bound_phone=account.bound_phone, has_secondary=account.has_secondary,
        secondary_images=account.secondary_images, wallet_realname=account.wallet_realname,
        wallet_realname_images=account.wallet_realname_images,
        account_description=account.account_description, account_images=account.account_images,
        note=account.note,
        extra_values=account.form_extra,
    )
    new_account.cost_amount = cost
    posted_at = now_second()
    new_account.inventory_entry_at = business_timestamp(occurred_on, posted_at)
    new_account.buy_date = occurred_on
    order_type = require_order_type_by_code(session, order.order_type)
    account_snapshot = {
        **(order.account_snapshot or {}),
        "game_account": account.game_account,
        "game_type": account.game_type,
        "game_password": account.game_password,
        "camp_account": account.camp_account,
        "channel_region": account.channel_region,
        "bound_phone": account.bound_phone,
        "has_secondary": account.has_secondary,
        "wallet_realname": account.wallet_realname,
        "note": account.note,
    }
    new_order = Order(
        order_no=next_order_no(session, order_type), order_type=order.order_type,
        trade_date=occurred_on, account_snapshot=account_snapshot,
        account_id=new_account.id, status="ACTIVE", owner_id=order.owner_id,
        created_by=actor, updated_by=actor,
    )
    session.add(new_order)
    session.flush()
    record_audit(
        session, action=AuditAction.ORDER_CREATE, entity_type="order", entity_id=new_order.order_no,
        actor=actor, after={"order_type": new_order.order_type, "status": new_order.status,
                            "recovered_from_installment": installment.inst_no},
    )
    session.add(OrderEvent(
        event_no=next_event_no(session, order_no=new_order.order_no,
                               order_id=new_order.id, event_type=EventType.BUY.value),
        order_id=new_order.id, event_type=EventType.BUY.value, amount=cost,
        portion="GROSS", occurred_on=occurred_on, is_posted=True, posted_at=posted_at,
        source_type="INSTALLMENT_RECOVERY", source_id=installment.inst_no,
        created_by=actor, updated_by=actor,
    ))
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
