"""API-01 分期逾期回收、估值与重售。"""

from __future__ import annotations

from integration.shared.installment_service_data import _account, _order, _buy, _contract

from uuid import uuid4

from datetime import date, timedelta
from decimal import Decimal
import pytest
from sqlalchemy import select
from app.domain.enums import (
    InstallmentContractType,
    InstallmentStatus)
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import OrderEvent
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.foundation import Pool
from app.business.installments import overdue as inst_overdue

TODAY = date(2026, 10, 12)
PAST = date(2026, 9, 1)


class TestInstallmentsApi:
    def test_recover_overdue_without_manual_marking_is_idempotent(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "recover-endpoint-account")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, amount="800")
        contract = _contract(
            seeded_db, order.id,
            contract_type=InstallmentContractType.STOCK_SALE.value,
            principal="1000", down_payment="100", periods=1,
            per_period="900", first_due_on=PAST,
        )
        url = f"/api/installments/{contract.id}/recover"
        payload = {"occurred_on": TODAY.isoformat(), "note": "客户逾期回收", "recovery_cost": "0"}
        request_headers = {**headers, "Idempotency-Key": uuid4().hex}
        assert seeded_client.post(url, json=payload, headers=headers).status_code == 422
        response = seeded_client.post(url, json=payload, headers=request_headers)

        assert response.status_code == 200, response.text
        assert response.json()["action"] == "RECOVER"
        assert response.json()["installment_id"] == contract.id
        seeded_db.refresh(account)
        seeded_db.refresh(contract)
        assert account.status == "SOLD"
        assert contract.status == InstallmentStatus.CLOSED.value
        replay = seeded_client.post(url, json=payload, headers=request_headers)
        assert replay.status_code == 200, replay.text
        assert replay.json() == response.json()
        assert seeded_db.scalar(select(Order).where(Order.id == response.json()["related_order_id"])) is not None
        assert len(seeded_db.scalars(select(Account).where(Account.game_account == account.game_account)).all()) == 2
        dispositions = seeded_client.get(f"/api/installments/{contract.id}/dispositions", headers=headers)
        assert dispositions.status_code == 200, dispositions.text
        disposition, = dispositions.json()
        assert disposition["related_order_id"] == response.json()["related_order_id"]
        assert disposition["action"] == "RECOVER"
        listing = seeded_client.get("/api/installments", params={"order_id": order.id}, headers=headers)
        assert listing.status_code == 200, listing.text
        row, = listing.json()["items"]
        assert row["id"] == contract.id
        assert {s["installment_id"] for s in row["schedules"]} == {contract.id}
        assert row["dispositions"] == [disposition]
        conflict = seeded_client.post(url, json={**payload, "recovery_cost": "1"}, headers=request_headers)
        assert conflict.status_code == 409
        from app.business.installments.operation_schema import RecoverIn
        from app.business.installments.routers.dispositions_router import recover_installment_account
        from app.core.errors import NotFound
        from app.core.security import CurrentUser, DEV_USERS
        admin = DEV_USERS["admin"]
        seeded_db.refresh(order)
        order.owner_id = None
        seeded_db.flush()
        revoked = CurrentUser(id=admin.id, username=admin.username, roles=(), permissions=admin.permissions, owner_scope="SELF")
        with pytest.raises(NotFound):
            recover_installment_account(contract.id, RecoverIn(**payload), seeded_db, revoked,
                                        idempotency_key=request_headers["Idempotency-Key"])

    def test_recovery_with_manual_cost_creates_separate_non_cash_inventory(self, seeded_client, seeded_db, headers):
        from app.shared.orders.order_amounts import order_cashflow_profit_by_order

        account = _account(seeded_db, "overdue-recovery-manual-cost")
        account.note = "原库存备注"
        order = _order(seeded_db, order_type="HS", account_id=account.id, owner_id=1)
        _buy(seeded_db, order.id, amount="800")
        contract = _contract(seeded_db, order.id, contract_type=InstallmentContractType.STOCK_SALE.value,
                             principal="1000", down_payment="100", periods=1, per_period="900", first_due_on=PAST)
        from app.domain.trade_models.cashflow import OrderProfitAllocation
        allocation = OrderProfitAllocation(order_id=order.id, user_id=1, role="OWNER", allocation_rate=Decimal("25"), allocation_amount=Decimal("123"))
        seeded_db.add(allocation)
        inst_overdue.mark_overdue(seeded_db, as_of=TODAY)
        seeded_db.flush()
        response = seeded_client.post(f"/api/installments/{contract.id}/recover", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "occurred_on": TODAY.isoformat(), "note": "逾期回收", "recovery_cost": "200.00", "operator_user_ids": [1],
        })
        assert response.status_code == 200, response.text
        seeded_db.expire_all()
        recovered = seeded_db.get(Installment, contract.id)
        assert recovered.bad_debt_amount == Decimal("1000.00")
        rows = seeded_client.get("/api/installments", params={"order_id": order.id}, headers=headers).json()["items"]
        recovery = next(op for op in rows[0]["operation_operators"] if op["operation_key"] == "RECOVER")
        assert Decimal(recovery["amount"]) == 200 and recovery["note"] == "逾期回收"
        assert recovery["direction"] is None and recovery["flow_no"] is None
        assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == Decimal("-600.00")
        original_detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert original_detail.status_code == 200, original_detail.text
        assert "分期回收" in [row["action"] for row in original_detail.json()["detail_view"]["execution_rows"]]
        assert Decimal(original_detail.json()["finance_summary"]["net_amount"]) == Decimal("-600.00")
        assert Decimal(original_detail.json()["finance_summary"]["recovery_income"]) == Decimal("200.00")
        from app.business.shared.order_detail.view.execution_export import load_order_execution_details_for_export
        from app.core.security import DEV_USERS
        batch = load_order_execution_details_for_export(seeded_db, [order.id], DEV_USERS["admin"])[0]
        assert batch.finance_summary.recovery_income == Decimal("200.00")
        assert batch.finance_summary.net_amount == Decimal("-600.00")
        seeded_db.refresh(allocation)
        assert allocation.allocation_rate == Decimal("25.00")
        assert allocation.allocation_amount == Decimal("123.00")
        ledger = seeded_client.get("/api/stocks/inventory/ledger", headers=headers)
        assert ledger.status_code == 200, ledger.text
        rows = [row for row in ledger.json()["items"] if row["account"]["game_account"] == account.game_account]
        assert len(rows) == 1
        new_order_id = rows[0]["order"]["id"]
        assert new_order_id != order.id
        recovered_order = seeded_db.get(Order, new_order_id)
        recovered_account = seeded_db.get(Account, recovered_order.account_id)
        assert recovered_order.note is None
        assert recovered_account.note == "原库存备注"
        assert seeded_db.get(Account, account.id).note == "原库存备注"
        assert Decimal(rows[0]["account"]["cost_amount"]) == Decimal("200.00")
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == new_order_id)) is None
        from app.business.shared.cancellation.cancellation_model import get_cancellation_offset
        from app.core.errors import Validation
        recovery_event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == new_order_id, OrderEvent.source_type == "INSTALLMENT_RECOVERY"))
        assert recovery_event.note is None
        with pytest.raises(Validation, match="不能作为退款来源"):
            get_cancellation_offset(seeded_db, recovery_event.id, order_id=new_order_id)
        assert order_cashflow_profit_by_order(seeded_db, order_ids=[new_order_id])[new_order_id] == Decimal("-200.00")
        detail = seeded_client.get(f"/api/orders/{new_order_id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        assert Decimal(detail.json()["finance_summary"]["total_expense"]) == Decimal("200.00")
        inbound, = [row for row in detail.json()["detail_view"]["execution_rows"] if row["category"] == "INBOUND"]
        assert inbound["occurred_at"][:10] == TODAY.isoformat()
        assert rows[0]["account"]["inventory_entry_at"] == inbound["occurred_at"]
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        sale = seeded_client.post(f"/api/orders/{new_order_id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "amount": "500", "occurred_on": TODAY.isoformat(), "pool_id": pool.id,
            "operator_user_ids": [1], "customer_input": {"display_name": "回收重售买家", "role": "BUYER"},
        })
        assert sale.status_code == 201, sale.text
        assert order_cashflow_profit_by_order(seeded_db, order_ids=[new_order_id])[new_order_id] == Decimal("300.00")
        profits = order_cashflow_profit_by_order(seeded_db, order_ids=[order.id, new_order_id])
        assert profits[order.id] + profits[new_order_id] == Decimal("-300.00")  # 500 实收 − 800 原成本
        from app.operations.reports.profit import order_profit_detail
        report = order_profit_detail(seeded_db)
        report_rows = {row["order_id"]: row for row in report["items"]}
        assert report_rows[new_order_id]["net_profit"] == Decimal("300.00")
        seeded_db.refresh(recovered)
        assert recovered.bad_debt_amount == Decimal("1000.00")
        dispositions = seeded_client.get(f"/api/installments/{contract.id}/dispositions", headers=headers).json()
        items = seeded_client.get("/api/installments", headers=headers).json()["items"]
        actions = next(item["operation_operators"] for item in items if item["id"] == contract.id)
        assert sum(op["operation_key"].startswith("RESELL:") for op in actions) == 1
        assert any(row["action"] == "RESELL" and row["related_order_id"] == new_order_id for row in dispositions)

    def test_recovered_inventory_can_be_resold_on_new_installment(self, seeded_client, seeded_db, headers):
        from app.shared.orders.order_amounts import order_cashflow_profit_by_order
        account = _account(seeded_db, "overdue-installment-resale")
        order = _order(seeded_db, order_type="HS", account_id=account.id, owner_id=1)
        _buy(seeded_db, order.id, amount="800")
        contract = _contract(seeded_db, order.id, contract_type=InstallmentContractType.STOCK_SALE.value,
                             principal="1000", down_payment="100", periods=1, per_period="900", first_due_on=PAST)
        inst_overdue.mark_overdue(seeded_db, as_of=TODAY)
        seeded_db.flush()
        response = seeded_client.post(f"/api/installments/{contract.id}/recover", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "occurred_on": TODAY.isoformat(), "note": "逾期回收", "recovery_cost": "200.00", "operator_user_ids": [1],
        })
        assert response.status_code == 200, response.text
        new_order_id = response.json()["related_order_id"]
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        seeded_db.commit()
        resale_day = TODAY + timedelta(days=2)

        def sell(day):
            return seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
                "order_id": new_order_id, "principal": "500", "down_payment": "100", "periods": 1,
                "per_period": "400", "first_due_on": resale_day.isoformat(), "paid_on": day.isoformat(),
                "pool_id": pool.id, "operator_user_ids": [1],
            })

        rejected = sell(TODAY - timedelta(days=1))
        assert rejected.status_code == 422 and "早于回收日" in rejected.text
        seeded_db.rollback()  # seeded_client 共用会话，按真实接口的异常路径结束事务。
        assert seeded_db.get(Order, new_order_id).status == "ACTIVE"
        sale = sell(resale_day)
        assert sale.status_code == 201, sale.text
        assert order_cashflow_profit_by_order(seeded_db, order_ids=[new_order_id])[new_order_id] == Decimal("-100.00")
        dispositions = seeded_client.get(f"/api/installments/{contract.id}/dispositions", headers=headers).json()
        resale, = [row for row in dispositions if row["action"] == "RESELL"]
        assert resale["related_order_id"] == new_order_id and resale["occurred_on"] == resale_day.isoformat()
