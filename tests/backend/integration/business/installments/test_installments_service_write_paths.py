"""API-01 分期减免、展期、结清和回收写入规则。"""

from __future__ import annotations

from integration.shared.installment_service_data import TODAY, FUTURE, _order, _contract

from decimal import Decimal

import pytest
from sqlalchemy import select

from app.core.errors import Conflict, NotFound, Validation
from app.domain.enums import (
    InstallmentStatus,
    ScheduleStatus)
from app.domain.trade_models.installment import InstallmentSchedule
from app.business.installments import recovery as inst_recovery
from app.business.installments.repayments.waive import waive_schedule as inst_waive
from app.business.installments.repayments.extend import extend_schedule as inst_extend
from app.business.installments.repayments import settlement as inst_settlement

def test_waive_rejects_completed_period(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    schedule = seeded_db.scalar(
        select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == contract.id,
            InstallmentSchedule.period_no == 1,
        )
    )
    schedule.status = ScheduleStatus.PAID.value
    seeded_db.flush()
    with pytest.raises(Validation, match="已完成期次不可减免"):
        inst_waive(
            seeded_db,
            contract.id,
            period_no=1,
            amount=Decimal("10"),
            waived_on=TODAY,
            actor="pytest",
            reason="减免",
        )  # 800-801

def test_waive_rejects_amount_over_outstanding(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id, per_period="300")
    with pytest.raises(Validation, match="减免金额超过未收金额"):
        inst_waive(
            seeded_db,
            contract.id,
            period_no=1,
            amount=Decimal("99999"),
            waived_on=TODAY,
            actor="pytest",
            reason="减免",
        )  # 803-809

# ------------------------------------------------------------- 展期：期次守卫
def test_extend_rejects_missing_period(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    with pytest.raises(NotFound, match="期次 99 不存在"):
        inst_extend(
            seeded_db,
            contract.id,
            period_no=99,
            new_due_on=FUTURE,
            actor="pytest",
            reason="展期",
        )  # 870-877

def test_extend_rejects_received_period(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    schedule = seeded_db.scalar(
        select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == contract.id,
            InstallmentSchedule.period_no == 1,
        )
    )
    schedule.received_amount = Decimal("1")
    seeded_db.flush()
    with pytest.raises(Validation, match="已收期不可展期"):
        inst_extend(
            seeded_db,
            contract.id,
            period_no=1,
            new_due_on=FUTURE,
            actor="pytest",
            reason="展期",
        )  # 878-879

def test_extend_rejects_completed_period(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    schedule = seeded_db.scalar(
        select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == contract.id,
            InstallmentSchedule.period_no == 1,
        )
    )
    schedule.status = ScheduleStatus.WAIVED.value
    seeded_db.flush()
    with pytest.raises(Validation, match="已完成期次不可展期"):
        inst_extend(
            seeded_db,
            contract.id,
            period_no=1,
            new_due_on=FUTURE,
            actor="pytest",
            reason="展期",
        )  # 880-881

def test_extend_rejects_earlier_due_on(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id, first_due_on=FUTURE)
    with pytest.raises(Validation, match="展期后的到期日必须晚于原到期日"):
        inst_extend(
            seeded_db,
            contract.id,
            period_no=1,
            new_due_on=TODAY,
            actor="pytest",
            reason="展期",
        )  # 882-883

def test_extend_resets_overdue_period_to_pending(seeded_db):
    from datetime import date, timedelta

    future = date.today() + timedelta(days=30)
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    schedule = seeded_db.scalar(
        select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == contract.id,
            InstallmentSchedule.period_no == 1,
        )
    )
    schedule.status = ScheduleStatus.OVERDUE.value
    seeded_db.flush()
    updated = inst_extend(
        seeded_db,
        contract.id,
        period_no=1,
        new_due_on=future,
        actor="pytest",
        reason="展期",
    )
    assert updated.status == ScheduleStatus.PENDING.value  # 884-887
    assert updated.due_on == future

# --------------------------------------------------------- 提前结清：状态守卫
def test_settle_early_rejects_settled_contract(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    contract.status = InstallmentStatus.SETTLED.value
    seeded_db.flush()
    with pytest.raises(Conflict, match="不可提前结清"):
        inst_settlement.settle_early(
            seeded_db, contract.id, pool_id=1, paid_on=TODAY, actor="pytest"
        )  # 947-956

def test_settle_early_rejects_when_nothing_outstanding(seeded_db):
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id)
    for row in seeded_db.scalars(
        select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == contract.id
        )
    ).all():
        row.received_amount = row.due_amount
    seeded_db.flush()
    with pytest.raises(Validation, match="合约没有剩余应收"):
        inst_settlement.settle_early(
            seeded_db, contract.id, pool_id=1, paid_on=TODAY, actor="pytest"
        )  # 957-967

# ----------------------------------------------------------- 账号回收：处置守卫
def test_recover_rejects_contract_not_overdue(seeded_db):
    from datetime import date, timedelta
    order = _order(seeded_db, order_type="TH")
    contract = _contract(seeded_db, order.id, first_due_on=date.today() + timedelta(days=1))
    assert contract.status in {
        InstallmentStatus.PENDING.value,
        InstallmentStatus.ACTIVE.value,
    }
    with pytest.raises(Validation, match="只有逾期或违约合约可以回收账号"):
        inst_recovery.recover_account(
            seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="回收", recovery_cost=0
        )  # 1054-1058
