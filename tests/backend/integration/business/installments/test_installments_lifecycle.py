"""API-01 分期收款与交付规则。"""

from __future__ import annotations

from integration.shared.installment_service_data import _order, _contract

from datetime import date
from decimal import Decimal
import pytest
from sqlalchemy import select

from app.core.errors import Conflict, NotFound, Validation
from app.domain.enums import (
    InstallmentStatus,
    ScheduleStatus)
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.foundation import AuditLog
from app.business.installments.dispositions import delivery as inst_delivery
from app.business.installments.repayments.settlement import settle_early
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.installments.repayments.extend import extend_schedule as inst_extend

TODAY = date(2026, 10, 12)
PAST = date(2026, 9, 1)


class TestPayGuards:
    def test_payment_and_early_settlement_record_distinct_audit_actions(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, down_payment="100", periods=1, per_period="300")
        inst_pay(seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY, period_no=0, actor="cashier")
        assert contract.updated_by == "cashier"
        with pytest.raises(Validation, match="请选择资金账户"):
            inst_pay(seeded_db, contract.id, amount=Decimal("300"), paid_on=TODAY, period_no=1, actor="cashier")
        with pytest.raises(Validation, match="请选择资金账户"):
            settle_early(seeded_db, contract.id, paid_on=TODAY, actor="cashier")
        settle_early(seeded_db, contract.id, pool_id=2, paid_on=TODAY, actor="cashier")
        actions = list(seeded_db.scalars(select(AuditLog.action).where(
            AuditLog.entity_type == "installment", AuditLog.entity_id == contract.inst_no,
            AuditLog.actor == "cashier",
        ).order_by(AuditLog.id)))
        assert actions == ["INSTALLMENT_PAYMENT", "INSTALLMENT_PAYMENT", "INSTALLMENT_EARLY_SETTLE"]

    def test_payment_failure_does_not_mutate_contract_or_schedule(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="100", periods=1, per_period="300"
        )
        with pytest.raises(NotFound):
            inst_pay(
                seeded_db,
                contract.id,
                amount=Decimal("100"),
                paid_on=TODAY,
                period_no=0,
                pool_id=999999,
                actor="cashier",
            )

        seeded_db.commit()
        seeded_db.refresh(contract)
        schedule = seeded_db.scalar(
            select(InstallmentSchedule).where(
                InstallmentSchedule.installment_id == contract.id,
                InstallmentSchedule.period_no == 0,
            )
        )
        assert contract.paid_amount == Decimal("0.00")
        assert contract.status == InstallmentStatus.PENDING.value
        assert contract.updated_by == "pytest"
        assert schedule.received_amount == Decimal("0.00")
        assert schedule.status == ScheduleStatus.PENDING.value

    def test_payment_amount_is_business_error_in_service(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id)
        with pytest.raises(Validation, match="必须大于 0"):
            inst_pay(
                seeded_db,
                contract.id,
                pool_id=1, amount=Decimal("0"),
                paid_on=TODAY,
                actor="pytest",
            )

    def test_pay_identifies_missing_contract_and_period(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, periods=1)
        for contract_id, period_no, message in (
            (999999, 1, "分期合约 999999 不存在"),
            (contract.id, 99, "期次 99 不存在"),
        ):
            with pytest.raises(NotFound, match=message):
                inst_pay(
                    seeded_db, contract_id, pool_id=1, amount=Decimal("100"), paid_on=TODAY,
                    period_no=period_no, actor="pytest",
                )

    def test_pay_without_period_auto_picks_first_unpaid(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="100", periods=2, per_period="300"
        )
        # 未指定期次：按到期日顺序取第一笔未收满 → 期次 0（首付）
        _, first = inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY,
            actor="pytest",
        )
        assert first.period_no == 0
        # 期次 0 收满后自动落到期次 1
        _, second = inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY,
            actor="pytest",
        )
        assert second.period_no == 1
        assert second.status == ScheduleStatus.PARTIAL.value

    def test_pay_without_period_uses_due_date_after_extension(self, seeded_db):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, down_payment="0", periods=2, per_period="300")
        inst_extend(
            seeded_db, contract.id, period_no=1, new_due_on=date(2027, 1, 1),
            reason="客户申请", actor="pytest",
        )
        _, schedule = inst_pay(seeded_db, contract.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, actor="pytest")
        assert schedule.period_no == 2
        assert schedule.received_amount == Decimal("50.00")

# ------------------------------------------------------------------ 交付守卫
class TestDeliverGuards:
    def _settled(self, seeded_db) -> Installment:
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="100", periods=1, per_period="500"
        )
        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY,
            period_no=0, actor="pytest",
        )
        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("500"), paid_on=TODAY,
            period_no=1, actor="pytest",
        )
        return contract

    def test_delivery_binding_requirements(self, seeded_db):
        from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

        from app.domain.trade_models.form_config import OrderFormField
        from app.settings.field_definitions.catalog_seed import seed_catalog

        contract = self._settled(seeded_db)
        seed_catalog(seeded_db, actor="pytest")
        field = seeded_db.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == "INSTDELIVER", OrderFormField.field_key == "note",
        ))
        assert field.label == "换绑说明" and not field.required
        field.label, field.required = "交付核验说明", True
        seeded_db.flush()
        with pytest.raises(Validation, match="交付核验说明"):
            inst_delivery.deliver(seeded_db, contract.id, delivered_on=TODAY, actor="pytest", note="  ",
                                  form_extra={"note": "不能替代正文"})
        for key, label in (("bound_phone", "换绑手机号"), ("bound_phone_owner", "手机号绑定人")):
            create_order_form_field(seeded_db, order_type_code="INSTDELIVER", field_key=key,
                                    label=label, required=True, actor="pytest")
        args = dict(delivered_on=TODAY, note="换绑凭证", actor="pytest")
        with pytest.raises(Validation, match="换绑手机号"):
            inst_delivery.deliver(seeded_db, contract.id, **args, form_extra={"bound_phone": "伪造"})
        with pytest.raises(Validation, match="手机号绑定人"):
            inst_delivery.deliver(seeded_db, contract.id, **args, bound_phone="13800000001", bound_phone_owner="  ")
        assert contract.status == InstallmentStatus.SETTLED.value
        inst_delivery.deliver(seeded_db, contract.id, **args, bound_phone="13800000001", bound_phone_owner="王明")
        assert contract.status == InstallmentStatus.DELIVERED.value

    def test_delivery_requires_proof_and_blocks_further_payment(self, seeded_db):
        contract = self._settled(seeded_db)
        with pytest.raises(Validation) as exc:
            inst_delivery.deliver(
                seeded_db, contract.id,
                delivered_on=TODAY, note="", actor="pytest",
            )
        assert "换绑凭证" in str(exc.value)
        inst_delivery.deliver(
            seeded_db,
            contract.id,
            delivered_on=TODAY,
            note="交付凭证",
            actor="delivery",
        )
        assert contract.updated_by == "delivery"
        with pytest.raises(Conflict) as exc:
            inst_pay(
                seeded_db, contract.id, pool_id=1, amount=Decimal("1"), paid_on=TODAY,
                actor="pytest",
            )
        assert "不可收款" in str(exc.value)
