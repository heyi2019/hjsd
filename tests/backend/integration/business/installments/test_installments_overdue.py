"""API-01 分期逾期、延期、违约与结清契约。"""

from __future__ import annotations

from integration.shared.installment_service_data import _order, _contract

from datetime import date, timedelta
from decimal import Decimal
import pytest
from sqlalchemy import select

from app.core.errors import Conflict, Validation
from app.core.security import CurrentUser
from app.business.installments.queries.contracts import list_installments
from app.business.installments.queries.totals import installment_totals
from app.business.installments.routers.responses import installment_output, installment_outputs
from app.domain.enums import (
    AuditAction,
    InstallmentStatus,
    ScheduleStatus)
from app.domain.foundation import AuditLog
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.shared.orders.installment_amounts import total_receivable
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.installments.repayments.waive import waive_schedule as inst_waive
from app.business.installments.repayments.extend import extend_schedule as inst_extend
from app.business.installments.dispositions.default import mark_default
from app.business.installments.repayments import settlement as inst_settlement

TODAY = date(2026, 10, 12)
PAST = date(2026, 9, 1)


def _legacy_overdue(db, contract: Installment, *periods: int):
    """模拟历史合约与期次已保存的逾期状态。"""
    contract.status = InstallmentStatus.OVERDUE.value
    for row in db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == contract.id, InstallmentSchedule.period_no.in_(periods),
    )):
        row.status = ScheduleStatus.OVERDUE.value
    db.flush()


class TestMarkOverdue:
    """验证自动逾期和历史逾期状态的兼容行为。"""
    def test_status_filter_partitions_collectible_contracts_by_actual_due_date(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, down_payment="0", periods=2, per_period="300",
                             first_due_on=date.today() - timedelta(days=3))
        inst_pay(seeded_db, contract.id, pool_id=1, amount="70", period_no=1, paid_on=date.today(), actor="pytest")
        for expected in ("OVERDUE", "ACTIVE"):
            for status in ("OVERDUE", "ACTIVE"):
                rows = list_installments(seeded_db, status=status, order_id=order.id)
                totals = installment_totals(seeded_db, status=status, order_id=order.id)
                assert [item.id for item in rows] == ([contract.id] if status == expected else [])
                assert totals["total_count"] == len(rows)
                assert totals["total_paid"] == (contract.paid_amount if rows else 0)
            if expected == "OVERDUE":
                inst_pay(seeded_db, contract.id, pool_id=1, amount="230", period_no=1, paid_on=date.today(), actor="pytest")

    def test_overdue_contract_can_default_without_manual_marking(self, seeded_db):

        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, down_payment="0", periods=1,
                             per_period="300", first_due_on=date.today() - timedelta(days=5))
        output = installment_output(seeded_db, contract, CurrentUser.build(id=1, username="admin", roles=["ADMIN"]))
        assert output.is_overdue
        assert "default" in output.available_actions
        assert "recover" in output.available_actions
        defaulted = mark_default(seeded_db, contract.id, actor="risk", reason="逾期未还")
        assert defaulted.status == InstallmentStatus.DEFAULTED.value

    def test_partial_payment_keeps_overdue_then_clearing_last_overdue_restores_active(self, seeded_db):
        today = date.today()
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="0", periods=2, per_period="300",
            first_due_on=today - timedelta(days=5),
        )
        _legacy_overdue(seeded_db, contract, 1)
        assert contract.status == InstallmentStatus.OVERDUE.value
        _, schedule = inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=today, period_no=1, actor="pytest",
        )
        assert schedule.status == ScheduleStatus.OVERDUE.value
        summary, = installment_outputs(seeded_db, [contract])
        assert (summary.overdue_days, summary.overdue_remaining) == (5, Decimal("200.00"))
        assert contract.status == InstallmentStatus.OVERDUE.value
        _, schedule = inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("200"), paid_on=today, period_no=1, actor="pytest",
        )
        assert schedule.status == ScheduleStatus.PAID.value
        assert contract.status == InstallmentStatus.ACTIVE.value

    def test_extension_restores_pending_only_after_all_overdue_periods_are_cleared(self, seeded_db):
        today = date.today()
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="0", periods=2, per_period="300",
            first_due_on=today - timedelta(days=45),
        )
        _legacy_overdue(seeded_db, contract, 1, 2)
        summary, = installment_outputs(seeded_db, [contract])
        assert (summary.overdue_days, summary.overdue_remaining) == (45, Decimal("600.00"))
        first = inst_extend(
            seeded_db, contract.id, period_no=1, new_due_on=today - timedelta(days=10),
            actor="pytest", reason="部分展期",
        )
        assert first.status == ScheduleStatus.OVERDUE.value
        assert contract.status == InstallmentStatus.OVERDUE.value
        extended = inst_extend(
            seeded_db, contract.id, period_no=1, new_due_on=today + timedelta(days=7),
            actor="pytest", reason="继续展期",
        )
        assert contract.status == InstallmentStatus.OVERDUE.value
        assert extended.status == ScheduleStatus.PENDING.value
        assert extended.due_on == today + timedelta(days=7)
        summary, = installment_outputs(seeded_db, [contract])
        assert summary.overdue_days == (today - summary.next_payment.due_on).days
        assert summary.overdue_remaining == Decimal("300.00")
        inst_extend(
            seeded_db, contract.id, period_no=2, new_due_on=today + timedelta(days=14),
            actor="pytest", reason="二期展期",
        )
        assert contract.status == InstallmentStatus.PENDING.value
        summary, = installment_outputs(seeded_db, [contract])
        assert summary.overdue_days is summary.overdue_remaining is None

    def test_waiving_last_overdue_period_restores_unpaid_contract(self, seeded_db):
        today = date.today()
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="0", periods=2, per_period="300",
            first_due_on=today - timedelta(days=5),
        )
        _legacy_overdue(seeded_db, contract, 1)
        schedule = inst_waive(
            seeded_db, contract.id, period_no=1, amount=Decimal("300"), waived_on=today,
            actor="pytest", reason="审批减免",
        )
        assert schedule.status == ScheduleStatus.WAIVED.value
        assert contract.status == InstallmentStatus.PENDING.value

    def test_terminal_contract_is_not_marked_overdue(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db,
            order.id,
            down_payment="0",
            periods=1,
            per_period="300",
            first_due_on=PAST,
        )
        contract.status = InstallmentStatus.CANCELLED.value
        seeded_db.flush()

        summary, = installment_outputs(seeded_db, [contract])
        assert not summary.is_overdue and summary.display_status == "CANCELLED"
        schedules = seeded_db.scalars(
            select(InstallmentSchedule).where(
                InstallmentSchedule.installment_id == contract.id
            )
        ).all()
        assert all(row.status != ScheduleStatus.OVERDUE.value for row in schedules)

    def test_overdue_pickup_settles_after_last_payment(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db,
            order.id,
            down_payment="0",
            periods=1,
            per_period="300",
            first_due_on=PAST,
        )

        summary, = installment_outputs(seeded_db, [contract])
        assert summary.is_overdue and summary.display_status == "OVERDUE"
        assert contract.status == InstallmentStatus.PENDING.value
        paid, schedule = inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("300"),
            paid_on=TODAY, period_no=1, actor="pytest",
        )
        assert schedule.status == ScheduleStatus.PAID.value
        assert paid.status == InstallmentStatus.SETTLED.value

    def test_settle_early_collects_all_remaining_schedules(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db,
            order.id,
            down_payment="100",
            periods=2,
            per_period="300",
        )
        inst_pay(
            seeded_db,
            contract.id,
            pool_id=1, amount=Decimal("100"),
            paid_on=TODAY,
            period_no=0,
            actor="pytest",
        )

        settled = inst_settlement.settle_early(
            seeded_db, contract.id, pool_id=1, paid_on=TODAY, actor="pytest"
        )

        assert settled.status == InstallmentStatus.SETTLED.value
        assert settled.paid_amount == Decimal("700.00")
        schedules = seeded_db.scalars(
            select(InstallmentSchedule)
            .where(InstallmentSchedule.installment_id == contract.id)
            .order_by(InstallmentSchedule.period_no)
        ).all()
        assert [row.status for row in schedules] == [
            ScheduleStatus.PAID.value,
            ScheduleStatus.PAID.value,
            ScheduleStatus.PAID.value,
        ]


    def test_overdue_read_and_default_keep_unpaid_schedules(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db,
            order.id,
            down_payment="100",
            periods=1,
            per_period="300",
            first_due_on=PAST,
        )
        inst_pay(
            seeded_db,
            contract.id,
            pool_id=1, amount=Decimal("100"),
            paid_on=TODAY,
            period_no=0,
            actor="pytest",
        )
        summary, = installment_outputs(seeded_db, [contract])
        assert [row.period_no for row in summary.schedules if row.display_status == "OVERDUE"] == [1]
        assert seeded_db.scalar(select(AuditLog).where(
            AuditLog.action == AuditAction.INSTALLMENT_OVERDUE.value, AuditLog.entity_id == contract.inst_no,
        )) is None

        with pytest.raises(Validation, match="违约处置必须填写原因"):
            mark_default(seeded_db, contract.id, actor="risk", reason=123)
        defaulted = mark_default(
            seeded_db, contract.id, actor="risk", reason="逾期未还"
        )

        assert defaulted.status == InstallmentStatus.DEFAULTED.value
        with pytest.raises(Conflict, match="不可提前结清"):
            inst_settlement.settle_early(seeded_db, contract.id, pool_id=1, paid_on=TODAY, actor="pytest")
        schedule = seeded_db.scalar(
            select(InstallmentSchedule).where(
                InstallmentSchedule.installment_id == contract.id,
                InstallmentSchedule.period_no == 1,
            )
        )
        assert schedule.received_amount == Decimal("0.00")
        audit = seeded_db.scalar(
            select(AuditLog)
            .where(
                AuditLog.action == AuditAction.INSTALLMENT_DEFAULT.value,
                AuditLog.entity_id == contract.inst_no,
            )
            .order_by(AuditLog.id.desc())
        )
        assert audit is not None
        assert audit.reason == "逾期未还"

        with pytest.raises(Validation, match="逾期"):
            other_order = _order(seeded_db)
            other_contract = _contract(seeded_db, other_order.id, down_payment="0", first_due_on=date.today() + timedelta(days=30))
            mark_default(
                seeded_db, other_contract.id, actor="risk", reason="未逾期"
            )

    def test_payment_after_default_does_not_rewrite_default_status(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db,
            order.id,
            down_payment="0",
            periods=1,
            per_period="300",
            first_due_on=PAST,
        )
        mark_default(
            seeded_db, contract.id, actor="risk", reason="逾期未还"
        )

        paid, _schedule = inst_pay(
            seeded_db,
            contract.id,
            pool_id=1, amount=Decimal("300"),
            paid_on=TODAY,
            period_no=1,
            actor="collector",
        )

        assert paid.paid_amount == Decimal("300.00")
        assert paid.status == InstallmentStatus.DEFAULTED.value
        from app.business.installments.dispositions.recovery import recover_account
        with pytest.raises(Validation, match="已收齐"):
            recover_account(seeded_db, contract.id, occurred_on=TODAY, actor="risk", note="回收", recovery_cost=0)
        closed = inst_settlement.settle_early(seeded_db, contract.id, paid_on=TODAY, actor="collector",
                                               confirm_recovery=True)
        assert closed.status == "SETTLED"
        assert closed.paid_amount == Decimal("300.00")


    def test_waive_schedule_reduces_receivable_and_keeps_unpaid_history(
        self, seeded_db
    ):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="100", periods=1, per_period="300"
        )

        schedule = inst_waive(
            seeded_db,
            contract.id,
            period_no=1,
            amount=Decimal("300"),
            waived_on=TODAY,
            actor="risk",
            reason="经审批减免",
        )

        seeded_db.refresh(contract)
        assert schedule.status == ScheduleStatus.WAIVED.value
        assert schedule.due_amount == Decimal("300.00")
        assert schedule.waived_amount == Decimal("300.00")
        assert contract.waived_amount == Decimal("300.00")
        assert total_receivable(contract) == Decimal("100.00")
        with pytest.raises(Validation, match="超过剩余应收"):
            inst_pay(
                seeded_db, contract.id, pool_id=1, amount=Decimal("301"), paid_on=TODAY,
                period_no=1, actor="pytest",
            )

    def test_waive_received_schedule_is_rejected(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, periods=1, per_period="300")
        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY,
            period_no=0, actor="pytest",
        )
        with pytest.raises(Validation, match="已收期"):
            inst_waive(
                seeded_db,
                contract.id,
                period_no=0,
                amount=Decimal("1"),
                waived_on=TODAY,
                actor="risk",
                reason="不应修改",
            )


@pytest.mark.parametrize("periods", [12, 60, 120])
def test_settlement_batch_keeps_each_payment_and_audit(seeded_db, periods):
    """多期提前结清逐笔保留实收流水、操作人和累计金额审计。"""
    from collections import Counter
    from time import perf_counter
    from sqlalchemy import event
    from app.domain.trade_models.cashflow import Cashflow
    from app.shared.operation_operators import list_operation_operators

    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=periods)
    counts = Counter()

    def count_sql(conn, cursor, statement, parameters, context, many):
        counts[" ".join(statement.split()[:2])] += 1

    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", count_sql)
    start = perf_counter()
    try:
        inst_settlement.settle_early(seeded_db, contract.id, pool_id=1, paid_on=TODAY, actor="pytest")
        seeded_db.flush()
    finally:
        event.remove(connection, "before_cursor_execute", count_sql)
    print(f"settlement periods={periods} sql={counts.total()} seconds={perf_counter() - start:.4f}")
    assert counts["SELECT business_operation_operators.id,"] <= 1
    assert counts["UPDATE cashflow"] == 0
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.source_id == contract.inst_no)).all()
    logs = seeded_db.scalars(select(AuditLog).where(
        AuditLog.entity_id == contract.inst_no, AuditLog.action == AuditAction.INSTALLMENT_PAYMENT,
    ).order_by(AuditLog.id)).all()
    operations = list_operation_operators(seeded_db, entity_type="installment", entity_id=contract.inst_no)
    assert len(flows) == len(logs) == periods
    assert all(flow.operator_user_ids == logs[0].after_json["operator_user_ids"] for flow in flows)
    assert all(op.operator_user_ids == flows[0].operator_user_ids for op in operations if op.operation_key.startswith("PAY:"))
    assert {flow.flow_no for flow in flows} == {log.after_json["flow_no"] for log in logs}
    assert {op.operation_key for op in operations if op.operation_key.startswith("PAY:")} == {
        f"PAY:{log.after_json['period_no']}:{log.after_json['flow_no']}" for log in logs
    }
    assert [Decimal(log.after_json["paid_total"]) for log in logs] == [300 * i for i in range(1, periods + 1)]
    assert contract.status == "SETTLED" and contract.paid_amount == 300 * periods


def test_collection_reads_share_business_day(seeded_client, seeded_db, headers, monkeypatch):
    """合约筛选、期次状态、合计和回款提醒使用请求开始时的日期。"""
    from app.business.installments.routers import contracts_router

    class RequestDay(date):
        @classmethod
        def today(cls):
            return TODAY

    monkeypatch.setattr(contracts_router, "date", RequestDay)
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, first_due_on=TODAY)
    params = {"order_id": contract.order_id, "status": "DUE_TODAY"}
    page = seeded_client.get("/api/installments", params=params, headers=headers).json()
    totals = seeded_client.get("/api/installments/totals", params=params, headers=headers).json()
    assert page["total"] == totals["total_count"] == totals["reminders"]["DUE_TODAY"]["count"] == 1
    assert not page["items"][0]["is_overdue"]
    assert totals["overdue_count"] == totals["reminders"]["OVERDUE"]["count"] == 0
