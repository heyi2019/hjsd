"""INSTALLMENT-01 账号、分期、押金和返点的跨业务联动。"""
from __future__ import annotations

from uuid import uuid4

from integration.shared.deposit_test_data import deposit_counterparty

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.core.errors import ErrorCode, Validation
from app.domain.enums import (
    AccountStatus,
    InstallmentContractType,
    InstallmentStatus,
    OrderStatus,
    ScheduleStatus,
)
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.finance.rebates.rebate_create import create_rebate
from app.shared.orders.installment_amounts import total_receivable
from app.business.installments.creation import create as inst_create
from app.business.installments import delivery as inst_delivery
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.finance.overview.balances import pool_balance
from app.customers.counterparty.counterparties import create_counterparty
from app.customers.profiles.customer_ops.writes import create_customer

TODAY = date(2026, 10, 4)

def _pool(seeded_db, code: str) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == code))
    assert pool is not None
    return pool

def _account(seeded_db, game_account: str):
    return create_account(
        seeded_db,
        game_account=game_account,
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )

class TestDistributionInstallmentSale:
    """分销货源的分期出售：回收、提号可选分期出售，代挂售出仅全款。

    原 A04 按「代挂分期」编写；代挂售出收敛为仅全款后，分期链路载体改用提号（TH）。
    """

    def test_downpayment_two_periods_deliver(self, seeded_db):
        platform = create_counterparty(
            seeded_db, display_name="寄售平台B", type="PEER", actor="pytest"
        )
        customer = create_customer(seeded_db, display_name="分期客户", actor="pytest")
        seeded_db.commit()

        order = create_order(
            seeded_db,
            order_type="TH",
            trade_date=TODAY,
            actor="pytest",
            customer_roles=[(customer.id, "BUYER")],
            counterparty_roles=[(platform.id, "PEER")],
        )
        seeded_db.commit()

        contract = inst_create.create_installment(
            seeded_db,
            order_id=order.id,
            contract_type=InstallmentContractType.PICKUP_SALE.value,
            principal=Decimal("1200"),
            down_payment=Decimal("200"),
            periods=2,
            per_period=Decimal("500"),
            first_due_on=TODAY,
            actor="pytest",
        )
        seeded_db.commit()
        # 分期合约号由业务订单号派生：一个订单只有一个分期合约号。
        assert contract.inst_no == f"{order.order_no}-FQ"
        assert total_receivable(contract) == Decimal("1200.00")

        with pytest.raises(Validation) as premature:
            inst_delivery.deliver(seeded_db, contract.id, delivered_on=TODAY, note="凭证", actor="pytest")
        assert premature.value.code == ErrorCode.DELIVERY_CONDITION_UNMET
        with pytest.raises(Validation) as excess:
            inst_pay(seeded_db, contract.id, pool_id=1, amount=Decimal("600"), paid_on=TODAY,
                     period_no=1, actor="pytest")
        assert excess.value.code == ErrorCode.PAYMENT_EXCEEDS_RECEIVABLE
        assert contract.paid_amount == 0

        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("200"), paid_on=TODAY,
            period_no=0, actor="pytest",
        )
        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("500"), paid_on=TODAY,
            period_no=1, actor="pytest",
        )
        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("500"), paid_on=TODAY,
            period_no=2, actor="pytest",
        )
        seeded_db.commit()

        contract = seeded_db.get(Installment, contract.id)
        assert contract.paid_amount == Decimal("1200.00")
        assert contract.status == InstallmentStatus.SETTLED.value

        def order_flows():
            return seeded_db.execute(
                select(Cashflow.id, Cashflow.category, Cashflow.direction, Cashflow.amount)
                .where(Cashflow.order_id == order.id).order_by(Cashflow.id)
            ).all()

        before_delivery = order_flows()
        assert [(category, direction, amount) for _, category, direction, amount in before_delivery] == [
            ("INSTALLMENT_PAYMENT", "IN", 200),
            ("INSTALLMENT_PAYMENT", "IN", 500),
            ("INSTALLMENT_PAYMENT", "IN", 500),
        ]

        inst_delivery.deliver(
            seeded_db, contract.id,
            delivered_on=TODAY, note="平台操作换绑凭证IMG_02", actor="pytest",
        )
        seeded_db.commit()
        contract = seeded_db.get(Installment, contract.id)
        assert contract.status == InstallmentStatus.DELIVERED.value
        assert seeded_db.get(Order, order.id).status == OrderStatus.COMPLETED.value
        assert order_flows() == before_delivery


class TestHsStockSale:
    def test_stock_sale_contract_adds_no_new_buy(self, seeded_db):
        account = _account(seeded_db, "hs-acc")
        seeded_db.commit()
        order = create_order(
            seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
        )
        seeded_db.commit()
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("800"),
            occurred_on=TODAY, actor="pytest",
        )
        seeded_db.commit()
        assert seeded_db.get(type(account), account.id).status == AccountStatus.WAITING.value

        invest = _pool(seeded_db, "pool_01")
        contract = inst_create.create_installment(
            seeded_db,
            order_id=order.id,
            contract_type=InstallmentContractType.STOCK_SALE.value,
            principal=Decimal("1100"),
            down_payment=Decimal("100"),
            periods=2,
            per_period=Decimal("500"),
            first_due_on=TODAY,
            actor="contract-creator",
        )
        seeded_db.commit()
        seeded_db.refresh(account)
        assert account.status == AccountStatus.SOLD.value
        assert account.updated_by == "contract-creator"
        assert contract.order_id == order.id

        # 用户口径：自营分期合约号 = 业务订单号-FQ
        assert contract.inst_no == f"{order.order_no}-FQ"

        # 创建合约不新增 BUY 支出
        buys = seeded_db.scalars(
            select(Cashflow).where(
                Cashflow.category == "BUY", Cashflow.pool_id == invest.id
            )
        ).all()
        assert len(buys) == 1
        assert str(buys[0].amount) == "800.00"

        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY,
            period_no=0, actor="pytest",
        )
        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("500"), paid_on=TODAY,
            period_no=1, actor="pytest",
        )
        seeded_db.commit()
        contract = seeded_db.get(Installment, contract.id)
        assert contract.status == InstallmentStatus.ACTIVE.value
        assert contract.paid_amount == Decimal("600.00")

        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("500"), paid_on=TODAY,
            period_no=2, actor="pytest",
        )
        seeded_db.commit()
        contract = seeded_db.get(Installment, contract.id)
        assert contract.status == InstallmentStatus.SETTLED.value
        assert seeded_db.get(type(account), account.id).status == AccountStatus.SOLD.value

        inst_delivery.deliver(
            seeded_db, contract.id,
            delivered_on=TODAY, note="客户自行换绑凭证", actor="admin",
        )
        seeded_db.commit()
        assert seeded_db.get(Installment, contract.id).status == InstallmentStatus.DELIVERED.value
        assert seeded_db.get(type(account), account.id).updated_by == "admin"


    def test_overdue_marking(self, seeded_db, seeded_client, headers):
        account = _account(seeded_db, "hs-acc2")
        seeded_db.commit()
        order = create_order(
            seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
        )
        seeded_db.commit()
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("500"),
            occurred_on=TODAY, actor="pytest",
        )
        seeded_db.commit()
        contract = inst_create.create_installment(
            seeded_db,
            order_id=order.id,
            contract_type=InstallmentContractType.STOCK_SALE.value,
            down_payment=Decimal("0"),
            periods=2,
            per_period=Decimal("300"),
            first_due_on=date(2026, 9, 1),
            actor="pytest",
        )
        seeded_db.commit()
        response = seeded_client.post(
            "/api/installments/mark-overdue", params={"as_of": TODAY.isoformat()}, headers=headers,
        )
        assert response.status_code == 200, response.text
        assert response.json()["marked"] == 2
        seeded_db.expire_all()
        overdue = seeded_db.scalars(
            select(InstallmentSchedule).where(
                InstallmentSchedule.installment_id == contract.id,
                InstallmentSchedule.status == ScheduleStatus.OVERDUE.value,
            )
        ).all()
        assert sorted(row.period_no for row in overdue) == [1, 2]


class TestRebate:

    def test_rebate_requires_active_source_order(self, seeded_db):
        order = create_order(
            seeded_db, order_type="HS", trade_date=TODAY, actor="pytest"
        )
        # 新规则：订单创建即 ACTIVE；用取消态验证返利仍拒绝非活动来源单。
        order.status = "CANCELLED"
        seeded_db.commit()
        with pytest.raises(Validation) as exc:
            create_rebate(
                seeded_db,
                pool_id=1, source_order_id=order.id,
                amount=Decimal("100"),
                collected_on=TODAY,
                actor="pytest",
            )
        assert exc.value.code == ErrorCode.ORDER_STATUS_CONFLICT

class TestBusinessFinanceIntegrationApi:
    def test_installment_and_payment_endpoints(self, seeded_client, headers, seeded_db):
        account = create_account(
            seeded_db,
            game_account="api-acc",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        )
        order_response = seeded_client.post(
            "/api/orders",
            json={
                "order_type": "HS",
                "trade_date": TODAY.isoformat(),
                "account_id": account.id,
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert order_response.status_code == 201, order_response.text
        order = order_response.json()
        inventory = seeded_client.get("/api/stocks/inventory/ledger", params={"keyword": order["order_no"]}, headers=headers)
        assert inventory.status_code == 200, inventory.text
        assert [row["order"]["id"] for row in inventory.json()["items"]] == [order["id"]]
        bought = seeded_client.post(
            f"/api/orders/{order['id']}/events",
            json={"pool_id": 1, "event_type": "BUY", "amount": "800.00", "occurred_on": TODAY.isoformat()},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert bought.status_code in (200, 201), bought.text
        # STOCK_SALE 合约必须走「分期售出」入口，普通 /api/installments 只收历史类型。
        invest = _pool(seeded_db, "pool_01")
        contract = seeded_client.post(
            "/api/installments/stock-sale",
            json={
                "order_id": order["id"],
                "principal": "1100",
                "down_payment": "100",
                "periods": 2,
                "per_period": "500",
                "first_due_on": TODAY.isoformat(),
                "paid_on": TODAY.isoformat(),
                "pool_id": invest.id,
                "operator_user_ids": [1],
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert contract.status_code == 201, contract.text
        contract_id = contract.json()["id"]

        # stock-sale 入口已登记首付（期次 0），这里付第 1 期。
        paid = seeded_client.post(
            f"/api/installments/{contract_id}/payments",
            json={"amount": "500.00", "paid_on": TODAY.isoformat(), "period_no": 1,
                  "pool_id": invest.id, "operator_user_ids": [1]},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert paid.status_code == 200, paid.text
        assert paid.json()["schedule"]["status"] == "PAID"

        schedules = seeded_client.get(
            f"/api/installments/{contract_id}/schedules", headers=headers
        ).json()
        assert sorted((row["period_no"], Decimal(row["received_amount"])) for row in schedules) == [
            (0, 100), (1, 500), (2, 0),
        ]

    def test_partial_deposit_return_and_excess_rejection_preserve_balance(self, seeded_client, headers, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        before = pool_balance(seeded_db, invest.id)["cash_balance"]
        deposit = seeded_client.post(
            "/api/deposits",
            json={"pool_id": invest.id, "amount": "2000.00", "paid_on": TODAY.isoformat(),
                  "counterparty_id": deposit_counterparty(seeded_db)},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert deposit.status_code == 201
        assert deposit.json()["status"] == "PAID"

        held = pool_balance(seeded_db, invest.id)
        assert held["cash_balance"] == held["available"] == before - Decimal("2000")
        assert held["deposit_held"] == Decimal("2000")

        returned = seeded_client.post(
            f"/api/deposits/{deposit.json()['id']}/returns",
            json={"amount": "1200.00", "released_on": TODAY.isoformat()},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert returned.status_code == 200, returned.text
        assert returned.json()["status"] == "PARTIALLY_RETURNED"
        assert Decimal(returned.json()["returned_amount"]) == 1200
        assert Decimal(returned.json()["remaining_amount"]) == 800
        balance = pool_balance(seeded_db, invest.id)
        assert balance["cash_balance"] == balance["available"] == before - Decimal("800")
        assert balance["deposit_held"] == 800

        rejected = seeded_client.post(
            f"/api/deposits/{deposit.json()['id']}/returns",
            json={"amount": "800.01", "released_on": TODAY.isoformat()},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert rejected.status_code == 422, rejected.text
        assert rejected.json()["code"] == ErrorCode.PAYMENT_EXCEEDS_RECEIVABLE
        unchanged = pool_balance(seeded_db, invest.id)
        for field in ("cash_balance", "available", "deposit_held"):
            assert unchanged[field] == balance[field]
