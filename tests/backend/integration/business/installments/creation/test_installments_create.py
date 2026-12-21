"""API-01 分期建约条件、数据库约束与收款权限。"""

from __future__ import annotations

from integration.shared.installment_service_data import _account, _order, _contract

from datetime import date
from decimal import Decimal
import pytest
from sqlalchemy.exc import IntegrityError

from app.core.errors import Conflict, ErrorCode, Validation
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.enums import (
    InstallmentContractType,
    InstallmentStatus,
    ScheduleStatus)
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.users import User

TODAY = date(2026, 10, 12)


class TestCreateInstallmentValidation:


    def test_finance_can_collect_installment_payment_with_pool_scope(
        self, seeded_client, seeded_db
    ):
        finance_account = seeded_db.get(User, 9)
        finance_account.role = "FINANCE"
        finance_account.owner_scope = "SELF"
        finance_account.pool_ids = [1]
        seeded_db.flush()

        order = _order(seeded_db, owner_id=9)
        contract = _contract(
            seeded_db,
            order.id,
            down_payment="0",
            periods=1,
            per_period="100",
            first_due_on=TODAY,
        )
        token = build_access_token(
            CurrentUser.build(
                id=9,
                username="seeduser9",
                roles=["FINANCE"],
                owner_scope="SELF",
                pool_ids=frozenset({1}),
            )
        )
        response = seeded_client.post(
            f"/api/installments/{contract.id}/payments",
            headers={"Authorization": f"Bearer {token}", "Idempotency-Key": "finance-payment"},
            json={"amount": "100", "paid_on": TODAY.isoformat(), "pool_id": 1},
        )
        assert response.status_code == 200, response.text
        assert response.json()["schedule"]["status"] == "PAID"


    @pytest.mark.parametrize(
        "periods, principal, constraint",
        [(0, "100", "periods_positive"), (1, "700", "principal_lte_schedule_total")],
    )
    def test_installment_principal_schedule_invariant_is_closed_at_database_boundary(
        self, seeded_db, periods, principal, constraint
    ):
        order = _order(seeded_db)
        seeded_db.add(
            Installment(
                inst_no="INS-INVALID-SCHEDULE-TOTAL",
                order_id=order.id,
                contract_type=InstallmentContractType.PICKUP_SALE.value,
                principal=Decimal(principal),
                down_payment=Decimal("100"),
                service_fee=Decimal("0"),
                periods=periods,
                per_period_service_fee=Decimal("0"),
                per_period=Decimal("500"),
                paid_amount=Decimal("0"),
                waived_amount=Decimal("0"),
                status=InstallmentStatus.PENDING.value,
                created_by="pytest",
                updated_by="pytest",
            )
        )
        with pytest.raises(IntegrityError) as exc:
            seeded_db.flush()
        seeded_db.rollback()
        assert constraint in str(exc.value.orig)

    @pytest.mark.parametrize(
        "period_no, received, waived, constraint",
        [
            (-1, "0", "0", "period_no_nonnegative"),
            (2, "105", "0", "settled_amount_within_due"),
            (2, "60", "50", "settled_amount_within_due"),
        ],
    )
    def test_schedule_database_constraints(self, seeded_db, period_no, received, waived, constraint):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, periods=1, per_period="100")
        seeded_db.add(InstallmentSchedule(
            installment_id=contract.id, period_no=period_no, due_on=TODAY,
            due_amount=Decimal("100"), received_amount=Decimal(received), waived_amount=Decimal(waived),
            status=ScheduleStatus.PENDING.value,
        ))
        with pytest.raises(IntegrityError) as exc:
            seeded_db.flush()
        seeded_db.rollback()
        assert constraint in str(exc.value.orig)


    def test_per_period_service_fee_may_round_from_total(self, seeded_db):
        # 每期服务费 = 总额 / 期数（四舍五入到分），累计尾差在容差内 → 通过
        order = _order(seeded_db)
        contract = _contract(
            seeded_db,
            order.id,
            service_fee="10.00",
            periods=3,
            per_period_service_fee="3.33",
        )
        assert contract.service_fee == Decimal("10.00")
        assert contract.per_period_service_fee == Decimal("3.33")


    def test_stock_sale_requires_in_stock_account(self, seeded_db):
        # HS 订单已建但未 BUY：账号虽然已在库，但缺少买入事件 → 拒绝
        account = _account(seeded_db, "inst-pending-acc")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        with pytest.raises(Validation) as exc:
            _contract(
                seeded_db, order.id,
                contract_type=InstallmentContractType.STOCK_SALE.value,
            )
        assert exc.value.code == ErrorCode.INSTALLMENT_TYPE_INVALID
        assert "已在库" in str(exc.value)

    def test_duplicate_contract_conflicts(self, seeded_db):
        order = _order(seeded_db)
        _contract(seeded_db, order.id)
        with pytest.raises(Conflict) as exc:
            _contract(seeded_db, order.id)
        assert "已存在分期合约" in str(exc.value)


    @pytest.mark.parametrize(
        "fields, message",
        [
            pytest.param({"contract_type": "ZZ"}, "合约类型", id="unknown-contract"),
            pytest.param({"periods": 0}, "期数必须大于 0", id="zero-periods"),
            pytest.param({"down_payment": "200", "principal": "100"}, "首付不能大于本金", id="excess-down-payment"),
            pytest.param({"principal": "801"}, "本金不能大于首付与分期总额", id="principal-above-plan"),
            pytest.param(
                {'first_due_on': None},
                '首期应还日期必填',
                id="first-due-on-is-required-in-service",
            ),
            pytest.param(
                {'down_payment': '-1'},
                '不能为负数',
                id="negative-amount-is-rejected-before-flush",
            ),
            pytest.param(
                {'service_fee': '10.00', 'periods': 3, 'per_period_service_fee': '5.00'},
                '每期服务费与总额不一致',
                id="per-period-service-fee-must-reconcile-with-total",
            ),
            pytest.param(
                {'schedule': [{'period_no': 1, 'due_on': TODAY, 'unknown': '不应写入'}]},
                '分期计划字段校验失败',
                id="schedule-rejects-unknown-fields-in-service",
            ),
        ],
    )
    def test_installment_rejects_invalid_terms_or_schedule(self, seeded_db, fields, message):
        order = _order(seeded_db)
        with pytest.raises(Validation, match=message):
            _contract(
                seeded_db,
                order.id,
                **fields,
            )

    def test_cancelled_order_cannot_create_contract(self, seeded_db):
        order = _order(seeded_db)
        order.status = "CANCELLED"
        seeded_db.flush()

        with pytest.raises(Conflict) as exc:
            _contract(seeded_db, order.id)

        assert exc.value.code == ErrorCode.ORDER_STATUS_CONFLICT
