"""API-01 库存来源订单执行详情、参与方及资金明细。"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import select

from app.domain.foundation import Pool
from app.business.inventory.account_create import create_account
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.rebates.rebate_create import create_rebate
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.customers.counterparty.counterparties import create_counterparty
from app.customers.profiles.customer_ops.writes import create_customer

TODAY = date(2026, 10, 4)

def _account(seeded_db, game_account: str, **kwargs):
    inventory_type = kwargs.get("inventory_type", "RECOVERY")
    kwargs.setdefault(
        "business_mode",
        "DISTRIBUTION" if inventory_type in {"PICKUP", "CONSIGNMENT"} else "SELF",
    )
    kwargs.setdefault("inventory_type", inventory_type)
    return create_account(
        seeded_db, game_account=game_account, actor="pytest", **kwargs
    )

def _invest_pool(seeded_db) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None
    return pool

def _buy(seeded_db, account, amount="500"):
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal(amount),
        occurred_on=TODAY, actor="pytest",
    )
    return order


class TestAccountsApi:


    def test_execution_detail_includes_order_linked_standalone_cashflows(
        self, seeded_client, seeded_db, headers
    ):
        account = _account(seeded_db, "detail-standalone-flow-acc")
        order = _buy(seeded_db, account, amount="300")
        pool = _invest_pool(seeded_db)
        flow = create_cashflow(
            seeded_db,
            pool_id=pool.id,
            occurred_on=TODAY,
            direction="OUT",
            category="OTHER",
            amount=Decimal("12"),
            order_id=order.id,
            note="订单关联的独立支出",
            actor="pytest",
        )

        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        order_payload = next(
            item for item in response.json()["orders"] if item["order_id"] == order.id
        )
        rows = response.json()["detail_view"]["execution_rows"]
        assert sorted(row["action"] for row in rows) == sorted(["回收入库", "新增支出"])
        actual, = order_payload["cashflows"]
        timestamp = datetime.fromisoformat(actual["occurred_at"])
        assert timestamp.date() == TODAY
        assert timestamp.time() == flow.created_at.time()
        assert {key: value for key, value in actual.items() if key != "occurred_at"} == {
            "flow_no": flow.flow_no,
            "pool_id": pool.id,
            "pool_name": pool.name,
            "occurred_on": TODAY.isoformat(),
            "direction": "OUT",
            "category": "OTHER",
            "amount": "12.00",
            "note": "订单关联的独立支出",
            "operator": "-",
            "operator_user_ids": None,
        }


    def test_intake_execution_detail_matches_order_parties_event_and_expense(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "detail-customer-party-acc")
        customer = create_customer(seeded_db, display_name="买家A", actor="pytest")
        seller = create_customer(seeded_db, display_name="卖家B", actor="pytest")
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="HS",
            trade_date=TODAY,
            actor="pytest",
            account_id=account.id,
            customer_roles=[(customer.id, "BUYER"), (seller.id, "SELLER")],
        )

        event, _ = post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="BUY",
            amount=Decimal("300"),
            occurred_on=TODAY,
            actor="pytest",
            reason="核验回收成本",
            note="带理由的买入动作",
        )

        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        order_payload = response.json()["orders"][0]
        event_payload = order_payload["events"][0]
        assert response.json()["account"]["source_order_no"] == order.order_no
        assert response.json()["finance_summary"]["total_expense"] == "300.00"
        assert response.json()["orders"][0]["customers"] == [
            {"id": customer.id, "display_name": "买家A", "role": "BUYER"},
            {"id": seller.id, "display_name": "卖家B", "role": "SELLER"},
        ]
        assert order_payload["order_no"] == order.order_no
        assert datetime.fromisoformat(order_payload["created_at"]) == order.created_at
        assert datetime.fromisoformat(event_payload["occurred_at"]).date() == TODAY
        assert datetime.fromisoformat(event_payload["created_at"]) == event.created_at
        assert datetime.fromisoformat(event_payload["posted_at"]) == event.posted_at
        assert event_payload["reason"] == "核验回收成本"
        assert event_payload["offset_event_id"] is None
        assert event_payload["id"] == event.id


    def test_execution_detail_includes_consign_platform(self, seeded_client, seeded_db, headers):
        account = _account(
            seeded_db,
            "detail-platform-acc",
            business_mode="DISTRIBUTION",
            inventory_type="CONSIGNMENT",
        )
        platform = create_counterparty(
            seeded_db, display_name="寄售平台A", type="PLATFORM", actor="pytest"
        )
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="DG",
            trade_date=TODAY,
            actor="pytest",
            account_id=account.id,
            counterparty_roles=[(platform.id, "PLATFORM")],
        )

        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        assert response.json()["orders"][0]["order_no"] == order.order_no
        assert response.json()["orders"][0]["counterparties"] == [
            {"id": platform.id, "display_name": "寄售平台A", "role": "PLATFORM"}
        ]


    def test_execution_detail_includes_rebate_amount(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "detail-rebate-acc")
        order = _buy(seeded_db, account, amount="300")
        rebate = create_rebate(
            seeded_db,
            pool_id=1, source_order_id=order.id,
            amount=Decimal("300"),
            collected_on=TODAY,
            rebate_type="BUY",
            channel="买号返点",
            actor="pytest",
        )
        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        assert "extra_fields" not in response.json()["orders"][0]
        rebate_event = next(event for event in response.json()["orders"][0]["events"] if event["event_type"] == "REBATE")
        assert response.json()["orders"][0]["rebates"] == [{
            "id": rebate.id,
            "rebate_no": rebate.rebate_no,
            "rebate_type": "BUY",
            "channel": "买号返点",
            "amount": "300.00",
            "collected_on": TODAY.isoformat(),
            "collected_at": rebate_event["occurred_at"],
        }]
        finance_rows = response.json()["detail_view"]["finance_rows"]
        assert [row["type"] for row in finance_rows] == ["回收成本", "返点收入"]
        assert finance_rows[1]["event_id"] == rebate_event["id"]
        assert finance_rows[1]["amount"] == "300.00"
        execution_rows = response.json()["detail_view"]["execution_rows"]
        assert sorted(row["action"] for row in execution_rows) == sorted(["回收入库", "买号返点"])

    def test_history_masks_password_and_tracks_linked_deposits(self, seeded_client, seeded_db, headers):
        from integration.shared.deposit_test_data import deposit_counterparty
        from app.business.inventory.profile import update_account_profile
        from app.finance.deposits.writes import create_deposit
        from app.finance.deposits.lifecycle import lose_deposit, return_deposit

        account = _account(seeded_db, "history-profile", game_password="old-secret")
        order = _buy(seeded_db, account, amount="300")
        update_account_profile(seeded_db, account.id, actor="pytest", game_password="new-secret")
        update_account_profile(seeded_db, account.id, actor="pytest", note="已复核")
        deposit = create_deposit(seeded_db, pool_id=_invest_pool(seeded_db).id, amount="60", paid_on=TODAY,
                                 actor="pytest", source_order_id=order.id, counterparty_id=deposit_counterparty(seeded_db))
        lose_deposit(seeded_db, deposit.id, amount="10", lost_on=TODAY, category="服务费", reason="扣费", actor="pytest")
        return_deposit(seeded_db, deposit.id, amount="50", released_on=TODAY, actor="pytest")
        response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert response.status_code == 200, response.text
        rows = response.json()["detail_view"]["execution_rows"]
        assert "secret" not in str(rows)
        assert sorted(row["action"] for row in rows) == sorted([
            "回收入库", "修改账号密码", "修改备注", "缴纳押金", "押金损失", "退回押金",
        ])
        assert "空 → 已复核" in next(row["note"] for row in rows if row["action"] == "修改备注")
        times = [row["occurred_at"] for row in rows]
        assert times == sorted(times, reverse=True)

    def test_legacy_allocation_history_uses_saved_rates_without_inventing_amounts(self):
        """旧审计按人员合并原比例和固定额，不把比例行的零占位金额当作实付。"""
        from app.business.shared.order_detail.view.history import _allocation_text

        rows = [{"user_id": uid, "amount": "0.00", "rate": rate} for uid, rate in
                [(4, "30"), (4, "20"), (None, "40"), (10, "10")]]
        assert _allocation_text(rows, {4: "甲", 10: "乙"}) == "甲：50.00%、公司：40.00%、乙：10.00%"
        assert _allocation_text([{"user_id": 4, "amount": "-25"}, rows[0]], {4: "甲"}) == "甲：-25.00元 + 30.00%"
        assert _allocation_text([{"user_id": None, "allocation_type": "BUY", "amount": "0.00"}], {}) == "-"

    def test_history_allocation_changes_require_audit_and_allocation_access(self, seeded_client, seeded_db, headers):
        from app.business.shared.order_detail.view.execution import assemble_order_execution_detail
        from app.core.security import CurrentUser, PERM_AUDIT_READ, PERM_FINANCE_READ
        from app.shared.audit import record_audit

        account = _account(seeded_db, "history-allocations")
        order = _buy(seeded_db, account)
        from app.domain.users import User
        employee = seeded_db.get(User, 1)
        employee.display_name = "小轩"
        for items in (
            [{"user_id": 1, "amount": "0"}, {"user_id": 1, "amount": "0"}, {"user_id": None, "amount": "0"}],
            [{"user_id": 1, "amount": "25.25"}, {"user_id": 1, "amount": "14.75"}, {"user_id": None, "amount": "-5"}],
            [],
        ):
            record_audit(seeded_db, action="PROFIT_ALLOCATION_SET", entity_type="order", entity_id=order.order_no,
                         actor=employee.username, after={"allocations": items})
        seeded_db.commit()
        response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert response.status_code == 200
        rows = [row for row in response.json()["detail_view"]["execution_rows"] if row["category"] == "ALLOCATION"]
        assert sorted(row["action"] for row in rows) == sorted(["设置分润", "修改分润", "取消分润", "订单利润变化"])
        profit = next(row for row in rows if row["action"] == "订单利润变化")
        assert profit["note"].startswith("0.00元 → -500.00元，新增流水")
        assert profit["operator"] == "pytest"
        from app.business.shared.order_detail.view.execution_export import load_order_execution_details_for_export
        admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
        exported = load_order_execution_details_for_export(seeded_db, [order.id], admin)[0]
        assert any(row.note == profit["note"] for row in exported.detail_view.execution_rows)
        rows = [row for row in rows if row["action"] != "订单利润变化"]
        change = next(row for row in rows if row["action"] == "修改分润")
        assert all(row["operator"] == "小轩" for row in rows)
        assert next(row for row in rows if row["action"] == "设置分润")["note"] == "小轩：0.00元、公司：0.00元"
        assert change["note"] == "小轩：40.00元、公司：-5.00元"
        assert next(row for row in rows if row["action"] == "取消分润")["note"] == "-"
        permissions = {PERM_AUDIT_READ, PERM_FINANCE_READ, "finance.detail.read", "order.read", "order.allocation.read"}
        for missing in (PERM_AUDIT_READ, "order.allocation.read", "finance.detail.read"):
            user = CurrentUser(id=1, username="limited", permissions=frozenset(permissions - {missing}), pool_ids=frozenset({1}))
            detail = assemble_order_execution_detail(seeded_db, order, account, user)
            assert not any(row.category == "ALLOCATION" for row in detail.detail_view.execution_rows)
