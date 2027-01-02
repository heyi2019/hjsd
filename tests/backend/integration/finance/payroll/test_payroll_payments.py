"""PAYROLL-02 工资发放与流水。"""
from datetime import date
from decimal import Decimal
from uuid import uuid4
from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation.write import set_allocations
from app.finance.payroll.batches import calculate_batch
from app.finance.payroll.reading import period_commissions
from integration.shared.query_counts import count_selects
from integration.finance.payroll.payroll_fixtures import _confirm_group, _confirm_salary


def test_previous_salary_can_be_manually_recorded_after_newer_month(seeded_client, headers):
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    for month, amount in [("2026-11-16", "100"), ("2026-09-16", "200")]:
        added = seeded_client.post(f"/api/payroll/periods/{month}/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
        _confirm_group(seeded_client, headers, month, "2026-12-15" if month == "2026-11-16" else "2026-10-15")
        paid = seeded_client.post(f"/api/payroll/periods/{month}/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": f"historic-{month}"},
                                  json={"expected_revision": seeded_client.get(f'/api/payroll/periods/{month}/employees/1', headers=headers).json()["revision"],
                                        "pool_id": 1, "occurred_on": "2026-12-16", "amount": amount})
        assert paid.status_code == 201, paid.text


def test_historical_period_salary_is_manual_and_posts_account_expense(seeded_client, seeded_db, headers):
    from app.domain.trade_models.cashflow import Cashflow
    from sqlalchemy import func, select
    day = date(2026, 9, 20)
    account = create_account(seeded_db, game_account="payroll-historical-period", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                         actor="pytest", account_id=account.id)
    for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                   actor="pytest", pool_id=1)
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "70"},
                                               {"user_id": None, "role": "OWNER", "allocation_rate": "30"}], actor="pytest")
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "历史工资", "kind": "BONUS"}).json()
    before = seeded_db.scalar(select(func.count(Cashflow.id)))
    item = seeded_client.post("/api/payroll/periods/2026-09-16/employees/1/items",
                              headers={**headers, "Idempotency-Key": "historical-period-item"},
                              json={"project_id": project["id"], "amount": "100"})
    assert item.status_code == 201, item.text
    assert seeded_db.scalar(select(func.count(Cashflow.id))) == before
    view = seeded_client.get("/api/payroll/periods/2026-09-16", headers=headers).json()
    assert view["summary"]["is_historical"] is True
    employee = next(row for row in view["items"] if row["user_id"] == 1)
    assert Decimal(employee["profit"]) == 0 and Decimal(employee["payable"]) == 100
    _confirm_group(seeded_client, headers, "2026-09-16", "2026-10-15")
    paid = seeded_client.post("/api/payroll/periods/2026-09-16/employees/1/payments",
                              headers={**headers, "Idempotency-Key": "historical-period-payment"},
                              json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-09-16/employees/1', headers=headers).json()["revision"],
                                    "pool_id": 1, "occurred_on": "2026-10-16", "amount": "100"})
    assert paid.status_code == 201, paid.text
    flow = seeded_db.get(Cashflow, paid.json()["cashflow_id"])
    assert flow.pool_id == 1 and flow.direction == "OUT" and Decimal(flow.amount) == 100

    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user
    scope = {"finance.read", "payroll.read"}
    viewer = CurrentUser(id=9300, username="personal", roles=(), permissions=frozenset(scope), owner_scope="ALL")
    url = "/api/payroll/periods/2026-09-16"
    overrides = seeded_client.app.dependency_overrides
    overrides[get_current_user] = lambda: viewer
    try:
        assert seeded_client.get(url).json()["items"] == []
        assert seeded_client.get(url + "/employees/1").status_code == 404
        from dataclasses import replace
        viewer = replace(viewer, permissions=frozenset(scope | {"payroll.read.all"}))
        other = seeded_client.get(url + "/employees/1").json()
        assert other["payments"] == [] and Decimal(other["paid"]) == 100
        viewer = replace(viewer, pool_ids=frozenset({1}))
        assert seeded_client.get(url + "/employees/1").json()["payments"][0]["pool_id"] == 1
    finally:
        overrides.pop(get_current_user)


def test_salary_deduction_posts_income_and_payment_flows_cannot_be_voided(seeded_client, seeded_db, headers, monkeypatch, tmp_path):
    from app.domain.trade_models.form_config import OrderFormField
    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    seeded_db.add(OrderFormField(order_type_code="FUNDPAYROLL", field_key="proof_images", label="发放凭证",
                                 field_type="TEXT", section="FINANCE", required=True, is_custom=False))
    seeded_db.commit()
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    for name, kind, amount in [("工资", "BONUS", "1000"), ("扣款", "DEDUCTION", "100")]:
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": name, "kind": kind}).json()
        added = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    url = "/api/payroll/periods/2026-11-16/employees/1/payments"
    data = {"pool_id": 1, "occurred_on": "2026-12-16", "amount": "900"}
    data["expected_revision"] = seeded_client.get(url.removesuffix("/payments"), headers=headers).json()["revision"]
    missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": "missing-proof"}, json=data)
    assert missing.status_code == 422 and "发放凭证" in missing.text
    png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    paid = seeded_client.post(url, headers={**headers, "Idempotency-Key": "deduction-income"},
                              json={**data, "proof_images": [png]})
    assert paid.status_code == 201, paid.text
    monthly = seeded_client.get("/api/reports/monthly-pnl", headers=headers,
                                params={"from": "2026-12-15", "to": "2026-12-15"}).json()["total"]
    assert Decimal(monthly["studio_expense"]) == 0
    assert Decimal(monthly["studio_other_income"]) == 0
    assert Decimal(monthly["operating_profit"]) == 0
    assert Decimal(monthly["recognized_expense"]) == Decimal(monthly["recognized_income"]) == Decimal(monthly["net_profit"]) == 0
    flows = list(seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "PAYROLL")))
    for flow in flows:
        files = seeded_client.get("/api/attachments", headers=headers, params={
            "entity_type": "cashflow", "entity_id": flow.flow_no,
        }).json()["items"]
        assert len(files) == (1 if flow.direction == "OUT" else 0)
    with count_selects(seeded_db) as queries:
        ledger = seeded_client.get("/api/cashflows", headers=headers).json()["items"]
    payroll_rows = {row["flow_no"]: row for row in ledger if row["entry_source"] == "PAYROLL"}
    assert set(payroll_rows) == {flow.flow_no for flow in flows}
    assert all(row["payroll_user_id"] == 1 and row["payroll_month"] == "2026-11" for row in payroll_rows.values())
    assert sum(n for (sql, _), n in queries.items() if "FROM payroll_payments" in sql) == 1
    # 和内部划转按同一顺序分配出、入流水号，避免两个事务各持一条编号序列。
    assert [flow.direction for flow in sorted(flows, key=lambda x: x.id)] == ["OUT", "IN"]
    assert sorted((flow.direction, Decimal(flow.amount)) for flow in flows) == [("IN", Decimal("100")), ("OUT", Decimal("1000"))]
    detail = seeded_client.get("/api/payroll/periods/2026-11-16/employees/1", headers=headers).json()
    payment = detail["payments"][0]
    assert payment["deduction_flow_no"] == next(f.flow_no for f in flows if f.direction == "IN")
    assert Decimal(payment["gross_amount"]) == 1000
    assert Decimal(payment["deduction_amount"]) == 100
    from app.domain.foundation import AuditLog
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "PAYROLL_PAYMENT"))
    assert audit.after_json["deduction_flow_no"] == payment["deduction_flow_no"]
    voided = seeded_client.post(f"/api/payroll/payments/{paid.json()['id']}/void", headers=headers,
                                json={"reversed_on": "2026-12-01", "reason": "误登记"})
    assert voided.status_code == 404
    flows = list(seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "PAYROLL")))
    assert len(flows) == 2


def test_payroll_writes_share_one_calendar_and_keep_employee_revisions(seeded_db):
    """工资登记、结算和首发各读取一次日历，使用全员摘要版本核对指定员工。"""
    from app.core.security import CurrentUser
    from app.domain.payroll import PayrollProject
    from app.finance.payroll.reading import payroll_overview
    from app.finance.payroll.items import add_item
    from app.finance.payroll.disbursement import pay

    month = "2026-12-16"
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    bonus, deduction = [PayrollProject(name=kind, kind=kind, created_by="pytest", updated_by="pytest")
                        for kind in ("BONUS", "DEDUCTION")]
    seeded_db.add_all([bonus, deduction])
    seeded_db.flush()
    counts = []
    for uid, project, amount in [(1, bonus, "25"), (2, deduction, "3"), (1, deduction, "5")]:
        with count_selects(seeded_db) as queries:
            add_item(seeded_db, month=month, user_id=uid, project_id=project.id, amount=Decimal(amount),
                     note=None, actor="pytest")
        counts.append(sum(n for (sql, _), n in queries.items() if "payroll_period_policies" in sql))
    start, end = date.fromisoformat(month), date(2026, 12, 31)
    preview = calculate_batch(seeded_db, start, end)
    with count_selects(seeded_db) as queries:
        batch = calculate_batch(seeded_db, start, end, actor="pytest", revision=preview["revision"])
    assert next(row for row in batch["items"] if row["user_id"] == 2)["next_carry"] == "3.00"
    counts.append(sum(n for (sql, _), n in queries.items() if "payroll_period_policies" in sql))
    summary = payroll_overview(seeded_db, month, summary_only=True)
    revisions = {row["user_id"]: row["revision"] for row in summary["items"]}
    with count_selects(seeded_db) as queries:
        payment = pay(seeded_db, month=month, user_id=1, amount=Decimal("20"), pool_id=1,
                      occurred_on=date(2027, 1, 1), actor="pytest", user=user, note=None, expected_revision=revisions[1])
    assert payment["remaining"] == "0.00"
    counts.append(sum(n for (sql, _), n in queries.items() if "payroll_period_policies" in sql))
    assert counts == [1, 1, 1, 1, 1]


def test_locked_salary_payment_batches_deductions_and_reuses_order_snapshot(seeded_db):
    """续发只读已锁快照和实发合计，历史付款增加时不逐笔回查，累计扣款精确到分。"""
    from sqlalchemy import select
    from app.core.security import CurrentUser
    from app.domain.payroll import PayrollProject
    from app.domain.trade_models.cashflow import Cashflow
    from app.finance.payroll.items import add_item
    from app.finance.payroll.disbursement import pay

    day = date(2026, 11, 17)
    month = "2026-11-16"
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    order = create_order(seeded_db, order_type="TH", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "100"), ("SELL", "200")]:
        post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest")
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    project = PayrollProject(name="扣款", kind="DEDUCTION", created_by="pytest", updated_by="pytest")
    seeded_db.add(project)
    seeded_db.flush()
    add_item(seeded_db, month=month, user_id=1, project_id=project.id, amount=Decimal("10"), note=None, actor="pytest")
    _confirm_salary(seeded_db, month, date(2026, 12, 15))
    counts = []
    for index in range(5):
        with count_selects(seeded_db) as reads:
            row, = period_commissions(seeded_db, month, employee_id=1, viewer=user)["items"]
        if index:
            assert not any("order_events" in sql or "order_profit_allocations" in sql for sql, _ in reads)
            assert row["orders"][0]["direction"] == "PROFIT"
            assert row["revision"] == period_commissions(seeded_db, month)["items"][0]["revision"]
        seeded_db.expunge_all()
        with count_selects(seeded_db) as queries:
            result = pay(seeded_db, month=month, user_id=1, pool_id=1, occurred_on=date(2026, 12, 16), amount=Decimal("10"),
                         actor="pytest", user=user, note=None, expected_revision=row["revision"])
        if index:
            counts.append(sum(n for (sql, _), n in queries.items() if "FROM payroll_payments" in sql or "FROM cashflow " in sql))
    assert result["remaining"] == "0.00"
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "PAYROLL")).all()
    assert sum(f.amount for f in flows if f.direction == "IN") == Decimal("10.00")
    assert sum(f.amount for f in flows if f.direction == "OUT") == Decimal("60.00")
    assert counts == [1, 1, 1, 1]
    assert not any("order_events" in sql or "order_profit_allocations" in sql for sql, _ in queries)


def test_locked_payroll_payment_counts_historical_refund_only_voucher(seeded_db):
    """旧工资只有扣款退回凭证时，后续实发按已退净额补足差额。"""
    from sqlalchemy import select
    from app.core.security import CurrentUser
    from app.domain.payroll import PayrollProject, PayrollStatement
    from app.domain.trade_models.cashflow import Cashflow
    from app.finance.payroll.items import add_item
    from app.finance.payroll.disbursement import pay

    month = "2026-10-16"
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    project = PayrollProject(name="工资", kind="BONUS", created_by="pytest", updated_by="pytest")
    seeded_db.add(project)
    seeded_db.flush()
    add_item(seeded_db, month=month, user_id=1, project_id=project.id, amount=Decimal("100"), note=None, actor="pytest")
    request = dict(month=month, user_id=1, pool_id=1, occurred_on=date(2026, 11, 17), actor="pytest", user=user, note=None)
    import pytest
    from app.core.errors import Validation

    with pytest.raises(Validation, match="先统一核算"):
        pay(seeded_db, **request, amount=Decimal("10"), expected_revision="0" * 64)
    assert not seeded_db.scalar(select(PayrollStatement.locked_at))
    _confirm_salary(seeded_db, month, date(2026, 11, 15))
    from app.finance.payroll.reading import period_commissions
    revision = period_commissions(seeded_db, month)["items"][0]["revision"]
    first = pay(seeded_db, **request, amount=Decimal("10"), expected_revision=revision)
    statement = seeded_db.scalar(select(PayrollStatement).where(PayrollStatement.user_id == 1))
    statement.snapshot = {**statement.snapshot, "deduction_adjustment": "20.00"}
    seeded_db.get(Cashflow, first["cashflow_id"]).category = "工资扣款退回"
    seeded_db.flush()
    row, = period_commissions(seeded_db, month)["items"]
    assert row["payments"][0]["deduction_amount"] == "-10.00"
    assert pay(seeded_db, **request, amount=Decimal("50"), expected_revision=row["revision"])["remaining"] == "40.00"
    row, = period_commissions(seeded_db, month)["items"]
    second = row["payments"][1]
    assert (second["gross_amount"], second["deduction_amount"]) == ("48.00", "-2.00")


def test_split_salary_prorates_deduction_with_exact_final_total(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    for name, kind, amount in [("工资", "BONUS", "1000"), ("扣款", "DEDUCTION", "100")]:
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": name, "kind": kind}).json()
        seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                           json={"project_id": project["id"], "amount": amount})
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    for index in range(2):
        paid = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": f"deduction-split-{index}"},
                                  json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-11-16/employees/1', headers=headers).json()["revision"],
                                        "pool_id": 1, "occurred_on": "2026-12-16", "amount": "450"})
        assert paid.status_code == 201, paid.text
    flows = list(seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "PAYROLL")))
    assert sorted((flow.direction, Decimal(flow.amount)) for flow in flows) == [
        ("IN", Decimal("50")), ("IN", Decimal("50")), ("OUT", Decimal("500")), ("OUT", Decimal("500"))]


def test_salary_operating_period_keeps_actual_cashflow_dates(seeded_client, seeded_db, headers):
    from app.domain.trade_models.cashflow import Cashflow
    from app.operations.reports.monthly_details import monthly_details
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    base = "/api/payroll/periods/2026-11-16/employees/1"
    for kind, amount in (("BONUS", "1000"), ("DEDUCTION", "100")):
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": kind, "kind": kind}).json()
        added = seeded_client.post(base + "/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    for paid_on in (date(2026, 12, 17), date(2026, 12, 16)):
        paid = seeded_client.post(base + "/payments", headers={**headers, "Idempotency-Key": str(uuid4())},
                                  json={"expected_revision": seeded_client.get(base, headers=headers).json()["revision"],
                                        "pool_id": 1, "occurred_on": paid_on.isoformat(), "amount": "450"})
        assert paid.status_code == 201, paid.text
        assert seeded_db.get(Cashflow, paid.json()["cashflow_id"]).occurred_on == paid_on
        actual = monthly_pnl_report(seeded_db, from_date=paid_on, to_date=paid_on)["total"]
        assert actual["net_profit"] == 0
        assert actual["operating_profit"] == 0
        assert not monthly_details(seeded_db, "studio_expense", paid_on, paid_on, None)
    start, end = date(2026, 11, 16), date(2026, 12, 15)
    period = monthly_pnl_report(seeded_db, from_date=start, to_date=end)
    assert period["total"]["operating_profit"] == -900
    assert period["total"]["net_profit"] == -900
    assert [row["operating_profit"] for row in period["items"]] == [-900]
    for metric, amount in (("studio_expense", 900), ("studio_other_income", 0)):
        rows = monthly_details(seeded_db, metric, start, end, None)
        assert [(row["day"], row["amount"]) for row in rows] == ([(start, amount)] if amount else [])
        assert period["total"][metric] == amount


def test_repay_with_historical_voids_does_not_create_deduction_refund(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.payroll import PayrollPayment
    from app.core.time import now_second
    from app.shared.numbering import allocate_flow_no
    for name, kind, amount in [("工资", "BONUS", "0.06"), ("扣款", "DEDUCTION", "0.01")]:
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": name, "kind": kind}).json()
        added = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/items",
                                   headers={**headers, "Idempotency-Key": f"rounding-{kind}"},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
    _confirm_group(seeded_client, headers, "2026-10-16", "2026-11-15")
    ids = []
    for index in range(5):
        paid = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": f"rounding-pay-{index}"},
                                  json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-10-16/employees/1', headers=headers).json()["revision"],
                                        "pool_id": 1, "occurred_on": "2026-12-01", "amount": "0.01"})
        assert paid.status_code == 201, paid.text
        ids.append(paid.json()["id"])
    for index in (0, 1, 3, 4):
        payment = seeded_db.get(PayrollPayment, ids[index])
        for flow_id in (payment.cashflow_id, payment.deduction_cashflow_id):
            if flow_id is None:
                continue
            original = seeded_db.get(Cashflow, flow_id)
            direction = "IN" if original.direction == "OUT" else "OUT"
            seeded_db.add(Cashflow(flow_no=allocate_flow_no(seeded_db, direction), pool_id=original.pool_id,
                                   occurred_on=date(2026, 12, 1), ledger_type="STUDIO", accounting_attribute="REVERSAL",
                                   category="REVERSAL", direction=direction, amount=original.amount,
                                   source_type="REVERSAL", source_id=original.flow_no, entry_source="PAYROLL",
                                   created_by="pytest", updated_by="pytest"))
        payment.voided_at = now_second()
    seeded_db.flush()
    paid = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/payments",
                              headers={**headers, "Idempotency-Key": "rounding-repay"},
                              json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-10-16/employees/1', headers=headers).json()["revision"],
                                    "pool_id": 1, "occurred_on": "2026-12-01", "amount": "0.01"})
    assert paid.status_code == 201, paid.text
    flow = seeded_db.get(Cashflow, paid.json()["cashflow_id"])
    assert flow.direction == "OUT" and flow.category == "工资" and flow.amount == Decimal("0.01")
    assert not seeded_db.scalar(select(Cashflow.id).where(Cashflow.category == "工资扣款退回"))
    for index in range(3):
        result = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/payments",
                                    headers={**headers, "Idempotency-Key": f"rounding-final-{index}"},
                                    json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-10-16/employees/1', headers=headers).json()["revision"],
                                          "pool_id": 1, "occurred_on": "2026-12-01", "amount": "0.01"})
        assert result.status_code == 201, result.text
    from app.finance.cashflow.reads.studio_reporting import studio_totals_by_date
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    from app.finance.overview.balances import pool_balance
    assert studio_totals_by_date(seeded_db) == {date(2026, 10, 16): (0, Decimal("0.05"))}
    total = monthly_pnl_report(seeded_db, from_date=date(2026, 12, 1), to_date=date(2026, 12, 1))["total"]
    assert total["net_profit"] == 0
    assert total["operating_profit"] == 0
    prior = monthly_pnl_report(seeded_db, from_date=date(2026, 11, 15), to_date=date(2026, 11, 15))["total"]
    assert prior["operating_profit"] == 0
    assert prior["net_profit"] == 0
    original = date(2026, 10, 16)
    assert monthly_pnl_report(seeded_db, from_date=original, to_date=original)["total"]["net_profit"] == Decimal("-0.05")
    assert pool_balance(seeded_db, 1)["available"] == Decimal("-0.05")


def test_profit_start_date_keeps_old_unconfigured_order_from_blocking_payroll(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.options import OptionSet

    day = date(2026, 11, 17)
    account = create_account(seeded_db, game_account="payroll-start-date", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest", account_id=account.id)
    for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest", pool_id=1)
    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_OVERVIEW_REMINDERS"))
    if not setting:
        setting = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="业务提醒", group="SYSTEM", editable=True, options=[], created_by="pytest", updated_by="pytest")
        seeded_db.add(setting)
    setting.options = [*(setting.options or []), {"value": "profit_start_date", "label": "2026-11-18"}]
    seeded_db.flush()
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    issues = view["unidentified_pending_orders"] + [issue for row in view["items"] for issue in row["pending_orders"]]
    assert all(issue["order_id"] != order.id for issue in issues)
    setting.options = [item for item in setting.options if item["value"] != "profit_start_date"]
    seeded_db.flush()
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    issues = view["unidentified_pending_orders"] + [issue for row in view["items"] for issue in row["pending_orders"]]
    assert any(issue["order_id"] == order.id for issue in issues)


def test_salary_can_post_when_account_balance_is_insufficient(seeded_client, headers):
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    added = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                               json={"project_id": project["id"], "amount": "100"})
    assert added.status_code == 201
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    payment = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                 headers={**headers, "Idempotency-Key": "negative-pool"},
                                 json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-11-16/employees/1', headers=headers).json()["revision"],
                                       "pool_id": 1, "occurred_on": "2026-12-16", "amount": "100"})
    assert payment.status_code == 201, payment.text


def test_salary_payment_does_not_require_studio_manual_form_fields(seeded_client, seeded_db, headers):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    create_order_form_field(seeded_db, order_type_code="STUDIOEXP", field_key="receipt",
                            label="支出凭据", required=True, actor="pytest")
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                       json={"project_id": project["id"], "amount": "100"})
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    payment = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                 headers={**headers, "Idempotency-Key": "salary-form"},
                                 json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-11-16/employees/1', headers=headers).json()["revision"],
                                       "pool_id": 1, "occurred_on": "2026-12-16", "amount": "100"})
    assert payment.status_code == 201, payment.text
    cancelled = seeded_client.post(f"/api/payroll/payments/{payment.json()['id']}/void", headers=headers,
                                   json={"reason": "误登记", "reversed_on": "2026-12-01"})
    assert cancelled.status_code == 404


def test_salary_may_be_paid_in_parts_from_different_accounts(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import Cashflow
    pools = list(seeded_db.scalars(select(Pool).where(Pool.status == "ACTIVE").order_by(Pool.id)))[:2]
    assert len(pools) == 2
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                       json={"project_id": project["id"], "amount": "100"})
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    results = []
    for index, (pool, amount) in enumerate(zip(pools, ("70", "30"))):
        response = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                      headers={**headers, "Idempotency-Key": f"split-{index}"},
                                      json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-11-16/employees/1', headers=headers).json()["revision"],
                                            "pool_id": pool.id, "occurred_on": "2026-12-16", "amount": amount})
        assert response.status_code == 201, response.text
        results.append(response.json())
    assert [seeded_db.get(Cashflow, item["cashflow_id"]).pool_id for item in results] == [pool.id for pool in pools]
    assert Decimal(results[-1]["remaining"]) == 0
    from app.finance.overview.balances import pool_balance
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    assert [pool_balance(seeded_db, p.id)["available"] for p in pools] == [Decimal("-70"), Decimal("-30")]
    total = monthly_pnl_report(seeded_db, from_date=date(2026, 12, 15), to_date=date(2026, 12, 15))["total"]
    assert total["net_profit"] == 0
    assert total["operating_profit"] == 0
    for metric in ("recognized_expense", "studio_expense"):
        details = seeded_client.get("/api/reports/monthly-details", headers=headers,
                                    params={"from": "2026-12-15", "to": "2026-12-15", "metric": metric})
        assert details.status_code == 200, details.text
        assert Decimal(details.json()["total"]) == total[metric]
        assert not details.json()["items"]
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    employee = next(row for row in view["items"] if row["user_id"] == 1)
    assert employee["status"] == "PAID" and Decimal(employee["paid"]) == Decimal("100.00")


def test_remaining_locked_salary_can_be_paid_after_next_period_is_settled(seeded_client, headers, monkeypatch):
    from app.finance.payroll import reading

    class December21(date):
        @classmethod
        def today(cls):
            return cls(2026, 12, 21)

    monkeypatch.setattr(reading, "date", December21)
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    for period, amount in [("2026-11-16", "100"), ("2026-12-16", "50")]:
        added = seeded_client.post(f"/api/payroll/periods/{period}/employees/1/items",
                                   headers={**headers, "Idempotency-Key": f"bonus-{period}"},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
    def pay(period, amount, key):
        return seeded_client.post(f"/api/payroll/periods/{period}/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": key},
                                  json={"expected_revision": seeded_client.get(f'/api/payroll/periods/{period}/employees/1', headers=headers).json()["revision"],
                                        "pool_id": 1, "occurred_on": "2026-12-21", "amount": amount})
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    assert pay("2026-11-16", "40", "old-part").status_code == 201
    partial = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    assert partial["summary"] == {
        "payable": "100.00", "paid": "40.00", "remaining": "60.00",
        "payday": None, "is_historical": False, "payment_due": False,
    }
    assert seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 20}).status_code == 200
    overdue = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    assert overdue["summary"]["payment_due"] is True
    assert overdue["summary"]["remaining"] == "60.00"
    _confirm_group(seeded_client, headers, "2026-12-16", "2026-12-20")
    assert pay("2026-12-16", "50", "next-period").status_code == 201
    remaining = pay("2026-11-16", "60", "old-remainder")
    assert remaining.status_code == 201, remaining.text
    assert pay("2026-11-16", "1", "old-excess").status_code == 422
    change = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items",
                                headers={**headers, "Idempotency-Key": "old-edit"},
                                json={"project_id": project["id"], "amount": "1"})
    assert change.status_code == 422
    first = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    assert first["summary"]["payment_due"] is False
    employee = next(row for row in first["items"] if row["user_id"] == 1)
    assert employee["status"] == "PAID" and Decimal(employee["paid"]) == 100


def test_partial_pay_checks_confirmed_salary_revision(seeded_client, seeded_db, headers):
    employee = "/api/payroll/periods/2026-11-16/employees/1"
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "补助", "kind": "BONUS"}).json()
    added = seeded_client.post(employee + "/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                               json={"project_id": project["id"], "amount": "100"})
    assert added.status_code == 201, added.text
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    before = seeded_client.get(employee, headers=headers).json()
    draft = {"pool_id": 1, "occurred_on": "2026-12-16", "amount": "20", "expected_revision": before["revision"]}
    submit = lambda: seeded_client.post(employee + "/payments", headers={**headers, "Idempotency-Key": uuid4().hex}, json=draft)
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    for invalid in ({}, {"expected_revision": None}, {"expected_revision": ""}, {"expected_revision": "invalid"}):
        payload = {k: v for k, v in draft.items() if k != "expected_revision"}
        rejected = seeded_client.post(employee + "/payments", headers=auth, json={**payload, **invalid})
        assert rejected.status_code == 422
    assert seeded_client.get(employee, headers=headers).json()["payments"] == []
    first = seeded_client.post(employee + "/payments", headers=auth, json=draft)
    assert first.status_code == 201, first.text
    seeded_db.commit()
    receipt = seeded_client.post(employee + "/payments/confirmation", headers=auth, json=draft)
    assert receipt.json() == first.json()
    stale = submit()
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"
    current = seeded_client.get(employee, headers=headers).json()
    assert Decimal(current["remaining"]) == 80
    draft["expected_revision"] = current["revision"]
    assert submit().status_code == 201


def test_legacy_payment_revision_and_frozen_end(seeded_client, seeded_db, headers):
    """旧快照缺失订单方向时列表和明细同版，发放必须晚于快照截止日。"""
    from sqlalchemy import select
    from app.domain.payroll import PayrollStatement, PayrollPayment

    db = seeded_db
    day = date(2026, 11, 23)
    order = create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "100"), ("SELL", "200")]:
        post_event(db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest")
    set_allocations(db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    _confirm_salary(db, "2026-11-16", date(2026, 12, 20))
    statement = db.scalar(select(PayrollStatement))
    snapshot = {k: v for k, v in statement.snapshot.items() if k != "batch_end"}
    snapshot["orders"] = [{k: v for k, v in line.items() if k != "direction"} for line in snapshot["orders"]]
    statement.snapshot = snapshot
    db.flush()
    path = "/api/payroll/periods/2026-11-16"
    def pay(day, revision):
        return seeded_client.post(path + "/employees/1/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"pool_id": 1, "amount": "30", "occurred_on": day, "expected_revision": revision})

    detail = seeded_client.get(path + "/employees/1", headers=headers).json()
    for invalid in ("2026-11-18", "2026-12-20"):
        response = pay(invalid, detail["revision"])
        assert response.status_code == 422 and "晚于核算" in response.text
    assert db.scalar(select(PayrollPayment.id)) is None
    for remaining in ("30.00", "0.00"):
        row, = seeded_client.get(path + "?summary_only=true", headers=headers).json()["items"]
        detail = seeded_client.get(path + "/employees/1", headers=headers).json()
        assert row["revision"] == detail["revision"]
        assert detail["orders"][0]["direction"] == "PROFIT"
        response = pay("2026-12-21", row["revision"])
        assert response.status_code == 201 and response.json()["remaining"] == remaining
        assert pay("2026-12-21", row["revision"]).status_code == 409
    db.expire_all()
    assert statement.snapshot == snapshot


def test_unchanged_net_pay_requires_new_revision_after_deduction_changes(seeded_client, seeded_db, headers):
    """实发相互抵消的历史冲销仍会改变续发的扣款和支出，旧版禁止登记。"""
    from sqlalchemy import select
    from app.domain.payroll import PayrollPayment
    from app.domain.trade_models.cashflow import Cashflow
    from integration.shared.historical_reversal import historical_reversal

    period = "/api/payroll/periods/2026-11-16"
    employee = period + "/employees/1"

    def post(path, body):
        return seeded_client.post(path, headers={**headers, "Idempotency-Key": uuid4().hex}, json=body)

    for kind, amount in (("BONUS", "200"), ("DEDUCTION", "100")):
        project = post("/api/payroll/projects", {"name": kind, "kind": kind}).json()
        assert post(employee + "/items", {"project_id": project["id"], "amount": amount}).status_code == 201
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")

    def pay(amount, row):
        return post(employee + "/payments", {"pool_id": 1, "occurred_on": "2026-12-16",
                                              "amount": amount, "expected_revision": row["revision"]})

    def detail():
        return seeded_client.get(employee, headers=headers).json()

    for amount in ("25", "50"):
        assert pay(amount, detail()).status_code == 201
    old = detail()
    first, second = seeded_db.scalars(select(PayrollPayment).order_by(PayrollPayment.id)).all()
    for flow_id in (first.cashflow_id, second.deduction_cashflow_id):
        historical_reversal(seeded_db, flow_id, reversed_on=date(2026, 12, 17), actor="pytest", reason="历史冲销")

    fresh = detail()
    assert fresh["paid"] == old["paid"] == "75.00"
    assert fresh["remaining"] == old["remaining"] == "25.00"
    assert fresh["revision"] != old["revision"]
    summary = seeded_client.get(period, headers=headers, params={"summary_only": True}).json()
    assert summary["items"][0]["revision"] == fresh["revision"]
    stale = pay("25", old)
    assert stale.status_code == 409 and stale.json()["code"] == "VERSION_CONFLICT"
    accepted = pay("25", fresh)
    assert accepted.status_code == 201, accepted.text
    payment = seeded_db.get(PayrollPayment, accepted.json()["id"])
    assert seeded_db.get(Cashflow, payment.cashflow_id).amount == Decimal("100.00")
    assert seeded_db.get(Cashflow, payment.deduction_cashflow_id).amount == Decimal("75.00")
