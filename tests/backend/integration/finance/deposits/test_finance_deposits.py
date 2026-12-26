"""DEPOSIT-01 押金查询契约：TestDepositQueries 拆出（15 tests）。"""

from __future__ import annotations

from integration.shared.deposit_test_data import deposit_counterparty

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.business.inventory.account_create import create_account
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
from app.core.errors import NotFound, Validation
from app.domain.foundation import Pool
from app.domain.parties import Counterparty
from app.domain.enums import CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.form_config import OrderFormField
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.deposits.writes import create_deposit, update_deposit
from app.finance.deposits.lifecycle import cancel_deposit, lose_deposit, return_deposit
from app.finance.deposits.reads import deposit_held_total, list_deposits
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.finance.overview.balances import pool_balance
from app.customers.counterparty.counterparties import create_counterparty, set_counterparty_status
from app.operations.reports.monthly_pnl import monthly_pnl_report

pytestmark = pytest.mark.db

TODAY = date(2026, 10, 4)


def _pool(seeded_db, code: str) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == code))
    assert pool is not None
    return pool


def _active_order(seeded_db) -> int:
    account = create_account(
        seeded_db,
        game_account=f"finance-active-{uuid4().hex[:10]}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type="HS",
        trade_date=TODAY,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("500"),
        occurred_on=TODAY, actor="pytest",
    )
    return order.id


def _source_option(seeded_db, code: str, value: str) -> None:
    from app.domain.options import OptionSet
    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == code))
    if setting is None:
        setting = OptionSet(code=code, label=code, group="BUSINESS", editable=True, created_by="pytest", updated_by="pytest")
        seeded_db.add(setting)
    setting.options = [{"value": value, "label": value}]
    seeded_db.flush()


class TestDepositQueries:
    @pytest.mark.parametrize("operation", ["create", "edit", "return"])
    def test_idempotent_replay_respects_current_customer_scope(self, seeded_db, seeded_client, operation):
        from app.core.database import get_db
        from app.core.security import CurrentUser
        from app.customers.profiles.customer_ops.writes import create_customer
        from app.settings.auth.session import get_current_user

        def request_transaction():
            with seeded_db.begin_nested():
                yield seeded_db

        seeded_client.app.dependency_overrides[get_db] = request_transaction
        current_user = CurrentUser.build(id=1, username="finance", roles=["FINANCE"], owner_scope="ALL", pool_ids=frozenset({1}))
        seeded_client.app.dependency_overrides[get_current_user] = lambda: current_user
        customer = create_customer(seeded_db, display_name="私有客户", actor="pytest")
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(), "customer_id": customer.id, "operator_user_ids": [1]}
        key = {"Idempotency-Key": uuid4().hex}
        if operation == "create":
            request = lambda: seeded_client.post("/api/deposits", headers=key, json=payload)
        else:
            deposit = create_deposit(seeded_db, pool_id=1, amount="100", paid_on=TODAY, actor="pytest", customer_id=customer.id)
            if operation == "edit":
                request = lambda: seeded_client.put(f"/api/deposits/{deposit.id}", headers=key, json=payload)
            else:
                request = lambda: seeded_client.post(f"/api/deposits/{deposit.id}/returns", headers=key,
                    json={"amount": "25", "released_on": TODAY.isoformat(), "operator_user_ids": [1]})

        original = request()
        assert original.status_code in (200, 201), original.text
        assert original.json()["customer_name"] == "私有客户"
        assert request().json() == original.json()
        # 回放应核对响应快照中的客户，而非押金后来改挂的客户。
        visible_customer = create_customer(seeded_db, display_name="当前客户", actor="pytest", owner_id=1)
        seeded_db.get(Deposit, original.json()["id"]).customer_id = visible_customer.id
        seeded_db.flush()
        current_user = CurrentUser.build(id=1, username="finance", roles=["FINANCE"], owner_scope="SELF", pool_ids=frozenset({1}))
        replay = request()
        assert replay.status_code == original.status_code, replay.text
        if operation in {"create", "return"}:
            check = seeded_client.post(original.request.url.path + "/confirmation", headers=key,
                                       content=original.request.content)
            assert check.status_code == 200 and check.json() == replay.json()
        assert replay.json()["customer_no"] is None
        assert replay.json()["customer_name"] is None
        assert replay.json()["id"] == original.json()["id"]
        assert replay.json()["customer_id"] == customer.id
        assert replay.json()["returned_amount"] == original.json()["returned_amount"]

    def test_inline_customer_and_counterparty_require_source_and_save_atomically(self, seeded_db, seeded_client, headers):
        from app.core.database import get_db
        from app.domain.parties import Customer
        def request_transaction():
            with seeded_db.begin_nested():
                yield seeded_db
        seeded_client.app.dependency_overrides[get_db] = request_transaction
        for code, value in (("SUPPLIER_SOURCE", "peer"), ("CUSTOMER_SOURCE", "referral")):
            _source_option(seeded_db, code, value)
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(),
                   "counterparty_input": {"display_name": "新合作方", "type": "PLATFORM", "source": "peer"},
                   "customer_input": {"display_name": "新客户", "source": "referral"}}
        key = {**headers, "Idempotency-Key": uuid4().hex}
        missing = seeded_client.post("/api/deposits", headers=key, json={**payload,
            "counterparty_input": {"display_name": "新合作方", "type": "PLATFORM"}})
        assert missing.status_code == 422
        assert seeded_db.scalar(select(Counterparty.id).where(Counterparty.display_name == "新合作方")) is None
        missing_customer = seeded_client.post("/api/deposits", headers=key, json={**payload,
            "customer_input": {"display_name": "新客户"}})
        assert missing_customer.status_code == 422
        assert seeded_db.scalar(select(Customer.id).where(Customer.display_name == "新客户")) is None
        invalid_source = seeded_client.post("/api/deposits", headers=key, json={**payload,
            "customer_input": {"display_name": "新客户", "source": "unknown"}})
        assert invalid_source.status_code == 422
        assert seeded_db.scalar(select(Counterparty.id).where(Counterparty.display_name == "新合作方")) is None
        created = seeded_client.post("/api/deposits", headers=key, json=payload)
        assert created.status_code == 201, created.text
        result = created.json()
        assert seeded_db.get(Counterparty, result["counterparty_id"]).source == "peer"
        assert seeded_db.get(Customer, result["customer_id"]).source == "referral"
        assert not seeded_db.get(Customer, result["customer_id"]).form_extra
        replay = seeded_client.post("/api/deposits", headers=key, json=payload)
        assert replay.status_code == 201 and replay.json() == result

    def test_customer_duplicate_choice_rolls_back_new_counterparty_until_confirmed(self, seeded_db, seeded_client, headers):
        from app.core.database import get_db
        from app.customers.profiles.customer_ops.writes import create_customer
        from app.domain.parties import Customer
        def request_transaction():
            with seeded_db.begin_nested():
                yield seeded_db
        seeded_client.app.dependency_overrides[get_db] = request_transaction
        _source_option(seeded_db, "SUPPLIER_SOURCE", "peer")
        _source_option(seeded_db, "CUSTOMER_SOURCE", "referral")
        create_customer(seeded_db, display_name="同名客户", actor="pytest")
        create_customer(seeded_db, display_name="同名客户", actor="pytest")
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(),
                   "counterparty_input": {"display_name": "待回滚合作方", "type": "PLATFORM", "source": "peer"},
                   "customer_input": {"display_name": "同名客户", "source": "referral"}}
        key = {**headers, "Idempotency-Key": uuid4().hex}
        conflict = seeded_client.post("/api/deposits", headers=key, json=payload)
        assert conflict.status_code == 409 and conflict.json()["details"]["kind"] == "customer"
        assert seeded_db.scalar(select(Counterparty.id).where(Counterparty.display_name == "待回滚合作方")) is None
        assert seeded_db.scalar(select(Deposit.id)) is None
        payload["customer_input"]["resolution"] = {"action": "NEW"}
        created = seeded_client.post("/api/deposits", headers=key, json=payload)
        assert created.status_code == 201, created.text
        assert len(seeded_db.scalars(select(Customer.id).where(Customer.display_name == "同名客户")).all()) == 3
        replay = seeded_client.post("/api/deposits", headers=key, json=payload)
        assert replay.status_code == 201 and replay.json() == created.json()

    def test_old_inline_counterparty_idempotency_replay_without_source(self, seeded_db, seeded_client, headers):
        import hashlib
        import json
        from app.domain.foundation import IdempotencyRecord
        from app.finance.deposits.output import _deposit_out
        party_id = deposit_counterparty(seeded_db)
        deposit = create_deposit(seeded_db, pool_id=1, amount="100", paid_on=TODAY, actor="pytest", counterparty_id=party_id)
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(),
                   "counterparty_input": {"display_name": "旧合作方", "type": "PLATFORM"}}
        old_body = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(), "ledger_type": "BUSINESS",
                    "operator_user_ids": None, "counterparty_id": None, "source_order_id": None,
                    "expected_release_on": None, "note": None, "form_extra": None,
                    "counterparty_input": {"display_name": "旧合作方", "type": "PLATFORM", "extra_values": None}}
        digest = hashlib.sha256(json.dumps(old_body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
        key = uuid4().hex
        seeded_db.add(IdempotencyRecord(user_id=1, scope="deposits", key=key, payload_hash=digest,
                                        response=_deposit_out(deposit, seeded_db).model_dump(mode="json")))
        seeded_db.flush()
        replay = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": key}, json=payload)
        assert replay.status_code == 201 and replay.json()["id"] == deposit.id

    def test_finance_inline_counterparty_create_retry_conflict_and_rollback(self, seeded_db, seeded_client):
        from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
        from app.core.database import get_db
        from app.core.security import CurrentUser
        from app.settings.auth.session import get_current_user

        def request_transaction():
            with seeded_db.begin_nested():
                yield seeded_db

        seeded_client.app.dependency_overrides[get_db] = request_transaction
        user = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], pool_ids=frozenset({1}))
        seeded_client.app.dependency_overrides[get_current_user] = lambda: user
        _source_option(seeded_db, "SUPPLIER_SOURCE", "peer")
        draft = {"display_name": "押金平台甲", "type": "PLATFORM", "source": "peer"}
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(),
                   "operator_user_ids": [1], "counterparty_input": draft}
        headers = {"Idempotency-Key": uuid4().hex}
        assert seeded_client.post("/api/counterparties", json=draft).status_code == 403
        both = seeded_client.post("/api/deposits", headers=headers, json={**payload, "counterparty_id": 1})
        assert both.status_code == 422 and "只能选择" in both.json()["message"]
        failed = seeded_client.post("/api/deposits", headers=headers, json={**payload, "operator_user_ids": [999999]})
        assert failed.status_code == 422 and failed.json()["details"]["field"] == "operator_user_ids"
        assert seeded_db.scalar(select(Counterparty.id).where(Counterparty.display_name == draft["display_name"])) is None
        create_order_form_field(seeded_db, order_type_code="COUNTERPARTY", field_key="region", label="地区",
                                required=True, actor="pytest")
        missing = seeded_client.post("/api/deposits", headers=headers, json=payload)
        assert missing.status_code == 422 and missing.json()["details"]["fields"] == ["region"]
        assert seeded_db.scalar(select(Counterparty.id).where(Counterparty.display_name == draft["display_name"])) is None
        draft["extra_values"] = {"region": "上海"}
        created = seeded_client.post("/api/deposits", headers=headers, json=payload)
        assert created.status_code == 201, created.text
        replay = seeded_client.post("/api/deposits", headers=headers, json=payload)
        assert replay.status_code == 201 and replay.json() == created.json()
        parties = seeded_db.scalars(select(Counterparty).where(Counterparty.display_name == draft["display_name"])).all()
        assert [(party.id, party.counterparty_no, party.type) for party in parties] == [
            (created.json()["counterparty_id"], created.json()["counterparty_no"], "PLATFORM")
        ]
        assert list(seeded_db.scalars(select(Deposit.id))) == [created.json()["id"]]
        assert list(seeded_db.scalars(select(Cashflow.source_id).where(Cashflow.category == "DEPOSIT_HOLD"))) == [str(created.json()["id"])]
        draft["extra_values"] = {"region": "北京"}
        reused = seeded_client.put(f"/api/deposits/{created.json()['id']}", headers=headers, json=payload)
        assert reused.status_code == 200 and reused.json()["counterparty_id"] == parties[0].id
        seeded_db.refresh(parties[0])
        assert parties[0].form_extra == {"region": "上海"}

    def test_deposit_inline_counterparty_edit_resolves_choices_and_replays_explicit_new(self, seeded_db, seeded_client, headers):
        _source_option(seeded_db, "SUPPLIER_SOURCE", "peer")
        first = create_counterparty(seeded_db, display_name="同名供货方", type="SUPPLIER", actor="pytest")
        same = create_counterparty(seeded_db, display_name="同名供货方", type="PEER", actor="pytest")
        deposit = create_deposit(seeded_db, pool_id=1, amount="100", paid_on=TODAY, actor="pytest", counterparty_id=same.id)
        path = f"/api/deposits/{deposit.id}"
        draft = {"display_name": first.display_name, "type": first.type, "source": "peer"}
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(), "counterparty_input": draft}
        reused = seeded_client.put(path, headers=headers, json=payload)
        assert reused.status_code == 200, reused.text
        assert reused.json()["counterparty_id"] == first.id
        set_counterparty_status(seeded_db, first.id, False, actor="pytest")
        disabled = seeded_client.put(path, headers=headers, json=payload)
        assert disabled.status_code == 409 and disabled.json()["details"]["candidates"][0]["status"] == "DISABLED"
        set_counterparty_status(seeded_db, first.id, True, actor="pytest")
        second = create_counterparty(seeded_db, display_name=first.display_name, type=first.type, actor="pytest")
        ambiguous = seeded_client.put(path, headers=headers, json=payload)
        assert ambiguous.status_code == 409 and ambiguous.json()["code"] == "PARTICIPANT_CHOICE_REQUIRED"
        details = ambiguous.json()["details"]
        assert {row["id"] for row in details["candidates"]} == {first.id, second.id}
        assert details["allow_new"] and not details["allow_update"]
        draft["resolution"] = {"action": "USE", "record_id": same.id}
        assert seeded_client.put(path, headers=headers, json=payload).status_code == 409
        draft["resolution"]["record_id"] = second.id
        selected = seeded_client.put(path, headers=headers, json=payload)
        assert selected.status_code == 200 and selected.json()["counterparty_id"] == second.id
        draft["resolution"] = {"action": "NEW"}
        keyed = {**headers, "Idempotency-Key": uuid4().hex}
        edited = seeded_client.put(path, headers=keyed, json=payload)
        assert edited.status_code == 200 and edited.json()["counterparty_id"] not in {first.id, second.id}
        replay = seeded_client.put(path, headers=keyed, json=payload)
        assert replay.status_code == 200 and replay.json() == edited.json()

    def test_deposit_returned_and_lost_amount_cannot_exceed_paid_amount(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY,
            actor="pytest",
        )
        deposit.returned_amount = Decimal("101")
        with pytest.raises(IntegrityError):
            seeded_db.flush()
        seeded_db.rollback()

    def test_transfer_cashflow_requires_source_id(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        seeded_db.add(
            Cashflow(
                flow_no="CF-TRANSFER-WITHOUT-SOURCE-ID",
                pool_id=invest.id,
                occurred_on=TODAY,
                category="TRANSFER",
                direction="IN",
                amount=Decimal("1.00"),
                source_type=CashflowSourceType.TRANSFER.value,
                created_by="pytest",
                updated_by="pytest",
            )
        )
        with pytest.raises(IntegrityError):
            seeded_db.flush()
        seeded_db.rollback()

    def test_reconciliation_difference_matches_two_balances_in_database(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        seeded_db.add(
            Reconciliation(
                pool_id=invest.id,
                reconciled_on=TODAY,
                account_label="invalid-difference",
                system_balance=Decimal("100"),
                statement_balance=Decimal("90"),
                difference=Decimal("0"),
                status="OPEN",
                unmatched_flow_ids=[],
                created_by="pytest",
                updated_by="pytest",
            )
        )
        with pytest.raises(IntegrityError):
            seeded_db.flush()
        seeded_db.rollback()

    def test_deposit_source_order_must_exist(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")

        with pytest.raises(NotFound, match="来源订单 999999 不存在"):
            create_deposit(
                seeded_db, counterparty_id=deposit_counterparty(seeded_db),
                pool_id=invest.id,
                amount=Decimal("100"),
                paid_on=TODAY,
                actor="pytest",
                source_order_id=999999,
            )

    def test_cashflow_list_filters_accounting_dimensions(self, seeded_client, seeded_db, headers):
        invest = _pool(seeded_db, "pool_01")
        first = create_cashflow(
            seeded_db,
            pool_id=invest.id,
            occurred_on=TODAY,
            direction="IN",
            category="CUSTOMER_RECEIPT",
            amount=Decimal("100"),
            note="第一笔",
            actor="pytest",
        )
        second = create_cashflow(
            seeded_db,
            pool_id=invest.id,
            occurred_on=TODAY,
            direction="OUT",
            category="OPERATING_COST",
            amount=Decimal("20"),
            note="第二笔",
            actor="pytest",
        )
        seeded_db.flush()

        response = seeded_client.get(
            "/api/cashflows",
            params={"category": "CUSTOMER_RECEIPT"},
            headers=headers,
        )

        assert response.status_code == 200, response.text
        assert [item["id"] for item in response.json()["items"]] == [first.id]
        assert second.id not in [item["id"] for item in response.json()["items"]]

    def test_positive_amounts_are_business_errors_in_service(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        with pytest.raises(Validation, match="必须大于 0"):
            create_deposit(
                seeded_db, counterparty_id=deposit_counterparty(seeded_db),
                pool_id=invest.id,
                amount=Decimal("0"),
                paid_on=TODAY,
                actor="pytest",
            )

    def test_text_inputs_are_business_errors_in_service(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        with pytest.raises(Validation, match="category 必须为文本"):
            create_cashflow(
                seeded_db,
                pool_id=invest.id,
                occurred_on=TODAY,
                direction="IN",
                category=123,
                amount=Decimal("1"),
                actor="finance",
            )

        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY,
            actor="pytest",
        )
        with pytest.raises(Validation, match="押金损失必须填写原因"):
            lose_deposit(
                seeded_db,
                deposit.id,
                amount=Decimal("1"),
                lost_on=TODAY,
                category="OPERATING_COST",
                reason=123,
                actor="finance",
            )

    def test_deposit_counterparty_must_exist(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        with pytest.raises(NotFound, match="合作方"):
            create_deposit(
                seeded_db,
                pool_id=invest.id,
                amount=Decimal("100"),
                paid_on=TODAY,
                actor="pytest",
                counterparty_id=999999,
            )

    def test_deposit_api_returns_archived_counterparty_number(self, seeded_db, seeded_client, headers):
        first = create_counterparty(seeded_db, display_name="平台甲", type="PLATFORM", actor="pytest")
        second = create_counterparty(seeded_db, display_name="渠道乙", type="SUPPLIER", actor="pytest")
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat()}
        response = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex},
                                      json={**payload, "counterparty_id": first.id})
        assert response.status_code == 201, response.text
        deposit_id = response.json()["id"]
        assert response.json()["counterparty_no"] == first.counterparty_no

        edited = seeded_client.put(f"/api/deposits/{deposit_id}", headers=headers,
                                   json={**payload, "counterparty_id": second.id})
        assert edited.status_code == 200, edited.text
        assert edited.json()["counterparty_no"] == second.counterparty_no
        set_counterparty_status(seeded_db, second.id, False, actor="pytest")
        rows = seeded_client.get("/api/deposits/page", headers=headers).json()["items"]
        assert [(row["id"], row["counterparty_no"]) for row in rows] == [(deposit_id, second.counterparty_no)]

    def test_deposit_rejects_disabled_counterparty(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        counterparty = create_counterparty(
            seeded_db,
            display_name="已拉黑押金合作方",
            type="PEER",
            actor="pytest",
        )
        set_counterparty_status(
            seeded_db, counterparty.id, False, actor="pytest"
        )

        with pytest.raises(Validation, match="已拉黑"):
            create_deposit(
                seeded_db,
                pool_id=invest.id,
                amount=Decimal("100"),
                paid_on=TODAY,
                actor="pytest",
                counterparty_id=counterparty.id,
            )

    def test_return_deposit_notfound(self, seeded_db):
        with pytest.raises(NotFound, match="押金 999999 不存在"):
            return_deposit(
                seeded_db, 999999, amount=Decimal("10"), released_on=TODAY, actor="pytest"
            )

    def test_list_deposits_filters_by_pool(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        profit = _pool(seeded_db, "pool_02")
        create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("1000"), paid_on=TODAY,
            actor="pytest",
        )
        create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=profit.id, amount=Decimal("500"), paid_on=TODAY,
            actor="pytest",
        )
        by_pool, _ = list_deposits(seeded_db, pool_id=profit.id, limit=10)
        assert [item.pool_id for item in by_pool] == [profit.id]
        assert len(list_deposits(seeded_db, limit=10)[0]) == 2

    def test_deposit_held_total_by_pool_and_overall(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        profit = _pool(seeded_db, "pool_02")
        first = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("1000"), paid_on=TODAY,
            actor="pytest",
        )
        create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=profit.id, amount=Decimal("500"), paid_on=TODAY,
            actor="pytest",
        )
        assert deposit_held_total(seeded_db, pool_id=invest.id) == Decimal(
            "1000.00"
        )
        assert deposit_held_total(seeded_db) == Decimal("1500.00")

        return_deposit(
            seeded_db, first.id, amount=Decimal("400"), released_on=TODAY, actor="pytest"
        )
        # 持有合计按「已付 - 已退」计算，退还后即时下降
        assert deposit_held_total(seeded_db, pool_id=invest.id) == Decimal(
            "600.00"
        )

    def test_deposit_loss_reclassifies_holding_without_new_operating_expense(
        self, seeded_db
    ):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db),
            pool_id=invest.id,
            amount=Decimal("1000"),
            paid_on=TODAY,
            actor="pytest",
        )

        lost = lose_deposit(
            seeded_db,
            deposit.id,
            amount=Decimal("300"),
            lost_on=TODAY,
            category="OPERATING_COST",
            reason="对方违约扣除",
            actor="finance",
            operator_user_ids=[1],
        )
        seeded_db.refresh(deposit)
        assert lost.category == "OPERATING_COST"
        assert lost.direction == "OUT"
        assert deposit.lost_amount == Decimal("300.00")
        assert deposit.status == "PARTIALLY_LOST"
        assert deposit_held_total(seeded_db, pool_id=invest.id) == Decimal(
            "700.00"
        )

        lose_deposit(
            seeded_db,
            deposit.id,
            amount=Decimal("700"),
            lost_on=TODAY,
            category="OPERATING_COST",
            reason="剩余全部损失",
            actor="finance",
            operator_user_ids=[1],
        )
        seeded_db.refresh(deposit)
        assert deposit.status == "LOST"
        assert deposit_held_total(seeded_db, pool_id=invest.id) == Decimal("0.00")

        pnl = monthly_pnl_report(seeded_db)
        assert pnl["total"]["operating_expense"] == Decimal("0.00")

    def test_deposit_loss_cannot_exceed_unreleased_balance(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
        )
        with pytest.raises(Validation, match="损失金额超过未释放余额"):
            lose_deposit(
                seeded_db,
                deposit.id,
                amount=Decimal("101"),
                lost_on=TODAY,
                category="OPERATING_COST",
                reason="超额",
                actor="finance",
            )


class TestDepositLedgerType:
    @pytest.mark.parametrize(("permissions", "held", "paid", "returned", "count"), [
        (["deposit.read"], "130", "150", "20", 2),
        (["deposit.read.studio"], "200", "200", "0", 1),
        (["deposit.read", "deposit.read.studio"], "330", "350", "20", 3),
        ([], "0", "0", "0", 0),
    ])
    def test_deposit_totals_follow_ledger_and_pool_scope(self, seeded_db, permissions, held, paid, returned, count):
        from app.core.security import CurrentUser
        from app.finance.deposits.reads import deposit_summary

        pool = _pool(seeded_db, "pool_01")
        other = _pool(seeded_db, "pool_02")
        user = CurrentUser(id=99, username="scoped", permissions=frozenset(permissions), pool_ids=frozenset({pool.id}))
        for p, kind, amount in [(pool, "BUSINESS", "100"), (pool, "BUSINESS", "50"), (pool, "STUDIO", "200"),
                                (other, "BUSINESS", "900")]:
            row = create_deposit(seeded_db, pool_id=p.id, amount=Decimal(amount), paid_on=TODAY, actor="pytest",
                                 ledger_type=kind, counterparty_id=deposit_counterparty(seeded_db))
            if amount == "100":
                return_deposit(seeded_db, row.id, amount=Decimal("20"), released_on=TODAY, actor="pytest")
        _, total = list_deposits(seeded_db, user=user, limit=1)
        assert total == count
        summary = deposit_summary(seeded_db, pool_id=None, user=user)
        assert {key: summary[key] for key in ("held", "paid", "returned", "lost")} == {
            "held": Decimal(held), "paid": Decimal(paid), "returned": Decimal(returned), "lost": Decimal("0"),
        }
        assert sum((bucket["held"] for bucket in summary["aging"]), Decimal("0")) == Decimal(held)

    def test_optional_counterparty_can_be_linked_after_full_return(self, seeded_client, seeded_db, headers):
        from app.domain.trade_models.form_config import OrderFormField
        seeded_db.add(OrderFormField(order_type_code="FUNDDEPOSIT", field_key="counterparty_id", label="合作方", field_type="SELECT", required=False, is_active=True, locked=True, is_custom=False, created_by="pytest", updated_by="pytest"))
        seeded_db.commit()
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(), "ledger_type": "STUDIO"}
        created = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert created.status_code == 201, created.text
        deposit_id = created.json()["id"]
        returned = seeded_client.post(f"/api/deposits/{deposit_id}/returns", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"amount": "100", "released_on": TODAY.isoformat()})
        assert returned.status_code == 200, returned.text
        before_flows = [(item.id, item.direction, item.amount) for item in seeded_db.scalars(select(Cashflow).where(Cashflow.source_type == "DEPOSIT", Cashflow.source_id == str(deposit_id)).order_by(Cashflow.id))]
        party_id = deposit_counterparty(seeded_db)
        seeded_db.commit()
        linked = seeded_client.patch(f"/api/deposits/{deposit_id}/counterparty", headers=headers, json={"counterparty_id": party_id})
        assert linked.status_code == 200, linked.text
        assert linked.json()["counterparty_id"] == party_id and linked.json()["status"] == "RETURNED"
        assert linked.json()["paid_amount"] == "100.00" and linked.json()["returned_amount"] == "100.00"
        after_flows = [(item.id, item.direction, item.amount) for item in seeded_db.scalars(select(Cashflow).where(Cashflow.source_type == "DEPOSIT", Cashflow.source_id == str(deposit_id)).order_by(Cashflow.id))]
        assert before_flows == after_flows and len(after_flows) == 2
        repeated = seeded_client.patch(f"/api/deposits/{deposit_id}/counterparty", headers=headers, json={"counterparty_id": party_id})
        assert repeated.status_code == 200, repeated.text
        other_party = create_counterparty(seeded_db, display_name="另一合作方", type="PEER", actor="pytest")
        seeded_db.commit()
        conflict = seeded_client.patch(f"/api/deposits/{deposit_id}/counterparty", headers=headers, json={"counterparty_id": other_party.id})
        assert conflict.status_code == 409, conflict.text

    """两类押金账簿：业务押金 BUSINESS / 工作室押金 STUDIO（2026-11-19）。"""

    @staticmethod
    def _flows(seeded_db, deposit_id: int, category: str) -> list[Cashflow]:
        return list(
            seeded_db.scalars(
                select(Cashflow).where(
                    Cashflow.source_type == CashflowSourceType.DEPOSIT.value,
                    Cashflow.source_id == str(deposit_id),
                    Cashflow.category == category,
                )
            ).all()
        )

    def test_deposit_edit_preserves_omitted_order_and_clears_only_explicitly(self, seeded_client, seeded_db, headers):
        from app.shared.orders.order_amounts import order_cashflow_profit

        order_id = _active_order(seeded_db)
        deposit = create_deposit(seeded_db, pool_id=1, amount="500", paid_on=TODAY, source_order_id=order_id,
                                 expected_release_on=TODAY, actor="pytest")
        post_event(seeded_db, order_id, event_type="SELL", amount="1200", occurred_on=TODAY, pool_id=1, actor="pytest")
        assert order_cashflow_profit(seeded_db, order_id) == Decimal("200.00")
        url = f"/api/deposits/{deposit.id}"
        payload = {"pool_id": 1, "amount": "500", "paid_on": TODAY.isoformat(), "note": "修改说明"}
        key = {**headers, "Idempotency-Key": uuid4().hex}
        saved = seeded_client.put(url, headers=key, json=payload)
        assert saved.status_code == 200, saved.text
        assert saved.json()["source_order_id"] == order_id
        assert saved.json()["expected_release_on"] == TODAY.isoformat()
        assert self._flows(seeded_db, deposit.id, "DEPOSIT_HOLD")[0].order_id == order_id
        assert order_cashflow_profit(seeded_db, order_id) == Decimal("200.00")
        clear = {**payload, "source_order_id": None}
        assert seeded_client.put(url, headers=key, json=clear).status_code == 409
        cleared = seeded_client.put(url, headers=headers, json={**clear, "expected_release_on": None})
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["source_order_id"] is None and cleared.json()["expected_release_on"] is None
        assert self._flows(seeded_db, deposit.id, "DEPOSIT_HOLD")[0].order_id is None
        assert order_cashflow_profit(seeded_db, order_id) == Decimal("700.00")

    def test_switching_to_studio_removes_previous_source_order(self, seeded_client, seeded_db, headers):
        order_id = _active_order(seeded_db)
        party_id = deposit_counterparty(seeded_db)
        deposit = create_deposit(seeded_db, pool_id=1, amount="50", paid_on=TODAY, source_order_id=order_id,
                                 counterparty_id=party_id, actor="pytest")
        saved = seeded_client.put(f"/api/deposits/{deposit.id}", headers=headers, json={
            "pool_id": 1, "amount": "50", "paid_on": TODAY.isoformat(), "ledger_type": "STUDIO", "counterparty_id": party_id,
        })
        assert saved.status_code == 200, saved.text
        assert saved.json()["source_order_id"] is None
        hold, = self._flows(seeded_db, deposit.id, "DEPOSIT_HOLD")
        assert hold.ledger_type == "STUDIO" and hold.order_id is None

    def test_party_requirement_follows_ledger_on_create_and_edit(self, seeded_client, seeded_db, headers):
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat()}
        order_id = _active_order(seeded_db)
        business = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex},
                                      json={**payload, "ledger_type": "BUSINESS", "source_order_id": order_id})
        assert business.status_code == 201, business.text
        assert business.json()["counterparty_id"] is None
        assert business.json()["source_order_id"] == order_id
        business_id = business.json()["id"]
        edited = seeded_client.put(f"/api/deposits/{business_id}", headers=headers,
                                   json={**payload, "ledger_type": "BUSINESS", "source_order_id": order_id})
        assert edited.status_code == 200, edited.text
        missing = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex},
                                     json={**payload, "ledger_type": "STUDIO"})
        assert missing.status_code == 422
        assert "工作室" in missing.text and "合作方" in missing.text
        party_id = deposit_counterparty(seeded_db)
        studio = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={**payload, "ledger_type": "STUDIO", "counterparty_id": party_id})
        assert studio.status_code == 201, studio.text
        studio_id = studio.json()["id"]
        rejected = seeded_client.put(f"/api/deposits/{studio_id}", headers=headers,
                                     json={**payload, "ledger_type": "STUDIO"})
        assert rejected.status_code == 422
        stored = seeded_db.get(Deposit, studio_id)
        assert stored.counterparty_id == party_id
        assert stored.paid_amount == Decimal("100.00")
        forbidden_order = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={**payload, "ledger_type": "STUDIO", "counterparty_id": party_id, "source_order_id": order_id})
        assert forbidden_order.status_code == 422

    @pytest.mark.parametrize("ledger_type", ["BUSINESS", "STUDIO"])
    def test_optional_customer_is_saved_with_counterparty_and_preserved_by_older_edits(self, seeded_client, seeded_db, headers, ledger_type):
        from app.customers.profiles.customer_ops.writes import create_customer
        customer = create_customer(seeded_db, display_name="押金客户甲", actor="pytest")
        party_id = deposit_counterparty(seeded_db)
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(), "ledger_type": ledger_type,
                   "counterparty_id": party_id, "customer_id": customer.id}
        created = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert created.status_code == 201, created.text
        assert created.json()["customer_id"] == customer.id
        assert created.json()["customer_no"] == customer.customer_no
        deposit_id = created.json()["id"]
        listed = seeded_client.get("/api/deposits/page", headers=headers).json()["items"]
        assert next(row for row in listed if row["id"] == deposit_id)["customer_no"] == customer.customer_no
        old_payload = {key: value for key, value in payload.items() if key != "customer_id"}
        updated = seeded_client.put(f"/api/deposits/{deposit_id}", headers=headers, json=old_payload)
        assert updated.status_code == 200 and updated.json()["customer_id"] == customer.id
        cleared = seeded_client.put(f"/api/deposits/{deposit_id}", headers=headers, json={**old_payload, "customer_id": None})
        assert cleared.status_code == 200 and cleared.json()["customer_id"] is None

    def test_merging_customer_moves_deposit_reference(self, seeded_db):
        from app.customers.profiles.customer_merge import merge_customers
        from app.customers.profiles.customer_ops.writes import create_customer
        source = create_customer(seeded_db, display_name="合并前客户", actor="pytest")
        target = create_customer(seeded_db, display_name="合并后客户", actor="pytest")
        deposit = create_deposit(seeded_db, pool_id=1, amount="100", paid_on=TODAY, actor="pytest", customer_id=source.id)
        merge_customers(seeded_db, source_customer_id=source.id, target_customer_id=target.id, reason="同一客户", actor="pytest")
        seeded_db.refresh(deposit)
        assert deposit.customer_id == target.id

    @pytest.mark.parametrize("kind", ["customer", "counterparty"])
    def test_merge_conflicts_with_deposit_reassignment_and_rechecks_on_retry(self, v1_engine, concurrency_schema_template, kind):
        """改绑与合并交错时先退回合并，重试只迁移仍属于来源档案的押金。"""
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker
        from app.core.errors import Conflict
        from app.customers.counterparty.counterparty_merge import merge_counterparties
        from app.customers.profiles.customer_merge import merge_customers
        from app.customers.profiles.customer_ops.writes import create_customer
        from app.domain.foundation import AuditLog
        from app.domain.parties import Customer
        from app.domain.users import User
        from app.settings.field_definitions.seeds import seed_foundation

        database = f"heijin_deposit_merge_test_{uuid4().hex}"
        admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
        with admin.connect() as conn:
            conn.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
        engine = create_engine(v1_engine.url.set(database=database))
        try:
            factory = sessionmaker(bind=engine, autoflush=False)
            args = dict(pool_id=1, amount="100", paid_on=TODAY, actor="pytest")
            with factory() as db:
                seed_foundation(db, actor="pytest", include_example_data=True)
                db.add(User(username="pytest", display_name="经办人", password_hash="unused"))
                db.flush()
                names = ("来源档案", "合并目标", "改绑目标")
                if kind == "customer":
                    source, target, other = [create_customer(db, display_name=name, actor="pytest").id for name in names]
                    model, action = Customer, "CUSTOMER_MERGE"
                    merge, ids = merge_customers, dict(source_customer_id=source, target_customer_id=target)
                else:
                    source, target, other = [create_counterparty(db, display_name=name, type="PEER", actor="pytest").id
                                             for name in names]
                    model, action = Counterparty, "COUNTERPARTY_MERGE"
                    merge, ids = merge_counterparties, dict(source_id=source, target_id=target)
                key = f"{kind}_id"
                moving = create_deposit(db, **{key: source}, **args).id
                staying = create_deposit(db, **{key: source}, **args).id
                db.commit()
            merge_args = dict(**ids, reason="重复", actor="pytest")
            with factory() as editing, factory() as merging:
                update_deposit(editing, moving, **{key: other}, **args)
                merging.connection().exec_driver_sql("SET LOCAL statement_timeout = '3s'")
                with pytest.raises(Conflict, match="押金"):
                    merge(merging, **merge_args)
                merging.rollback()
                editing.commit()
            with factory() as db:
                assert db.get(model, source).status == "ACTIVE"
                assert getattr(db.get(Deposit, staying), key) == source
                assert db.scalar(select(AuditLog.id).where(AuditLog.action == action)) is None
                merge(db, **merge_args)
                db.commit()
                assert getattr(db.get(Deposit, moving), key) == other
                assert getattr(db.get(Deposit, staying), key) == target
                audit = db.scalars(select(AuditLog).where(AuditLog.action == action)).one()
                assert audit.after_json["migrated_deposits"] == 1
        finally:
            engine.dispose()
            with admin.connect() as conn:
                conn.exec_driver_sql(f'DROP DATABASE "{database}"')
            admin.dispose()

    @pytest.mark.parametrize("ledger", ["BUSINESS", "STUDIO"])
    def test_edit_keeps_disabled_counterparty_but_cannot_select_another(self, seeded_db, seeded_client, headers, ledger):
        original, other = [create_counterparty(seeded_db, display_name=name, type="PEER", actor="pytest")
                           for name in ("原合作方", "改绑候选")]
        deposit = create_deposit(seeded_db, pool_id=1, amount="100", paid_on=TODAY, actor="pytest",
                                 ledger_type=ledger, counterparty_id=original.id)
        for party in (original, other):
            set_counterparty_status(seeded_db, party.id, False, actor="pytest")
        seeded_db.commit()
        path = f"/api/deposits/{deposit.id}"
        fields = {"ledger_type": ledger, "pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(),
                  "counterparty_id": original.id, "note": "补记备注", "operator_user_ids": [1]}
        saved = seeded_client.put(path, json=fields, headers=headers)
        assert saved.status_code == 200, saved.text
        rejected = seeded_client.put(path, headers=headers, json={
            **fields, "counterparty_id": other.id, "expected_revision": saved.json()["revision"],
        })
        assert rejected.status_code == 422 and rejected.json()["code"] == "COUNTERPARTY_DISABLED"
        seeded_db.refresh(deposit)
        assert deposit.counterparty_id == original.id and deposit.note == "补记备注"

    @pytest.mark.parametrize("kind", ["customer", "counterparty"])
    @pytest.mark.parametrize("selection", ["id", "match", "new"])
    def test_deposit_party_read_required_only_for_existing_selection(self, seeded_db, seeded_client, kind, selection):
        from app.core.security import CurrentUser
        from app.customers.profiles.customer_ops.writes import create_customer
        from app.settings.auth.session import get_current_user

        if kind == "customer":
            existing = create_customer(seeded_db, display_name="押金客户", actor="pytest")
            other_read, source = "counterparty.read", "CUSTOMER_SOURCE"
        else:
            existing = create_counterparty(seeded_db, display_name="押金合作方", type="PEER", actor="pytest")
            other_read, source = "customer.read", "SUPPLIER_SOURCE"
        user = CurrentUser(id=9, username="operator", owner_scope="ALL", pool_ids=frozenset({1}), legacy_grants=False,
                           permissions=frozenset({"deposit.post", other_read}))
        seeded_client.app.dependency_overrides[get_current_user] = lambda: user
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(), "operator_user_ids": [1]}
        if selection == "id":
            payload[f"{kind}_id"] = existing.id
        else:
            _source_option(seeded_db, source, "referral")
            draft = {"display_name": existing.display_name if selection == "match" else "随押金新建", "source": "referral"}
            if kind == "counterparty":
                draft["type"] = "PEER"
            payload[f"{kind}_input"] = draft
        seeded_db.commit()
        result = seeded_client.post("/api/deposits", json=payload, headers={"Idempotency-Key": uuid4().hex})
        if selection == "new":
            assert result.status_code == 201, result.text
            assert result.json()[f"{kind}_id"] not in (None, existing.id)
        else:
            assert result.status_code == 403, result.text
            assert seeded_db.scalar(select(Deposit.id)) is None
            assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.category == "DEPOSIT_HOLD")) is None

    @pytest.mark.parametrize("kind", ["customer", "counterparty"])
    @pytest.mark.parametrize("change", ["replace", "clear", "keep", "omit"])
    def test_deposit_edit_requires_read_for_changed_party_only(self, seeded_db, seeded_client, kind, change):
        from app.core.security import CurrentUser
        from app.customers.profiles.customer_ops.writes import create_customer
        from app.settings.auth.session import get_current_user

        customer = create_customer(seeded_db, display_name="原客户", actor="pytest")
        party = create_counterparty(seeded_db, display_name="原合作方", type="PEER", actor="pytest")
        deposit = create_deposit(seeded_db, pool_id=1, amount="100", paid_on=TODAY, actor="pytest",
                                 customer_id=customer.id, counterparty_id=party.id)
        other_read = "counterparty.read" if kind == "customer" else "customer.read"
        user = CurrentUser(id=9, username="operator", owner_scope="ALL", pool_ids=frozenset({1}), legacy_grants=False,
                           permissions=frozenset({"deposit.update", other_read}))
        seeded_client.app.dependency_overrides[get_current_user] = lambda: user
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat(), "operator_user_ids": [1],
                   "customer_id": customer.id, "counterparty_id": party.id, "note": "修正备注"}
        key = f"{kind}_id"
        if change == "omit":
            payload.pop(key)
        elif change == "clear":
            payload[key] = None
        elif change == "replace":
            payload[key] = (create_customer(seeded_db, display_name="新客户", actor="pytest").id if kind == "customer" else
                            create_counterparty(seeded_db, display_name="新合作方", type="PEER", actor="pytest").id)
        seeded_db.commit()
        result = seeded_client.put(f"/api/deposits/{deposit.id}", json=payload)
        accepted = change in {"keep", "omit"}
        assert result.status_code == (200 if accepted else 403), result.text
        seeded_db.refresh(deposit)
        assert deposit.counterparty_id == party.id
        assert deposit.customer_id == customer.id
        assert deposit.note == ("修正备注" if accepted else None)

    def test_new_customer_reference_must_exist_and_be_active(self, seeded_client, seeded_db, headers):
        from app.customers.profiles.customer_ops.writes import create_customer
        customer = create_customer(seeded_db, display_name="停用客户", actor="pytest")
        customer.status = "DISABLED"
        seeded_db.flush()
        payload = {"pool_id": 1, "amount": "100", "paid_on": TODAY.isoformat()}
        for customer_id in (customer.id, 999999):
            result = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex},
                                        json={**payload, "customer_id": customer_id})
            assert result.status_code in (404, 422), result.text
        assert seeded_db.scalar(select(Deposit.id)) is None

    def test_business_deposit_allows_no_counterparty_or_order(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY,
            actor="pytest", ledger_type="BUSINESS",
        )
        assert deposit.counterparty_id is None and deposit.source_order_id is None

    def test_changing_business_deposit_to_studio_requires_counterparty(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY,
            actor="pytest", ledger_type="BUSINESS",
        )
        with pytest.raises(Validation, match="工作室.*合作方"):
            update_deposit(
                seeded_db, deposit.id, pool_id=invest.id, amount=Decimal("100"),
                paid_on=TODAY, actor="pytest", ledger_type="STUDIO",
            )
        assert deposit.ledger_type == "BUSINESS"


    def test_business_deposit_defaults_to_business_ledger(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
        )
        assert deposit.ledger_type == "BUSINESS"
        holds = self._flows(seeded_db, deposit.id, "DEPOSIT_HOLD")
        assert len(holds) == 1 and holds[0].ledger_type == "BUSINESS"
        assert holds[0].note is None

    def test_studio_deposit_lands_in_studio_ledger(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, pool_id=invest.id, amount=Decimal("200"), paid_on=TODAY,
            actor="pytest", ledger_type="STUDIO", counterparty_id=deposit_counterparty(seeded_db),
        )
        assert deposit.ledger_type == "STUDIO"
        holds = self._flows(seeded_db, deposit.id, "DEPOSIT_HOLD")
        assert len(holds) == 1 and holds[0].ledger_type == "STUDIO"


    def test_database_rejects_studio_deposit_with_source_order(self, seeded_db):
        order_id = _active_order(seeded_db)
        deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=TODAY,
                                 actor="pytest", source_order_id=order_id)
        with pytest.raises(IntegrityError, match="studio_deposit_no_order"):
            with seeded_db.begin_nested():
                deposit.ledger_type = "STUDIO"
                seeded_db.flush()

    def test_invalid_ledger_type_rejected(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        with pytest.raises(Validation, match="押金账簿"):
            create_deposit(
                seeded_db, pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY,
                actor="pytest", ledger_type="BOGUS",
            )

    def test_studio_deposit_release_and_loss_flows_inherit_ledger(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, pool_id=invest.id, amount=Decimal("300"), paid_on=TODAY,
            actor="pytest", ledger_type="STUDIO", counterparty_id=deposit_counterparty(seeded_db),
        )
        return_deposit(
            seeded_db, deposit.id, amount=Decimal("100"), released_on=TODAY, actor="pytest"
        )
        lose_deposit(
            seeded_db, deposit.id, amount=Decimal("50"), lost_on=TODAY,
            category="OPERATING_COST", reason="工作室押金损失", actor="pytest",
        )
        releases = self._flows(seeded_db, deposit.id, "DEPOSIT_RELEASE")
        losses = self._flows(seeded_db, deposit.id, "OPERATING_COST")
        assert len(releases) == 1 and releases[0].ledger_type == "STUDIO"
        assert releases[0].note is None
        assert len(losses) == 1 and losses[0].ledger_type == "STUDIO"
        assert losses[0].note is None

    def test_update_ledger_type_syncs_hold_flow(self, seeded_db):
        from app.finance.deposits.writes import update_deposit
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
        )
        update_deposit(
            seeded_db, deposit.id, pool_id=invest.id, amount=Decimal("100"),
            paid_on=TODAY, actor="pytest", ledger_type="STUDIO", counterparty_id=deposit.counterparty_id,
        )
        seeded_db.refresh(deposit)
        assert deposit.ledger_type == "STUDIO"
        holds = self._flows(seeded_db, deposit.id, "DEPOSIT_HOLD")
        assert len(holds) == 1 and holds[0].ledger_type == "STUDIO"

    # ---- 取消结清后的台账勾稽与重复入账防线（回归）----
    def test_cancel_is_no_longer_available(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db),
                                 pool_id=invest.id, amount=Decimal("1000"), paid_on=TODAY, actor="pytest")
        before = pool_balance(seeded_db, invest.id)["cash_balance"]
        with pytest.raises(Validation):
            cancel_deposit(seeded_db, deposit.id, cancelled_on=TODAY, reason="登记有误", actor="pytest")
        assert pool_balance(seeded_db, invest.id)["cash_balance"] == before
        assert not self._flows(seeded_db, deposit.id, "DEPOSIT_CANCEL")

    def test_cancel_blocks_further_return_and_loss(self, seeded_db):
        """已取消押金不可再退还或报损，余额不变且不新增流水。"""
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("1000"), paid_on=TODAY, actor="pytest"
        )
        deposit.status = "CANCELLED"
        deposit.returned_amount = deposit.paid_amount
        seeded_db.flush()
        before_balance = pool_balance(seeded_db, invest.id)["cash_balance"]
        with pytest.raises(Validation, match="未结清"):
            return_deposit(
                seeded_db, deposit.id, amount=Decimal("1000"), released_on=TODAY, actor="pytest"
            )
        assert pool_balance(seeded_db, invest.id)["cash_balance"] == before_balance
        assert len(self._flows(seeded_db, deposit.id, "DEPOSIT_RELEASE")) == 0
        with pytest.raises(Validation, match="未结清"):
            lose_deposit(
                seeded_db, deposit.id, amount=Decimal("300"), lost_on=TODAY,
                category="OPERATING_COST", reason="审查防线", actor="pytest",
            )
        assert len(self._flows(seeded_db, deposit.id, "OPERATING_COST")) == 0

    def test_returned_and_lost_are_terminal_for_return(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
        )
        return_deposit(
            seeded_db, deposit.id, amount=Decimal("100"), released_on=TODAY, actor="pytest"
        )
        with pytest.raises(Validation, match="未结清"):
            return_deposit(
                seeded_db, deposit.id, amount=Decimal("1"), released_on=TODAY, actor="pytest"
            )
        with pytest.raises(Validation, match="未结清"):
            lose_deposit(
                seeded_db, deposit.id, amount=Decimal("1"), lost_on=TODAY,
                category="OPERATING_COST", reason="终态拒绝", actor="pytest",
            )


@pytest.mark.parametrize("ledger_type", ["BUSINESS", "STUDIO"])
@pytest.mark.parametrize(
    ("action", "expected_available", "expected_held"),
    [("return", "-60.00", "60.00"), ("loss", "-100.00", "60.00")],
)
def test_disabled_pool_still_allows_historical_deposit_actions(seeded_db, ledger_type, action, expected_available, expected_held):
    """停用账户不承接新登记，但历史押金仍可退回或登记损失。"""
    from app.settings.field_definitions.pools import set_pool_status

    pool = _pool(seeded_db, "pool_02")
    party_id = deposit_counterparty(seeded_db) if ledger_type == "STUDIO" else None
    deposit = create_deposit(seeded_db, pool_id=pool.id, ledger_type=ledger_type,
                             counterparty_id=party_id, amount="100.00", paid_on=TODAY, actor="pytest")
    set_pool_status(seeded_db, pool.id, "DISABLED", actor="pytest")
    if action == "return":
        return_deposit(seeded_db, deposit.id, amount="40.00", released_on=TODAY, actor="pytest")
    elif action == "loss":
        lose_deposit(seeded_db, deposit.id, amount="40.00", lost_on=TODAY,
                     category="OTHER", reason="历史押金损失", actor="pytest")
    balance = pool_balance(seeded_db, pool.id)
    assert balance["available"] == Decimal(expected_available)
    assert balance["deposit_held"] == Decimal(expected_held)
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.source_id == str(deposit.id), Cashflow.source_type == "DEPOSIT")).all()
    assert len(flows) == 2
    assert all(flow.ledger_type == ledger_type and flow.pool_id == pool.id for flow in flows)


@pytest.mark.parametrize("action,field,extra", [
    ("returns", "released_on", {"amount": "10"}),
    ("losses", "lost_on", {"amount": "10", "category": "违约损失", "reason": "损失"}),
])
def test_deposit_action_cannot_predate_payment(seeded_client, seeded_db, headers, action, field, extra):
    from datetime import timedelta
    item = create_deposit(seeded_db, pool_id=1, counterparty_id=deposit_counterparty(seeded_db),
                          paid_on=TODAY, amount="100", actor="pytest")
    url = f"/api/deposits/{item.id}/{action}"
    early = seeded_client.post(url, json={**extra, field: (TODAY - timedelta(days=1)).isoformat()},
                               headers={**headers, "Idempotency-Key": uuid4().hex})
    assert early.status_code == 422 and field in early.text
    assert item.status == "PAID"
    same_day = seeded_client.post(url, json={**extra, field: TODAY.isoformat()},
                                  headers={**headers, "Idempotency-Key": uuid4().hex})
    assert same_day.status_code == 200, same_day.text


def test_deposit_available_actions_follow_lifecycle(seeded_client, seeded_db, headers):
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=TODAY, actor="pytest")

    def actions():
        response = seeded_client.get("/api/deposits/page", headers=headers)
        assert response.status_code == 200, response.text
        return next(row["available_actions"] for row in response.json()["items"] if row["id"] == deposit.id)

    assert set(actions()) == {"EDIT", "RETURN", "LOSS"}
    lose_deposit(seeded_db, deposit.id, amount="30", lost_on=TODAY,
                 category="OTHER", reason="损失", actor="pytest")
    assert set(actions()) == {"RETURN", "LOSS"}
    return_deposit(seeded_db, deposit.id, amount="70", released_on=TODAY, actor="pytest")
    assert actions() == []


def test_deposit_loss_rejects_cancel_system_category(seeded_db):
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=TODAY, actor="pytest")
    with pytest.raises(Validation, match="押金损失费用分类不能使用系统分类"):
        lose_deposit(seeded_db, deposit.id, amount="10", lost_on=TODAY,
                     category="deposit_cancel", reason="损失", actor="pytest")
    assert deposit.lost_amount == Decimal("0")


def test_deposit_loss_with_historical_cancel_category_remains_loss_in_history(seeded_client, seeded_db, headers):
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=TODAY, actor="pytest")
    loss = lose_deposit(seeded_db, deposit.id, amount="10", lost_on=TODAY,
                        category="OTHER", reason="损失", actor="pytest")
    loss.category = "DEPOSIT_CANCEL"
    seeded_db.flush()
    response = seeded_client.get("/api/deposits/page", headers=headers)
    assert response.status_code == 200, response.text
    item = next(row for row in response.json()["items"] if row["id"] == deposit.id)
    assert [row["action"] for row in item["action_history"]] == ["HOLD", "LOSS"]
    assert item["action_history"][1]["flow_no"] == loss.flow_no


def test_deposit_partial_returns_preserve_each_channel(seeded_client, seeded_db, headers):
    create_order_form_field(seeded_db, order_type_code="FUNDRELEASE", field_key="channel",
                            label="退还渠道", required=True, actor="pytest")
    deposit = create_deposit(seeded_db, pool_id=1, amount="500", paid_on=TODAY, actor="pytest")
    for amount, channel in [("200", "支付宝"), ("300", "微信")]:
        response = seeded_client.post(f"/api/deposits/{deposit.id}/returns", headers={**headers, "Idempotency-Key": uuid4().hex},
                                      json={"amount": amount, "released_on": TODAY.isoformat(), "form_extra": {"channel": channel}})
        assert response.status_code == 200, response.text
    item, = seeded_client.get("/api/deposits/page", headers=headers).json()["items"]
    flows = seeded_client.get("/api/cashflows", headers=headers).json()["items"]
    history = [row for row in item["action_history"] if row["action"] == "RETURN"]
    assert [(row["amount"], row.get("form_extra")) for row in history] == [
        ("200.00", {"channel": "支付宝"}), ("300.00", {"channel": "微信"}),
    ]
    recorded = {row["flow_no"]: row["form_extra"] for row in flows}
    assert all(recorded[row["flow_no"]] == row["form_extra"] for row in history)
    assert item["remaining_amount"] == "0.00"


def test_deposit_partial_actions_keep_each_flow_operator(seeded_client, seeded_db, headers):
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=TODAY,
                             actor="pytest", operator_user_ids=[1])
    return_deposit(seeded_db, deposit.id, amount="20", released_on=TODAY,
                   actor="pytest", operator_user_ids=[1])
    return_deposit(seeded_db, deposit.id, amount="30", released_on=TODAY,
                   actor="pytest", operator_user_ids=[2])
    loss = lose_deposit(seeded_db, deposit.id, amount="10", lost_on=TODAY,
                        category="OTHER", reason="损失", actor="pytest", operator_user_ids=[1, 2])

    response = seeded_client.get("/api/deposits/page", headers=headers)
    assert response.status_code == 200, response.text
    item = next(row for row in response.json()["items"] if row["id"] == deposit.id)
    history = item["action_history"]
    assert [(row["action"], row["operator_user_ids"]) for row in history] == [
        ("HOLD", [1]), ("RETURN", [1]), ("RETURN", [2]), ("LOSS", [1, 2]),
    ]
    assert history[-1]["flow_no"] == loss.flow_no
    cashflows = seeded_client.get("/api/cashflows", headers=headers).json()["items"]
    recorded = {row["flow_no"]: row["operator_user_ids"] for row in cashflows}
    assert all(recorded[row["flow_no"]] == row["operator_user_ids"] for row in history)


class TestDepositApi:
    @staticmethod
    def _seed_pool_field(db):
        db.add(OrderFormField(order_type_code="FUNDDEPOSIT", field_key="pool_id", label="资金账户", field_type="SELECT",
                              required=True, is_active=True, locked=True, is_custom=False, created_by="pytest", updated_by="pytest"))
        db.flush()

    def test_deposit_edit_preserves_existing_fields_and_validates_clear(self, seeded_client, seeded_db, headers):
        pool = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest",
            form_extra={"receipt": "原始凭据", "past_action": "历史信息"},
        )
        self._seed_pool_field(seeded_db)
        create_order_form_field(
            seeded_db, order_type_code="FUNDDEPOSIT", field_key="receipt", label="条件凭据", actor="pytest",
            required_when={"field": "pool_id", "op": "filled"},
        )
        seeded_db.commit()
        payload = {"pool_id": pool.id, "amount": "100", "paid_on": TODAY.isoformat(),
                   "counterparty_id": deposit.counterparty_id}
        url = f"/api/deposits/{deposit.id}"
        saved = seeded_client.put(url, headers=headers, json=payload)
        assert saved.status_code == 200, saved.text
        assert saved.json()["form_extra"] == {"receipt": "原始凭据", "past_action": "历史信息"}
        changed = seeded_client.put(url, headers=headers, json={**payload, "form_extra": {"receipt": "更新凭据"}})
        assert changed.status_code == 200, changed.text
        assert changed.json()["form_extra"] == {"receipt": "更新凭据", "past_action": "历史信息"}
        cleared = seeded_client.put(url, headers=headers, json={**payload, "form_extra": {"receipt": ""}})
        assert cleared.status_code == 422, cleared.text
        assert "条件凭据" in cleared.text

    def test_deposit_condition_is_optional_when_account_does_not_match(self, seeded_client, seeded_db, headers):
        pool = _pool(seeded_db, "pool_01")
        other = _pool(seeded_db, "pool_02")
        self._seed_pool_field(seeded_db)
        create_order_form_field(
            seeded_db, order_type_code="FUNDDEPOSIT", field_key="receipt", label="条件凭据", actor="pytest",
            required_when={"field": "pool_id", "op": "eq", "values": [str(other.id)]},
        )
        seeded_db.commit()
        response = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "pool_id": pool.id, "amount": "100", "paid_on": TODAY.isoformat(),
            "counterparty_id": deposit_counterparty(seeded_db),
        })
        assert response.status_code == 201, response.text

    def test_deposit_edit_can_clear_optional_number(self, seeded_client, seeded_db, headers):
        pool = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest",
            form_extra={"optional_number": 17},
        )
        create_order_form_field(seeded_db, order_type_code="FUNDDEPOSIT", field_key="optional_number",
                                label="可选数字", field_type="NUMBER", actor="pytest")
        seeded_db.commit()
        saved = seeded_client.put(f"/api/deposits/{deposit.id}", headers=headers, json={
            "pool_id": pool.id, "amount": "100", "paid_on": TODAY.isoformat(), "form_extra": {},
            "counterparty_id": deposit.counterparty_id,
        })
        assert saved.status_code == 200, saved.text
        assert saved.json()["form_extra"] is None

    def test_list_deposits_endpoint(self, seeded_client, seeded_db, headers):
        invest = _pool(seeded_db, "pool_01")
        order_id = _active_order(seeded_db)
        create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("1000"), paid_on=TODAY,
            actor="pytest", source_order_id=order_id,
            expected_release_on=TODAY.replace(day=20), note="押金业务备注",
        )
        response = seeded_client.get("/api/deposits/page", headers=headers)
        assert response.status_code == 200, response.text
        assert len(response.json()["items"]) == 1
        assert "deposit_no" not in response.json()["items"][0]
        assert response.json()["items"][0]["source_order_id"] == order_id
        assert response.json()["items"][0]["expected_release_on"] == "2026-10-20"
        assert response.json()["items"][0]["note"] == "押金业务备注"
        assert response.json()["items"][0]["operator"] == "pytest"
        assert response.json()["items"][0]["created_at"]

    def test_deposit_loss_endpoint_returns_operating_cashflow(
        self, seeded_client, seeded_db, headers
    ):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
        )
        response = seeded_client.post(
            f"/api/deposits/{deposit.id}/losses",
            json={
                "amount": "40",
                "lost_on": TODAY.isoformat(),
                "category": "OPERATING_COST",
                "reason": "对方违约扣除",
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert response.status_code == 200, response.text
        assert response.json()["category"] == "OPERATING_COST"
        assert response.json()["source"] == "DEPOSIT"

def test_deposit_receipts_and_duplicate_prompt_recheck_order_owner(seeded_db, seeded_client):
    from app.business.orders.creation.create import create_order
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", owner_id=1)
    user = CurrentUser.build(id=1, username="finance", roles=["FINANCE"], owner_scope="SELF", pool_ids=frozenset({1}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: user
    payload = {"source_order_id": order.id, "pool_id": 1, "amount": "10", "paid_on": TODAY.isoformat(),
               "operator_user_ids": [1]}
    key = {"Idempotency-Key": uuid4().hex}
    url = "/api/deposits"
    posted = seeded_client.post(url, headers=key, json=payload)
    assert posted.status_code == 201, posted.text
    order.owner_id = 2
    seeded_db.flush()
    for path, headers in [(url + "/confirmation", key), (url, key), (url, {"Idempotency-Key": uuid4().hex})]:
        response = seeded_client.post(path, headers=headers, json=payload)
        assert response.status_code == 404, response.text


@pytest.mark.parametrize("ledger", ["BUSINESS", "STUDIO"])
def test_expected_release_cannot_precede_deposit_payment(seeded_db, ledger):
    """押金新增、编辑和仅调整实缴日均校验预计退回日，允许当天退回和清空。"""
    args = dict(pool_id=1, amount="100", ledger_type=ledger, actor="pytest",
                counterparty_id=deposit_counterparty(seeded_db))
    early = date(2026, 10, 3)
    with pytest.raises(Validation, match="预计退回日期不能早于实缴日期"):
        create_deposit(seeded_db, **args, paid_on=TODAY, expected_release_on=early)
    deposit = create_deposit(seeded_db, **args, paid_on=TODAY, expected_release_on=TODAY)
    with pytest.raises(Validation, match="预计退回日期不能早于实缴日期"):
        update_deposit(seeded_db, deposit.id, **args, paid_on=TODAY, expected_release_on=early)
    with pytest.raises(Validation, match="预计退回日期不能早于实缴日期"):
        update_deposit(seeded_db, deposit.id, **args, paid_on=date(2026, 10, 5))
    update_deposit(seeded_db, deposit.id, **args, paid_on=TODAY, expected_release_on=None)
    assert deposit.expected_release_on is None and pool_balance(seeded_db, 1)["available"] == -100
