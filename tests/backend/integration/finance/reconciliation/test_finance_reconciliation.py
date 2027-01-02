"""DEPOSIT-01 对账契约：TestReconciliation 拆出（4 tests）。"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.core.errors import Validation
from app.core.security import CurrentUser
from app.shared.operation_operators import list_operation_operators
from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation
from app.finance.reconciliation.create import create_reconciliation
from app.finance.reconciliation.resolve import resolve_reconciliation
from app.business.orders.creation.create import create_order
from integration.finance.shared.finance_data import finance_pool

TODAY = date(2026, 10, 4)


def test_transferred_funds_are_included_in_reconciliation(seeded_client, seeded_db, headers):
    today = date.today()
    source, target = finance_pool(seeded_db, "pool_01"), finance_pool(seeded_db, "pool_02")
    receipt = seeded_client.post(
        "/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"pool_id": source.id, "occurred_on": today.isoformat(), "direction": "IN",
              "category": "OTHER", "amount": "10.00"},
    )
    assert receipt.status_code == 201, receipt.text
    transfer = seeded_client.post(
        "/api/transfers", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"source_pool_id": source.id, "target_pool_id": target.id,
              "amount": "1.00", "occurred_on": today.isoformat()},
    )
    assert transfer.status_code == 201, transfer.text
    assert {row["direction"] for row in transfer.json()["cashflows"]} == {"IN", "OUT"}
    legs = transfer.json()["cashflows"]
    identifier = transfer.json()["transfer_id"]
    exact = seeded_client.get("/api/cashflows", params={"keyword": identifier}, headers=headers)
    assert exact.status_code == 200, exact.text
    assert {row["flow_no"] for row in exact.json()["items"]} == {row["flow_no"] for row in legs}
    for current, peer in [legs, legs[::-1]]:
        row = seeded_client.get("/api/cashflows", headers=headers, params={"flow_no": current["flow_no"]}).json()["items"][0]
        assert row["transfer_pair_state"] == "paired"
        assert row["transfer_peer"]["flow_no"] == peer["flow_no"]
        assert row["transfer_peer"]["pool_id"] == peer["pool_id"]
        assert row["transfer_peer"]["amount"] == "1.00"
    from app.settings.auth.session import get_current_user
    scoped = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], pool_ids=frozenset({source.id}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: scoped
    try:
        for leg in legs:
            result = seeded_client.get("/api/cashflows", headers=headers, params={"flow_no": leg["flow_no"]}).json()
            if leg["pool_id"] == source.id:
                assert result["items"][0]["transfer_pair_state"] == "restricted"
                assert result["items"][0]["transfer_peer"] is None
            else:
                assert result["total"] == 0
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)
    account = {"pool_id": source.id, "occurred_to": today.isoformat(), "balance_flows": True}
    rows = seeded_client.get("/api/cashflows", headers=headers, params=account).json()
    assert rows["total_in"] == "10.00" and rows["total_out"] == "1.00"
    period = seeded_client.get("/api/finance/overview", headers=headers).json()["period"]
    inflow = seeded_client.get("/api/cashflows", headers=headers, params={
        "direction": "IN", "exclude_transfers": True, "balance_flows": True,
        "occurred_from": period["start"], "occurred_to": period["as_of"],
    }).json()
    assert period["daily"][0]["day"] == period["start"]
    assert period["daily"][-1] == {"day": today.isoformat(), "inflow": "10.00", "outflow": "0.00"}
    for key in ("inflow", "outflow"):
        assert sum(Decimal(row[key]) for row in period["daily"]) == Decimal(period[key])
    assert inflow["total_in"] == period["inflow"] == "10.00"
    assert [r["flow_no"] for r in inflow["items"]] == [receipt.json()["flow_no"]]
    outflow = {**account, "direction": "OUT", "exclude_transfers": True}
    assert seeded_client.get("/api/cashflows", headers=headers, params=outflow).json()["total"] == 0
    created = seeded_client.post(
        "/api/reconciliations", headers=headers,
        json={"pool_id": target.id, "reconciled_on": today.isoformat(),
              "statement_balance": "0.00", "expected_system_balance": "1", "reason": "核对划转"},
    )
    assert created.status_code == 201, created.text
    item = created.json()
    assert (item["system_balance"], item["difference"], item["status"]) == ("1.00", "-1.00", "OPEN")
    exact_check = seeded_client.get("/api/reconciliations/page", headers=headers, params={"record_id": item["id"]})
    assert exact_check.status_code == 200, exact_check.text
    assert [row["id"] for row in exact_check.json()["items"]] == [item["id"]]
    pending = {"pending_as_of": today.isoformat()}
    assert seeded_client.get("/api/reconciliations/page", headers=headers, params=pending).json()["total"] == 1
    for pool_id, day, amount in [(target.id, today, 1), (source.id, today, 0), (target.id, today - timedelta(days=1), 0)]:
        scope = {"pool_id": pool_id, "start": day, "end": day, "offset": 10}
        result = seeded_client.get("/api/reconciliations/page", headers=headers, params=scope).json()
        assert result["items"] == [] and Decimal(result["open_difference"]) == amount
        assert result["totals"]["open"] == amount
    resolved = seeded_client.post(
        f"/api/reconciliations/{item['id']}/resolve", headers=headers, json={"reason": "已核对"},
    )
    assert resolved.status_code == 200, resolved.text
    assert resolved.json()["status"] == "RESOLVED"
    assert seeded_client.get("/api/reconciliations/page", headers=headers, params=pending).json()["total"] == 0
    for pool, day, expected in [(target, today, 1), (source, today, 0), (target, today - timedelta(days=1), 0)]:
        page = seeded_client.get("/api/reconciliations/page", headers=headers, params={
            "pool_id": pool.id, "start": day, "end": day, "state": "resolved", "offset": 10,
        }).json()
        assert page["items"] == [] and page["total"] == page["totals"]["resolved"] == expected
    for state, expected in [("open", 0), ("resolved", 1)]:
        page = seeded_client.get("/api/reconciliations/page", headers=headers, params={"state": state, "offset": 10}).json()
        assert page["items"] == [] and page["total"] == expected
        assert page["totals"] == {"matched": 0, "open": 0, "resolved": 1, "calibrated": 0}



def test_open_difference_sums_absolute_values_within_account_period(seeded_client, seeded_db, headers):
    today = date.today()
    account = finance_pool(seeded_db, "pool_01")
    other = finance_pool(seeded_db, "pool_02")
    receipt = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "pool_id": account.id, "occurred_on": (today - timedelta(days=3)).isoformat(),
        "direction": "IN", "category": "OTHER", "amount": "10.00",
    })
    assert receipt.status_code == 201, receipt.text
    for pool, days, statement in [(account, 0, "18.03"), (account, 1, "7.98"),
                                  (account, 2, "50.00"), (other, 0, "70.00")]:
        day = today - timedelta(days=days)
        response = seeded_client.post("/api/reconciliations", headers=headers, json={
            "pool_id": pool.id, "reconciled_on": day.isoformat(), "statement_balance": statement, "reason": "范围核对",
            "expected_system_balance": "10" if pool.id == account.id else "0",
        })
        assert response.status_code == 201, response.text
        if pool.id == account.id and days == 1:
            older = seeded_db.get(Reconciliation, response.json()["id"])
            older.created_at = datetime.combine(today - timedelta(days=31), time.min)
            seeded_db.commit()
    scope = {"pool_id": account.id, "start": today - timedelta(days=1), "end": today, "state": "open", "limit": 1}
    for offset in (0, 1, 2):
        page = seeded_client.get("/api/reconciliations/page", headers=headers, params={**scope, "offset": offset}).json()
        assert page["total"] == page["totals"]["open"] == 2
        assert Decimal(page["open_difference"]) == Decimal("10.05")
        assert [(row["count"], Decimal(row["amount"])) for row in page["aging"]] == [(1, Decimal("8.03")), (0, 0), (1, Decimal("2.02")), (0, 0)]
        assert len(page["items"]) == (1 if offset < 2 else 0)

    band = seeded_client.get("/api/reconciliations/page", headers=headers, params={**scope, "age": 2}).json()
    assert band["total"] == 1 and band["items"][0]["id"] == older.id


class TestReconciliation:
    @pytest.mark.parametrize("raw_ids", [[[1]], [0], [True], ["1"], [1.0], [2147483648]])
    def test_reconciliation_rejects_invalid_unmatched_flow_ids(
        self, seeded_db, seeded_client, headers, raw_ids
    ):
        invest = finance_pool(seeded_db, "pool_01")

        with pytest.raises(Validation, match="正整数"):
            create_reconciliation(
                seeded_db,
                pool_id=invest.id,
                reconciled_on=TODAY,
                statement_balance=Decimal("0.00"),
                unmatched_flow_ids=raw_ids,
                actor="finance",
            )

        seeded_db.add(Cashflow(
            id=1, flow_no="SR00001", pool_id=invest.id, occurred_on=TODAY,
            category="OTHER", direction="IN", amount=Decimal("100.00"),
            created_by="pytest", updated_by="pytest",
        ))
        seeded_db.flush()
        response = seeded_client.post("/api/reconciliations", headers=headers, json={
            "pool_id": invest.id, "reconciled_on": TODAY.isoformat(),
            "statement_balance": "100.00", "expected_system_balance": "100", "unmatched_flow_ids": raw_ids,
        })
        assert response.status_code == 422, response.text
        assert response.json()["code"] == "VALIDATION_ERROR"


    def test_matching_pool_balance_is_closed_on_creation(self, seeded_client, seeded_db, headers):
        pool = finance_pool(seeded_db, "pool_01")
        payload = {"pool_id": pool.id, "reconciled_on": TODAY.isoformat(), "statement_balance": "0.00", "expected_system_balance": "0"}
        saved = seeded_client.post("/api/reconciliations", headers=headers, json=payload)
        assert saved.status_code == 201, saved.text
        item = saved.json()
        assert item["account_label"] == pool.name
        assert item["status"] == "RESOLVED" and item["auto_matched"]
        assert item["resolved_at"] is None and item["resolved_by"] is None
        assert [op["operation_key"] for op in item["operation_operators"]] == ["CREATE"]
        duplicate = seeded_client.post("/api/reconciliations", headers=headers, json=payload)
        assert duplicate.status_code == 422 and "同一资金池" in duplicate.text
        assert seeded_client.post(f"/api/reconciliations/{item['id']}/resolve", headers=headers,
                                  json={"reason": "再次核销"}).status_code == 422

    def test_reconciliation_requires_reason_for_difference(self, seeded_db):
        invest = finance_pool(seeded_db, "pool_01")
        with pytest.raises(Validation, match="差异原因"):
            create_reconciliation(
                seeded_db,
                pool_id=invest.id,
                reconciled_on=TODAY,
                statement_balance=Decimal("1.00"),
                actor="finance",
            )

    def test_reconciliation_actions_persist_action_operators(self, seeded_db):
        invest = finance_pool(seeded_db, "pool_01")
        item = create_reconciliation(
            seeded_db,
            pool_id=invest.id,
            reconciled_on=TODAY,
            statement_balance=Decimal("1.00"),
            reason="待核实",
            actor="pytest",
            operator_user_ids=[1, 2],
        )
        resolve_reconciliation(
            seeded_db,
            item.id,
            actor="pytest",
            reason="已完成核对",
            operator_user_ids=[2],
        )

        rows = list_operation_operators(
            seeded_db,
            entity_type="reconciliation",
            entity_id=item.id,
        )
        assert {row.operation_key: row.operator_user_ids for row in rows} == {
            "CREATE": [1, 2],
            "RESOLVE": [2],
        }


def test_reconciliation_and_snapshots_require_finance_read_even_with_pool_access(seeded_client, seeded_db, headers):
    from app.settings.auth.session import get_current_user

    create_reconciliation(seeded_db, pool_id=1, reconciled_on=TODAY,
                          statement_balance="0", actor="pytest")
    employee = CurrentUser.build(id=6, username="employee", roles=["EMPLOYEE"], pool_ids=frozenset({1}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: employee
    try:
        for path in ("/api/reconciliations/page", "/api/balance-snapshots"):
            response = seeded_client.get(path, headers=headers, params={"pool_id": 1})
            assert response.status_code == 403, (path, response.text)
        response = seeded_client.get("/api/reconciliations/preview", headers=headers, params={"pool_id": 1, "reconciled_on": "2026-10-04"})
        assert response.status_code == 403
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)
    assert seeded_client.get("/api/reconciliations/page", headers=headers, params={"pool_id": 1}).status_code == 200


def test_reconciliation_preview_respects_pool_scope(seeded_client, seeded_db, headers):
    from app.settings.auth.session import get_current_user

    scoped = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], owner_scope="SELF", pool_ids=frozenset({1}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: scoped
    try:
        params = {"pool_id": 2, "reconciled_on": TODAY.isoformat()}
        assert seeded_client.get("/api/reconciliations/preview", headers=headers, params=params).status_code == 404
        params["pool_id"] = 1
        preview = seeded_client.get("/api/reconciliations/preview", headers=headers, params=params)
        assert preview.status_code == 200
        with seeded_db.begin_nested() as transaction:
            seeded_db.connection().exec_driver_sql("ALTER TABLE cashflow DISABLE TRIGGER daily_insert")
            raw = seeded_client.get("/api/reconciliations/preview", headers=headers, params=params)
            assert raw.status_code == 200 and raw.json() == preview.json()
            transaction.rollback()
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)


class TestReconciliationApi:
    def test_reconciliation_endpoints_snapshot_and_resolve(
        self, seeded_client, seeded_db, headers
    ):
        invest = finance_pool(seeded_db, "pool_01")
        flow = Cashflow(
            flow_no="CF-RECON-API-1",
            pool_id=invest.id,
            occurred_on=TODAY,
            category="OTHER",
            direction="IN",
            amount=Decimal("100.00"),
            created_by="pytest",
            updated_by="pytest",
        )
        seeded_db.add(flow)
        seeded_db.flush()

        created = seeded_client.post(
            "/api/reconciliations",
            json={
                "pool_id": 1,
                "reconciled_on": TODAY.isoformat(),
                "statement_balance": "90.00", "expected_system_balance": "100",
                "unmatched_flow_ids": [flow.id],
                "reason": "手续费未入账",
            },
            headers=headers,
        )
        assert created.status_code == 201, created.text
        item = created.json()
        assert item["system_balance"] == "100.00"
        assert item["difference"] == "-10.00"
        assert item["status"] == "OPEN"
        assert item["unmatched_flow_ids"] == [flow.id]
        assert item["operator"] == "admin"
        assert item["created_at"]

        listed = seeded_client.get(
            "/api/reconciliations/page",
            params={"pool_id": invest.id},
            headers=headers,
        )
        assert listed.status_code == 200, listed.text
        assert listed.json()["items"][0]["id"] == item["id"]

        resolved = seeded_client.post(
            f"/api/reconciliations/{item['id']}/resolve",
            json={"reason": "已核实银行手续费"},
            headers=headers,
        )
        assert resolved.status_code == 200, resolved.text
        assert resolved.json()["status"] == "RESOLVED"
        assert resolved.json()["registration_reason"] == "手续费未入账"
        assert resolved.json()["resolution_reason"] == "已核实银行手续费"
        assert resolved.json()["historical_reason"] is None
        # 独立构造缺少动作审计的旧记录，不动已有核销审计。
        original = seeded_db.get(Reconciliation, item["id"])
        historical = Reconciliation(pool_id=invest.id, reconciled_on=TODAY - timedelta(days=1),
                                    account_label="历史账户", system_balance=100, statement_balance=90, difference=-10,
                                    status="RESOLVED", reason="手续费未入账; 已核实银行手续费",
                                    resolved_at=original.resolved_at, resolved_by="旧登记员",
                                    created_by="历史登记", updated_by="旧登记员")
        seeded_db.add(historical)
        seeded_db.commit()
        listing = seeded_client.get("/api/reconciliations/page", headers=headers).json()["items"]
        legacy = next(entry for entry in listing if entry["id"] == historical.id)
        assert legacy["registration_reason"] is None and legacy["resolution_reason"] is None
        assert legacy["historical_reason"] == "手续费未入账; 已核实银行手续费"
        repeated = seeded_client.post(
            f"/api/reconciliations/{item['id']}/resolve", json={"reason": "重复核销"}, headers=headers
        )
        assert repeated.status_code == 422, repeated.text

    def test_balance_snapshot_endpoint(self, seeded_client, seeded_db, headers):
        """FIN-01-05：对账后可从只读端点查到当日固化余额。"""
        invest = finance_pool(seeded_db, "pool_01")
        seeded_db.add(
            Cashflow(
                flow_no="CF-SNAPSHOT-API-1",
                pool_id=invest.id,
                occurred_on=TODAY,
                category="OTHER",
                direction="IN",
                amount=Decimal("500.00"),
                created_by="pytest",
                updated_by="pytest",
            )
        )
        seeded_db.flush()
        created = seeded_client.post(
            "/api/reconciliations",
            json={
                "pool_id": invest.id,
                "reconciled_on": TODAY.isoformat(),
                "statement_balance": "500.00", "expected_system_balance": "500",
            },
            headers=headers,
        )
        assert created.status_code == 201, created.text

        snaps = seeded_client.get(
            "/api/balance-snapshots",
            params={"pool_id": invest.id},
            headers=headers,
        )
        assert snaps.status_code == 200, snaps.text
        rows = [s for s in snaps.json() if s["snapshot_on"] == TODAY.isoformat()]
        assert len(rows) == 1
        assert rows[0]["balance"] == "500.00"
        assert rows[0]["reconciliation_id"] == created.json()["id"]
        snapshot = seeded_db.scalar(select(BalanceSnapshot).where(BalanceSnapshot.reconciliation_id == created.json()["id"]))
        assert snapshot.created_by == "admin"


def test_account_adjustment_rebases_balance_without_cashflow(seeded_client, seeded_db, headers):
    pool = finance_pool(seeded_db, "pool_01")
    today = date.today().isoformat()
    def deposit(amount):
        receipt = seeded_client.post(
            "/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"pool_id": pool.id, "occurred_on": today, "direction": "IN",
                  "category": "OTHER", "amount": amount},
        )
        assert receipt.status_code == 201, receipt.text

    deposit("10000")
    payload = dict(pool_id=pool.id, reconciled_on=today, statement_balance="9950",
                   adjust_balance=True, expected_system_balance="9999", reason="实盘差额")
    stale = seeded_client.post("/api/reconciliations", headers=headers, json=payload)
    assert stale.status_code in (400, 422) and "expected_system_balance" in stale.text
    payload["expected_system_balance"] = "10000"
    response = seeded_client.post("/api/reconciliations", headers=headers, json=payload)
    assert response.status_code == 201, response.text
    item = response.json()
    assert item["adjust_balance"] and not item["auto_matched"] and item["status"] == "RESOLVED"
    assert item["difference"] == "-50.00" and item["resolved_at"]
    assert seeded_client.post("/api/reconciliations", headers=headers, json=payload).status_code >= 400
    preview = seeded_client.get("/api/reconciliations/preview", params={"pool_id": pool.id, "reconciled_on": today}, headers=headers)
    assert preview.json()["system_balance"] == "9950.00"
    assert seeded_client.get("/api/balance-snapshots", headers=headers).json()[0]["balance"] == "10000.00"
    deposit("20")
    overview = seeded_client.get("/api/finance/overview", headers=headers).json()
    assert overview["available"] == overview["total_funds"] == "9970.00"
    assert overview["period"]["adjustment"] == "-50.00" and overview["period"]["net"] == "10020.00"
    assert overview["open_count"] == 0 and overview["period"]["opening"] == "0.00"
    check = seeded_client.get("/api/reconciliations/internal-check", headers=headers)
    assert check.status_code == 200, check.text
    row = next(r for r in check.json()["items"] if r["pool_id"] == pool.id)
    assert row["matched"] and row["flow_count"] == 2 and row["outflow"] == "0.00"
    assert row["calculated_balance"] == row["system_balance"] == "9970.00"


def test_account_check_prior_adjustment_and_broken_transfer(seeded_db, seeded_client, headers):
    from app.core.tokens import build_access_token
    from app.finance.overview.balances import pool_balance
    from app.finance.transfers.transfer_create import create_transfer
    source, target = finance_pool(seeded_db, "pool_01"), finance_pool(seeded_db, "pool_02")
    create_reconciliation(seeded_db, pool_id=source.id, reconciled_on=date.today() - timedelta(days=40),
                          statement_balance="55", adjust_balance=True, expected_system_balance=Decimal(0),
                          reason="实盘", actor="pytest")
    assert pool_balance(seeded_db, source.id)["available"] == Decimal("55.00")
    create_transfer(seeded_db, source_pool_id=source.id, target_pool_id=target.id,
                    occurred_on=date.today(), amount="5", actor="pytest")
    seeded_db.commit()

    def checks():
        result = seeded_client.get("/api/reconciliations/internal-check", headers=headers)
        return {row["pool_id"]: row for row in result.json()["items"]}

    rows = checks()
    assert rows[source.id]["opening"] == "55.00" and rows[source.id]["matched"]
    assert rows[source.id]["transfer_out"] == rows[target.id]["transfer_in"] == "5.00"
    assert rows[source.id]["system_balance"] == "50.00"
    assert rows[source.id]["flow_count"] == rows[target.id]["flow_count"] == 1
    assert rows[source.id]["outflow"] == rows[target.id]["inflow"] == "0.00"
    limited = CurrentUser.build(id=99999, username="restricted", roles=["VIEWER"], pool_ids=frozenset({source.id}))
    visible = seeded_client.get("/api/reconciliations/internal-check",
                                headers={"Authorization": f"Bearer {build_access_token(limited)}"})
    assert visible.json()["items"] == [rows[source.id]]
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.pool_id == target.id))
    number = seeded_db.scalar(select(Cashflow.flow_no).where(Cashflow.pool_id == source.id))
    paired = seeded_client.get("/api/cashflows", headers=headers, params={"flow_no": number}).json()["items"][0]
    assert paired["transfer_pair_state"] == "paired"
    assert paired["transfer_peer"]["flow_no"] == flow.flow_no and paired["transfer_peer"]["amount"] == "5.00"
    # 历史已删除的第三条记录仍影响配对，不计入收支或笔数，不向受限用户泄露编号。
    extra = Cashflow(flow_no=uuid4().hex, pool_id=target.id, occurred_on=date.today() - timedelta(days=70),
                     direction="IN", amount=Decimal("5"), source_type="TRANSFER", source_id=flow.source_id,
                     deleted_at=datetime.now())
    seeded_db.add(extra)
    seeded_db.commit()
    ambiguous = checks()
    assert ambiguous[target.id] == {**rows[target.id], "matched": False, "invalid_transfer_flows": [flow.flow_no]}
    restricted = seeded_client.get("/api/reconciliations/internal-check",
                                   headers={"Authorization": f"Bearer {build_access_token(limited)}"})
    assert restricted.json()["items"] == [{**rows[source.id], "matched": False, "invalid_transfer_flows": [number]}]
    extra.source_id = "removed-unrelated"
    flow.amount = Decimal("4")
    seeded_db.commit()
    broken = checks()
    assert not broken[source.id]["matched"] and broken[target.id]["invalid_transfer_flows"] == [flow.flow_no]
    assert broken[source.id]["invalid_transfer_flows"] == [number]
    mismatch = seeded_client.get("/api/cashflows", headers=headers, params={"flow_no": number}).json()["items"][0]
    assert mismatch["transfer_pair_state"] == "ambiguous" and mismatch["transfer_pair_issue"] == "amount"
    assert mismatch["transfer_peer"] is None
    flow.source_id = "legacy-unpaired-leg"
    seeded_db.commit()
    orphan = seeded_client.get("/api/cashflows", headers=headers, params={"flow_no": number}).json()["items"][0]
    assert orphan["transfer_pair_state"] == "missing" and orphan["transfer_peer"] is None


def test_calibration_absorbs_historical_corrections_but_keeps_new_receipts(seeded_client, seeded_db, headers):
    """实盘前的补录、改额与删除只改变有效校准额，原差异与首次快照不变。"""
    from app.core.time import now_second
    from app.finance.overview.balances import pool_balance
    from app.finance.reconciliation.create import _system_balance_as_of

    pool = finance_pool(seeded_db, "pool_01")
    today = date.today()
    yesterday = today - timedelta(days=1)

    def post(day, direction, amount):
        flow = Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=day, direction=direction,
                        category="OTHER", amount=Decimal(amount))
        seeded_db.add(flow)
        seeded_db.flush()
        return flow

    original = post(today, "IN", "10000")
    item = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=today, actor="pytest",
                                 statement_balance="9950", expected_system_balance=Decimal("10000"),
                                 adjust_balance=True, reason="实盘")
    assert item.calibration_flow_ids == [original.id]
    backfill = post(yesterday, "OUT", "100")
    assert _system_balance_as_of(seeded_db, pool.id, yesterday) == Decimal("-100")
    balance = pool_balance(seeded_db, pool.id)
    assert balance["available"] == Decimal("9950") and balance["adjustment"] == Decimal("50")
    receipt = post(today, "IN", "20")
    receipt.created_at = item.created_at
    original.amount = Decimal("9990")
    backfill.amount = Decimal("125")
    seeded_db.flush()
    assert pool_balance(seeded_db, pool.id)["available"] == Decimal("9970")
    original.deleted_at = backfill.deleted_at = now_second()
    seeded_db.commit()
    overview = seeded_client.get("/api/finance/overview", headers=headers).json()
    assert overview["available"] == "9970.00" and overview["period"]["adjustment"] == "9950.00"
    assert overview["period"]["net"] == "20.00"
    checks = seeded_client.get("/api/reconciliations/internal-check", headers=headers).json()["items"]
    row = next(row for row in checks if row["pool_id"] == pool.id)
    assert row["matched"] and row["system_balance"] == "9970.00"
    assert item.difference == Decimal("-50") and item.system_balance == Decimal("10000")
    assert seeded_client.get("/api/balance-snapshots", headers=headers).json()[0]["balance"] == "10000.00"


def test_latest_calibration_keeps_opening_and_period_adjustment_separate(seeded_client, seeded_db, headers):
    """跨期多次校准时只按最近实盘续算，两期校准额按差值衔接。"""
    from app.finance.reconciliation.create import _system_balance_as_of
    from app.shared.business_period import business_period, period_start_day

    pool = finance_pool(seeded_db, "pool_01")
    today = date.today()
    start, _ = business_period(today, period_start_day(seeded_db))
    previous = start - timedelta(days=1)
    for day, expected, target in [(previous, 0, 1000), (today, 1000, 980)]:
        create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=day, actor="pytest",
                              adjust_balance=True, expected_system_balance=Decimal(expected),
                              statement_balance=target, reason="实际余额")
    seeded_db.add_all([
        Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=previous,
                 direction="OUT", category="OTHER", amount=Decimal("120")),
        Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=today,
                 direction="OUT", category="OTHER", amount=Decimal("25")),
    ])
    seeded_db.commit()
    assert _system_balance_as_of(seeded_db, pool.id, previous) == Decimal("1000")
    overview = seeded_client.get("/api/finance/overview", headers=headers).json()
    period = overview["period"]
    assert period["opening"] == "1000.00" and period["adjustment"] == "-20.00"
    assert period["outflow"] == "25.00" and overview["available"] == "955.00"
    trend = seeded_client.get("/api/finance/overview/balance-trend", headers=headers)
    assert trend.status_code == 200, trend.text
    days = trend.json()["days"]
    assert days[0]["day"] == start.isoformat()
    assert days[-1]["day"] == today.isoformat() and days[-1]["balance"] == overview["available"]
    account = next(item for item in days[-1]["accounts"] if item["pool_id"] == pool.id)
    assert account["balance"] == "955.00" and account["calibrated"] is True
    if start < today:
        prior = next(item for item in days[-2]["accounts"] if item["pool_id"] == pool.id)
        assert prior["balance"] == "1000.00" and prior["calibrated"] is False

    checks = seeded_client.get("/api/reconciliations/internal-check", headers=headers).json()["items"]
    row = next(row for row in checks if row["pool_id"] == pool.id)
    assert row["matched"] and row["opening"] == "1000.00" and row["calculated_balance"] == "955.00"


def test_correct_calibration_preserves_cutoff_snapshot_and_audit(seeded_db, seeded_client, headers):
    """更正只改实盘基准，同日后续流水保留；重复请求和旧版本不得覆盖新金额。"""
    from app.domain.foundation import AuditLog
    from app.finance.overview.balances import pool_balance

    pool = finance_pool(seeded_db, "pool_01")
    today = date.today()
    seeded_db.add(Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=today, direction="IN",
                           amount=Decimal("10000")))
    seeded_db.flush()
    item = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=today, actor="pytest",
                                 statement_balance=9950, adjust_balance=True,
                                 expected_system_balance=Decimal("10000"), reason="实盘")
    seeded_db.add(Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=today, direction="IN",
                           amount=Decimal("20")))
    seeded_db.commit()
    url = f"/api/reconciliations/{item.id}/corrections"
    data = dict(expected_correction_id=None, statement_balance="9980", reason="录入笔误")
    for invalid in [dict(reason=" "), dict(statement_balance="-1"), dict(statement_balance="9950")]:
        assert seeded_client.post(url, headers=headers, json={**data, **invalid}).status_code == 422
    result = seeded_client.post(url, headers=headers, json=data)
    assert result.status_code == 201, result.text
    record = result.json()
    assert record["statement_balance"] == "9950.00" and record["difference"] == "-50.00"
    correction = record["corrections"][0]
    assert correction["statement_balance"] == "9980.00" and correction["operator"]
    assert record["effective_balance"] == "9980.00" and record["effective_difference"] == "-20.00"
    assert pool_balance(seeded_db, pool.id)["available"] == Decimal("10000")
    stale = seeded_client.post(url, headers=headers, json={**data, "statement_balance": "0"})
    assert stale.status_code == 422 and "expected_correction_id" in stale.text
    second = seeded_client.post(url, headers=headers, json={
        **data, "statement_balance": "0", "expected_correction_id": correction["id"], "reason": "再次复核",
    })
    assert second.status_code == 201, second.text
    page = seeded_client.get("/api/reconciliations/page", headers=headers).json()
    assert page["total"] == 1 and page["items"][0]["corrections"] == second.json()["corrections"]
    assert len(second.json()["corrections"]) == 2
    overview = seeded_client.get("/api/finance/overview", headers=headers).json()
    assert overview["available"] == "20.00" and overview["period"]["net"] == "10020.00"
    assert seeded_client.get("/api/balance-snapshots", headers=headers).json()[0]["balance"] == "10000.00"
    logs = seeded_db.scalars(select(AuditLog).where(AuditLog.action == "CALIBRATION_CORRECT").order_by(AuditLog.id)).all()
    assert len(logs) == 2 and logs[0].before_json["statement_balance"] == "9950.00"
    assert logs[1].after_json["statement_balance"] == "0.00" and logs[1].reason == "再次复核"


def test_calibration_correction_scope_and_newer_calibration(seeded_db, seeded_client, headers):
    from app.core.tokens import build_access_token
    from app.finance.reconciliation.create import _system_balance_as_of

    pool = finance_pool(seeded_db, "pool_01")
    today = date.today()
    previous = today - timedelta(days=1)
    first = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=previous, actor="pytest",
                                  statement_balance=100, adjust_balance=True, expected_system_balance=Decimal(0), reason="实盘")
    create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=today, actor="pytest",
                          statement_balance=120, adjust_balance=True, expected_system_balance=Decimal(100), reason="新实盘")
    ordinary = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=previous - timedelta(days=1),
                                     actor="pytest", statement_balance=0)
    seeded_db.commit()
    data = dict(statement_balance="80", reason="更正历史实盘", expected_correction_id=None)
    url = f"/api/reconciliations/{first.id}/corrections"
    viewer = CurrentUser.build(id=99999, username="reader", roles=["VIEWER"], pool_ids=frozenset({pool.id}))
    denied = seeded_client.post(url, json=data, headers={"Authorization": f"Bearer {build_access_token(viewer)}"})
    assert denied.status_code == 403
    other = CurrentUser.build(id=99998, username="finance", roles=["FINANCE"], owner_scope="SELF",
                              pool_ids=frozenset({finance_pool(seeded_db, "pool_02").id}))
    hidden = seeded_client.post(url, json=data, headers={"Authorization": f"Bearer {build_access_token(other)}"})
    assert hidden.status_code == 404
    assert seeded_client.post(f"/api/reconciliations/{ordinary.id}/corrections", headers=headers, json=data).status_code == 422
    assert seeded_client.post(url, headers=headers, json=data).status_code == 201
    assert _system_balance_as_of(seeded_db, pool.id, previous) == Decimal("80")
    assert _system_balance_as_of(seeded_db, pool.id, today) == Decimal("120")


def test_convert_open_difference_preserves_later_cashflows_and_snapshot(seeded_db, seeded_client, headers):
    """转校准只处理原登记时点，预览过期、重复提交不得二次改变余额。"""
    from app.domain.foundation import AuditLog

    pool = finance_pool(seeded_db, "pool_01")
    today = date.today()
    def receipt(amount):
        seeded_db.add(Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=today,
                               direction="IN", amount=Decimal(amount)))
        seeded_db.commit()

    receipt("10000")
    record = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=today, actor="pytest",
                                   statement_balance=9950, reason="实盘少50")
    receipt("20")
    url = f"/api/reconciliations/{record.id}"
    preview = seeded_client.get(url + "/calibration-preview", headers=headers)
    assert preview.status_code == 200, preview.text
    assert preview.json() == {"current_balance": "10020.00", "projected_balance": "9970.00",
                              "statement_balance": "9950.00"}
    receipt("0.01")
    stale = seeded_client.post(url + "/calibrate", headers=headers, json=preview.json())
    assert stale.status_code == 422 and "calibration_preview" in stale.text
    fresh = seeded_client.get(url + "/calibration-preview", headers=headers).json()
    result = seeded_client.post(url + "/calibrate", headers=headers, json=fresh)
    assert result.status_code == 200, result.text
    row = result.json()
    assert row["adjust_balance"] and row["status"] == "RESOLVED" and row["reason"] == "实盘少50"
    assert row["difference"] == "-50.00" and row["system_balance"] == "10000.00"
    assert {op["operation_key"] for op in row["operation_operators"]} == {"CREATE", "CALIBRATE"}
    assert seeded_client.post(url + "/calibrate", headers=headers, json=fresh).status_code == 422
    assert seeded_client.post(url + "/resolve", headers=headers, json={"reason": "重复"}).status_code == 422
    assert seeded_client.get("/api/reconciliations/page", headers=headers).json()["total"] == 1
    snapshots = seeded_client.get("/api/balance-snapshots", headers=headers).json()
    assert len(snapshots) == 1 and snapshots[0]["balance"] == "10000.00"
    overview = seeded_client.get("/api/finance/overview", headers=headers).json()
    assert overview["available"] == "9970.01" and overview["open_count"] == 0
    assert overview["period"]["net"] == "10020.01" and overview["period"]["adjustment"] == "-50.00"
    log = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "RECONCILIATION_RESOLVE"))
    assert log.after_json["operation"] == "CALIBRATE" and log.after_json["balance"] == "9970.01"
    assert seeded_client.post(url + "/corrections", headers=headers, json={
        "statement_balance": "9980", "expected_correction_id": None, "reason": "复核",
    }).status_code == 201
    assert seeded_client.get("/api/finance/overview", headers=headers).json()["available"] == "10000.01"


def test_convert_difference_rechecks_scope_status_and_later_calibrations(seeded_db, seeded_client, headers):
    from app.core.tokens import build_access_token

    pool = finance_pool(seeded_db, "pool_01")
    today = date.today()
    old = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=today - timedelta(days=1),
                                statement_balance=50, reason="盘点", actor="pytest")
    seeded_db.commit()
    url = f"/api/reconciliations/{old.id}"
    preview = seeded_client.get(url + "/calibration-preview", headers=headers).json()
    for role, scope, status in [("VIEWER", pool.id, 403), ("FINANCE", finance_pool(seeded_db, "pool_02").id, 404)]:
        user = CurrentUser.build(id=99999, username="restricted", roles=[role], owner_scope="SELF", pool_ids=frozenset({scope}))
        auth = {"Authorization": f"Bearer {build_access_token(user)}"}
        assert seeded_client.get(url + "/calibration-preview", headers=auth).status_code == status
        assert seeded_client.post(url + "/calibrate", headers=auth, json=preview).status_code == status
    create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=today, actor="pytest",
                          statement_balance=100, reason="实盘", adjust_balance=True, expected_system_balance=Decimal(0))
    seeded_db.commit()
    assert seeded_client.post(url + "/calibrate", headers=headers, json=preview).status_code == 422
    assert seeded_client.post(url + "/resolve", headers=headers, json={"reason": "已核查"}).status_code == 200
    assert seeded_client.get(url + "/calibration-preview", headers=headers).status_code == 422
    assert seeded_client.get("/api/finance/overview", headers=headers).json()["available"] == "100.00"


def test_convert_legacy_difference_requires_reproducible_registration_scope(seeded_client, seeded_db, headers):
    """旧记录只有在能复原当日登记范围时才能转校准，后续收款照常计入。"""
    from datetime import datetime

    pool = finance_pool(seeded_db, "pool_01")
    day = date.today() - timedelta(days=2)
    stamp = datetime.combine(day, datetime.min.time()) + timedelta(hours=12)
    receipt = Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=day, direction="IN",
                       amount=Decimal("300"), created_at=stamp)
    seeded_db.add(receipt)
    seeded_db.flush()
    old = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=day, actor="pytest",
                                statement_balance=250, reason="实盘")
    old.created_at = stamp
    seeded_db.add(Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=day, direction="IN",
                           amount=Decimal("40"), created_at=stamp + timedelta(seconds=2)))
    seeded_db.commit()
    url = f"/api/reconciliations/{old.id}"
    ambiguous = seeded_client.get(url + "/calibration-preview", headers=headers)
    assert ambiguous.status_code == 422 and "同秒" in ambiguous.text
    receipt.created_at = stamp - timedelta(seconds=1)
    seeded_db.commit()
    preview = seeded_client.get(url + "/calibration-preview", headers=headers).json()
    assert preview["projected_balance"] == "290.00" and preview["current_balance"] == "340.00"
    assert seeded_client.post(url + "/calibrate", headers=headers, json=preview).status_code == 200
    assert seeded_client.get("/api/finance/overview", headers=headers).json()["available"] == "290.00"


def test_converting_already_balanced_difference_cannot_create_adjustment(seeded_client, seeded_db, headers):
    """补录历史流水后原差异已消除，只允许核销。"""
    pool = finance_pool(seeded_db, "pool_01")
    today = date.today()
    item = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=today, actor="pytest",
                                 statement_balance=100, reason="待补录")
    seeded_db.add(Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=today - timedelta(days=1),
                           direction="IN", amount=Decimal("100")))
    seeded_db.commit()
    url = f"/api/reconciliations/{item.id}"
    preview = seeded_client.get(url + "/calibration-preview", headers=headers).json()
    assert preview["current_balance"] == preview["projected_balance"] == "100.00"
    response = seeded_client.post(url + "/calibrate", headers=headers, json=preview)
    assert response.status_code == 422 and "无需校准" in response.text
    assert seeded_client.post(url + "/resolve", headers=headers, json={"reason": "已补录"}).status_code == 200
    assert seeded_client.get("/api/finance/overview", headers=headers).json()["available"] == "100.00"


@pytest.mark.parametrize("convert", [False, True])
def test_calibration_pool_move_preserves_cutoff_and_later_income(seeded_client, seeded_db, headers, convert):
    """校准前的旧收入换账户不增加可用余额，校准后新收款换账户仍应累加。"""
    today = date.today()
    a, b = (finance_pool(seeded_db, code).id for code in ("pool_01", "pool_02"))
    data = dict(pool_id=a, occurred_on=today.isoformat(), ledger_type="STUDIO", direction="IN",
                category="货款", accounting_attribute="SELF_REVENUE")

    def register(amount):
        result = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={**data, "amount": amount})
        assert result.status_code == 201, result.text
        return result.json()

    def move(flow, target):
        result = seeded_client.put(f"/api/cashflows/{flow['id']}", headers=headers,
                                   json={**data, "pool_id": target, "amount": flow["amount"],
                                         "expected_revision": flow["revision"]})
        assert result.status_code == 200, result.text
        return result.json()

    old = register("50")
    create_reconciliation(seeded_db, pool_id=a, reconciled_on=today, actor="pytest", statement_balance=100,
                          adjust_balance=True, expected_system_balance=Decimal("50"), reason="实盘")
    target = create_reconciliation(seeded_db, pool_id=b, reconciled_on=today, actor="pytest", statement_balance=100,
                                   adjust_balance=not convert, expected_system_balance=Decimal("0"), reason="实盘")
    seeded_db.commit()
    later = register("20")
    moved = move(old, b)
    if convert:
        url = f"/api/reconciliations/{target.id}"
        preview = seeded_client.get(url + "/calibration-preview", headers=headers).json()
        assert preview["projected_balance"] == "100.00"
        assert seeded_client.post(url + "/calibrate", headers=headers, json=preview).status_code == 200
    for flow, destination in [(later, b), (moved, a)]:
        check = seeded_client.get("/api/reconciliations/internal-check", headers=headers).json()["items"]
        assert all(row["matched"] for row in check)
        assert seeded_client.get("/api/finance/overview", headers=headers).json()["available"] == "220.00"
        move(flow, destination)
    assert seeded_client.get("/api/finance/overview", headers=headers).json()["available"] == "220.00"
    assert target.system_balance == 0 and target.difference == 100
    assert seeded_db.scalar(select(BalanceSnapshot.balance).where(BalanceSnapshot.reconciliation_id == target.id)) == 0


@pytest.mark.parametrize("convert", [False, True])
def test_order_date_shift_onto_calibration_day_keeps_counted_expense(seeded_db, convert):
    """昨日订单支出移至实盘当天仍被覆盖，同日新收款和原实盘快照保留。"""
    from app.business.orders.editing.mutations import update_order
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.overview.balances import pool_balance
    from app.finance.reconciliation.calibrate import calibration_preview, convert_to_calibration
    from app.finance.reconciliation.reconciliation_schemas import CalibrationConfirm

    today = date.today()
    yesterday = today - timedelta(days=1)
    pool = finance_pool(seeded_db, "pool_01")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=yesterday, actor="pytest")
    create_cashflow(seeded_db, pool_id=pool.id, order_id=order.id, amount="50", occurred_on=yesterday,
                    direction="OUT", category="OTHER", actor="pytest")
    seeded_db.flush()
    item = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=today, actor="pytest",
                                 statement_balance="100", expected_system_balance=Decimal("-50"),
                                 adjust_balance=not convert, reason="实盘")
    original = list(item.calibration_flow_ids)
    update_order(seeded_db, order.id, trade_date=today, actor="pytest")
    receipt = Cashflow(flow_no=uuid4().hex, pool_id=pool.id, occurred_on=today, direction="IN",
                       category="OTHER", amount=Decimal("20"), created_at=item.created_at)
    seeded_db.add(receipt)
    seeded_db.flush()
    if convert:
        user = CurrentUser(id=1, username="pytest", pool_ids=frozenset({pool.id}))
        preview = calibration_preview(seeded_db, item.id, user=user)
        assert preview.projected_balance == 120
        convert_to_calibration(seeded_db, item.id, CalibrationConfirm(**preview.model_dump()), user=user, actor="pytest")
    assert pool_balance(seeded_db, pool.id)["available"] == 120
    update_order(seeded_db, order.id, trade_date=yesterday, actor="pytest")
    assert pool_balance(seeded_db, pool.id)["available"] == 120
    assert item.calibration_flow_ids == original and item.difference == 150


def test_ordinary_reconciliation_requires_current_preview(seeded_client, headers, seeded_db):
    """普通对账差异反向时拒绝旧实盘，重新核实后才保存。"""
    from app.finance.cashflow.writes.create import create_cashflow

    scope = {"pool_id": 1, "reconciled_on": TODAY.isoformat()}
    for direction, amount in (("IN", "100"), ("OUT", "20")):
        create_cashflow(seeded_db, pool_id=1, occurred_on=TODAY, direction=direction,
                        category="OTHER", amount=amount, actor="pytest")
    data = {**scope, "statement_balance": "90", "reason": "实盘少10元"}
    for extra in ({"expected_system_balance": "100"}, {}):
        rejected = seeded_client.post("/api/reconciliations", headers=headers, json={**data, **extra})
        assert rejected.status_code == 422 and "expected_system_balance" in rejected.text
        assert seeded_db.scalar(select(Reconciliation.id)) is None
        assert seeded_db.scalar(select(BalanceSnapshot.id)) is None
    saved = seeded_client.post("/api/reconciliations", headers=headers, json={
        **data, "expected_system_balance": "80", "statement_balance": "70",
    })
    assert saved.status_code == 201, saved.text
    assert Decimal(saved.json()["difference"]) == -10


def test_internal_check_uses_report_snapshot(app, v1_engine):
    """独立流水聚合在同一业务快照中执行，事务结束后连接恢复原 JIT 设置。"""
    from fastapi.testclient import TestClient
    from sqlalchemy import event
    from sqlalchemy.orm import Session

    from app.core.database import get_db
    from app.settings.auth.session import get_current_user

    states = []

    def inspect_check(conn, cursor, statement, parameters, context, executemany):
        if "check_transfers" in statement:
            states.append((conn.get_isolation_level(), conn.exec_driver_sql("SHOW jit").scalar_one()))

    with v1_engine.connect() as connection:
        original = connection.exec_driver_sql("SHOW jit").scalar_one()
        connection.rollback()
        event.listen(connection, "before_cursor_execute", inspect_check)

        def session():
            with Session(connection) as db:
                yield db

        previous = app.dependency_overrides.copy()
        app.dependency_overrides[get_db] = session
        app.dependency_overrides[get_current_user] = lambda: CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
        try:
            with TestClient(app) as client:
                response = client.get("/api/reconciliations/internal-check")
            assert response.status_code == 200, response.text
            assert states == [("REPEATABLE READ", "off")]
            assert connection.exec_driver_sql("SHOW jit").scalar_one() == original
        finally:
            event.remove(connection, "before_cursor_execute", inspect_check)
            app.dependency_overrides.clear()
            app.dependency_overrides.update(previous)


def test_check_days_refresh_correction_and_independent_drift(seeded_db):
    """历史改日、更正、删除及后台回滚均按原流水对账，余额侧偏差不能被抵消。"""
    from sqlalchemy import text
    from app.finance.overview.daily_rollup import refresh_check_days
    from app.finance.reconciliation.internal_check import internal_check

    db = seeded_db
    pool = finance_pool(db, "pool_01")
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    today = date.today()
    flow = Cashflow(pool_id=pool.id, flow_no="CHECK_DAY_TEST", occurred_on=today - timedelta(days=70),
                    amount=Decimal("32.15"), category="OTHER", direction="IN", created_by="test", updated_by="test")
    db.add(flow)

    def check(amount, count):
        db.flush()
        row = next(item for item in internal_check(db, user).items if item.pool_id == pool.id)
        assert row.matched and row.calculated_balance == Decimal(amount) and row.flow_count == count

    check("32.15", 0)
    assert refresh_check_days(db.connection()) > 0
    check("32.15", 0)
    flow.occurred_on = today
    flow.amount = Decimal("10.05")
    check("10.05", 1)
    with db.begin_nested() as tx:
        assert refresh_check_days(db.connection()) > 0
        check("10.05", 1)
        tx.rollback()
    check("10.05", 1)
    assert refresh_check_days(db.connection()) > 0
    with db.begin_nested() as tx:
        db.execute(text("UPDATE account_daily_parts SET amount=amount+0.07 WHERE pool_id=:pool AND day=:day"),
                   {"pool": pool.id, "day": today})
        row = next(item for item in internal_check(db, user).items if item.pool_id == pool.id)
        assert not row.matched and row.difference == Decimal("-0.07")
        tx.rollback()
    db.delete(flow)
    check("0", 0)
    assert refresh_check_days(db.connection()) > 0
    check("0", 0)


def test_internal_check_large_backlog_matches_refreshed_days(seeded_db):
    """按可见账户和日期去重，集中更正时独立聚合与刷新后的金额、笔数一致。"""
    from app.finance.overview.daily_rollup import refresh_check_days
    from app.finance.reconciliation.check_days import large_backlog
    from app.finance.reconciliation.internal_check import internal_check

    db = seeded_db
    pool = finance_pool(db, "pool_01")
    user = CurrentUser.build(id=1, username="viewer", roles=["VIEWER"], pool_ids=frozenset({pool.id}))
    today = date.today()
    while refresh_check_days(db.connection()):
        pass
    for i in range(10):
        db.add(Cashflow(pool_id=pool.id, flow_no=f"BATCH_{i}", occurred_on=today - timedelta(days=max(i-1, 0)),
                        amount=Decimal("0.17"), category="OTHER", direction="IN", created_by="test", updated_by="test"))
        db.flush()
        assert large_backlog(db, [pool.id], today) == (i == 9)
    assert not large_backlog(db, [], today)
    before = internal_check(db, user)
    assert len(before.items) == 1
    assert before.items[0].matched and before.items[0].calculated_balance == Decimal("1.70")
    assert refresh_check_days(db.connection())
    assert not large_backlog(db, [pool.id], today)
    assert internal_check(db, user) == before
