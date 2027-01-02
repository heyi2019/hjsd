"""PAYROLL-02 全员批次与补算。"""
from datetime import date
from decimal import Decimal
from uuid import uuid4
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation.write import set_allocations
from app.finance.payroll.batches import calculate_batch
from app.finance.payroll.reading import period_commissions
from integration.shared.query_counts import count_selects
from integration.finance.payroll.payroll_fixtures import _confirm_group, _confirm_salary, _dated_salary_item


def test_workspace_batch_locks_exact_dates_and_all_employees_once(seeded_client, seeded_db, headers):
    """跨月全员核算只取选中日期，阻断重叠和今天，分次发放沿用原核算。"""
    from sqlalchemy import func, select
    from app.domain.trade_models.cashflow import Cashflow

    api = "/api/payroll/batches"
    root = "/api/payroll/periods/2026-11-16/employees"
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "补贴", "kind": "BONUS"}).json()
    for uid, day, amount in [(1, "2026-11-29", "5"), (1, "2026-12-06", "40"), (2, "2026-11-30", "50")]:
        result = seeded_client.post(f"{root}/{uid}/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={"project_id": project["id"], "recognized_on": day, "amount": amount})
        assert result.status_code == 201, result.text
    selected = {"start": "2026-11-30", "end": "2026-12-06"}
    def preview(**params):
        return seeded_client.get(api + "/preview", headers=headers, params={**selected, **params})
    assert preview(end=date.today().isoformat()).status_code == 422
    before = seeded_db.scalar(select(func.count(Cashflow.id)))
    result = preview()
    assert result.status_code == 200, result.text
    assert Decimal(result.json()["total"]) == 90
    assert len(result.json()["items"]) == 2
    payload = {**selected, "revision": result.json()["revision"]}
    assert seeded_client.post(api, headers=headers, json={**payload, "revision": "old"}).status_code == 409
    saved = seeded_client.post(api, headers=headers, json=payload)
    assert saved.status_code == 200, saved.text
    assert seeded_db.scalar(select(func.count(Cashflow.id))) == before
    assert seeded_client.post(api, headers=headers, json=payload).status_code == 422
    assert preview(start="2026-12-06", end="2026-12-07").status_code == 422
    assert Decimal(preview(start="2026-11-29", end="2026-11-29").json()["total"]) == 5
    path = "/api/payroll/periods/2026-11-30"
    view = seeded_client.get(path, headers=headers).json()
    assert view["batch_confirmed"] and view["period_end"] == selected["end"]
    assert len(view["items"]) == 2 and all(row["locked_at"] for row in view["items"])
    for amount, remaining in [("15", "25"), ("25", "0")]:
        result = seeded_client.post(path + "/employees/1/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={"expected_revision": seeded_client.get(path + '/employees/1', headers=headers).json()["revision"],
                                          "pool_id": 1, "amount": amount, "occurred_on": "2026-12-07"})
        assert result.status_code == 201, result.text
        assert Decimal(result.json()["remaining"]) == Decimal(remaining)


def test_batch_carry_split_payment_only_changes_cash_balance(seeded_client, seeded_db, headers):
    """负工资只抵下一次应发。跨月分次发放不重复扣分润、奖金和扣款。"""
    from app.finance.overview.balances import pool_balance
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    root = "/api/payroll/periods/"
    for name, kind, amount, start, day in (
        ("上月扣款", "DEDUCTION", "10", "2026-10-16", "2026-11-15"),
        ("当月奖金", "BONUS", "20", "2026-11-16", "2026-11-30"),
        ("当月扣款", "DEDUCTION", "5", "2026-11-16", "2026-12-01"),
    ):
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": name, "kind": kind}).json()
        added = seeded_client.post(root + start + "/employees/1/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                                   json={"project_id": project["id"], "amount": amount, "recognized_on": day})
        assert added.status_code == 201, added.text
    day = date(2026, 11, 30)
    order = create_order(seeded_db, order_type="TH", trade_date=day, actor="pytest",
                         form_extra={"business_responsible_ids": [1]})
    for kind, amount in (("BUY", "100"), ("SELL", "150")):
        post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest")
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    seeded_db.flush()

    def profits():
        report = monthly_pnl_report(seeded_db, from_date=date(2026, 11, 1), to_date=date(2027, 1, 31))
        return [(row["month"], row["studio_net"], row["operating_profit"], row["net_profit"]) for row in report["items"]]

    expected = [("2026-11", 10, 40, 10), ("2026-12", -5, 5, 5)]
    assert profits() == expected
    balance = pool_balance(seeded_db, 1)["available"]
    _confirm_group(seeded_client, headers, "2026-10-16", "2026-11-15")
    _confirm_group(seeded_client, headers, "2026-11-30", "2026-12-01")
    path = root + "2026-11-30"
    row, = seeded_client.get(path, headers=headers).json()["items"]
    assert [Decimal(row[key]) for key in ("profit", "bonus", "deduction", "carry", "payable")] == [30, 20, 5, 10, 35]
    assert pool_balance(seeded_db, 1)["available"] == balance
    assert profits() == expected
    for paid_on, amount, remaining in (("2026-12-02", 15, 20), ("2027-01-01", 20, 0)):
        paid = seeded_client.post(path + "/employees/1/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"expected_revision": seeded_client.get(path + '/employees/1', headers=headers).json()["revision"],
                                        "pool_id": 1, "occurred_on": paid_on, "amount": str(amount)})
        assert paid.status_code == 201, paid.text
        assert Decimal(paid.json()["remaining"]) == remaining
        assert pool_balance(seeded_db, 1)["available"] == balance - (35 - remaining)
        assert profits() == expected


def test_confirmed_batch_excludes_late_employee_orders(seeded_db):
    """全员核算后，未入批员工的个人工资与全员列表一致，不将后补订单显示为当期应发。"""
    from app.core.security import CurrentUser
    from app.domain.payroll import PayrollProject
    from app.finance.payroll.items import add_item

    month = "2026-11-16"
    project = PayrollProject(name="补贴", kind="BONUS", created_by="pytest", updated_by="pytest")
    seeded_db.add(project)
    seeded_db.flush()
    add_item(seeded_db, month=month, user_id=1, project_id=project.id, amount=Decimal("30"), note=None, actor="pytest")
    _confirm_salary(seeded_db, month, date(2026, 12, 15))

    day = date(2026, 11, 19)
    order = create_order(seeded_db, order_type="TH", form_extra={"business_responsible_ids": [2]},
                         trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "100"), ("SELL", "200")]:
        post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest")
    set_allocations(seeded_db, order.id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "20"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "40"},
    ], actor="pytest")
    viewer = CurrentUser(id=2, username="personal", roles=(), permissions=frozenset({"payroll.read"}), owner_scope="ALL")
    assert [row["user_id"] for row in period_commissions(seeded_db, month)["items"]] == [1]
    with count_selects(seeded_db) as queries:
        personal = period_commissions(seeded_db, month, viewer=viewer)
    assert personal["items"] == []
    assert personal["batch_confirmed"]
    assert not any("order_profit_allocations" in sql for sql, _ in queries)
    assert period_commissions(seeded_db, month, employee_id=2)["items"] == []

    # 已结算人员参与的整单按原规则顺延，预览、确认和分润快照必须保留原周期。
    from sqlalchemy import select
    from app.domain.payroll import PayrollOrderLock
    next_month = "2026-12-16"
    draft = period_commissions(seeded_db, next_month)
    expected = {1: Decimal("20"), 2: Decimal("40")}
    assert {row["user_id"]: Decimal(row["profit"]) for row in draft["items"]} == expected
    batch = _confirm_salary(seeded_db, next_month, date(2026, 12, 31))
    assert {row["user_id"]: Decimal(row["profit"]) for row in batch["items"]} == expected
    assert all(row["orders"][0]["deferred_from"] == month for row in batch["items"])
    lock = seeded_db.scalar(select(PayrollOrderLock).where(PayrollOrderLock.order_id == order.id))
    assert lock.snapshot["deferred_from"] == month
    assert not period_commissions(seeded_db, "2027-01-01")["items"]


def test_batch_gap_keeps_unselected_orders_and_defers_only_closed_dates(seeded_db):
    """跳过的订单留待原日期补算，已核算日期后补的分润即使员工未入批也只顺延一次。"""
    from app.domain.payroll import PayrollProject
    from app.finance.payroll.items import add_item

    month = "2026-11-16"
    project = PayrollProject(name="奖励", kind="BONUS", created_by="pytest", updated_by="pytest")
    seeded_db.add(project)
    seeded_db.flush()
    add_item(seeded_db, month=month, user_id=1, project_id=project.id, amount=Decimal("10"),
             recognized_on=date(2026, 12, 3), note=None, actor="pytest")

    def sale(day, uid):
        order = create_order(seeded_db, order_type="TH", form_extra={"business_responsible_ids": [uid]},
                             trade_date=day, actor="pytest")
        for kind, amount in [("BUY", "100"), ("SELL", "200")]:
            post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount),
                       occurred_on=day, actor="pytest")
        set_allocations(seeded_db, order.id, items=[
            {"user_id": uid, "role": "OWNER", "allocation_rate": "60"},
        ], actor="pytest")
        return order.id

    gap = sale(date(2026, 11, 28), 1)
    _confirm_salary(seeded_db, "2026-12-01", date(2026, 12, 5))
    late = sale(date(2026, 12, 3), 2)
    following = period_commissions(seeded_db, "2026-12-06")
    assert {row["user_id"]: row["order_ids"] for row in following["items"]} == {2: [late]}
    row, = _confirm_salary(seeded_db, "2026-12-06", date(2026, 12, 15))["items"]
    assert row["order_ids"] == [late] and row["orders"][0]["deferred_from"] == "2026-12-01"
    row, = period_commissions(seeded_db, month)["items"]
    assert row["order_ids"] == [gap]
    row, = _confirm_salary(seeded_db, month, date(2026, 11, 30))["items"]
    assert row["order_ids"] == [gap] and "deferred_from" not in row["orders"][0]
    assert period_commissions(seeded_db, "2026-12-16")["items"] == []


def test_batch_does_not_skip_earlier_negative_draft(seeded_db):
    """同一草稿跨选区，后期奖金不能掩盖前期未结扣款。"""
    import pytest
    from app.core.errors import Validation

    db = seeded_db
    _dated_salary_item(db, "BONUS", "2026-12-03", 100)
    start, end = date(2026, 12, 1), date(2026, 12, 5)
    preview = calculate_batch(db, start, end)
    _dated_salary_item(db, "DEDUCTION", "2026-11-28", 30)
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, start, end)
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, start, end, actor="pytest", revision=preview["revision"])
    _confirm_salary(db, "2026-11-16", date(2026, 11, 30))
    assert Decimal(_confirm_salary(db, "2026-12-01", end)["total"]) == 70


def test_backfill_open_dates_after_batch(seeded_db):
    """补登未核算日期的奖金和扣款，正工资不修改后期已锁快照。"""
    db = seeded_db
    _dated_salary_item(db, "BONUS", "2026-12-03", 100)
    _confirm_salary(db, "2026-12-01", date(2026, 12, 5))
    _dated_salary_item(db, "BONUS", "2026-11-28", 20)
    _dated_salary_item(db, "DEDUCTION", "2026-11-29", 50)
    _dated_salary_item(db, "BONUS", "2026-11-30", 60)
    assert Decimal(_confirm_salary(db, "2026-11-16", date(2026, 11, 30))["total"]) == 30
    assert Decimal(period_commissions(db, "2026-12-01")["items"][0]["payable"]) == 100
    assert period_commissions(db, "2026-12-06")["items"] == []


def test_batch_checks_negative_order_share_before_later_bonus(seeded_db):
    """前期亏损分润须与同区间奖金合并判断，净额转正后允许先算后期。"""
    import pytest
    from app.core.errors import Validation

    db = seeded_db
    day = date(2026, 11, 28)
    order = create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]},
                         trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "200"), ("SELL", "100")]:
        post_event(db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount),
                   occurred_on=day, actor="pytest")
    set_allocations(db, order.id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "50"},
    ], actor="pytest")
    _dated_salary_item(db, "BONUS", "2026-12-22", 80, "2026-12-16")
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, date(2026, 12, 21), date(2026, 12, 25))
    _dated_salary_item(db, "BONUS", "2026-12-17", 120, "2026-12-16")
    assert Decimal(_confirm_salary(db, "2026-12-21", date(2026, 12, 25))["total"]) == 80
    _dated_salary_item(db, "BONUS", "2026-12-03", 100)
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, date(2026, 12, 1), date(2026, 12, 5))
    _dated_salary_item(db, "BONUS", "2026-11-29", 120)
    assert Decimal(_confirm_salary(db, "2026-12-01", date(2026, 12, 5))["total"]) == 100


def test_legacy_settlement_followed_by_batch_defers_late_share_once(seeded_db):
    """后续全员核算不能遮住旧版单人结算，补录分润顺延一次，已抵扣欠款不再结转。"""
    import pytest
    from sqlalchemy import select
    from app.core.errors import Validation
    from app.domain.payroll import PayrollStatement

    db = seeded_db
    month = "2026-11-16"
    item = _dated_salary_item(db, "DEDUCTION", "2026-11-23", 10)
    _confirm_salary(db, month, date(2026, 12, 15))
    statement = db.scalar(select(PayrollStatement).where(PayrollStatement.month == date.fromisoformat(month)))
    statement.snapshot = {k: v for k, v in statement.snapshot.items() if k not in ("batch_start", "batch_end")}
    db.flush()
    from app.finance.payroll.items import add_item
    with pytest.raises(Validation, match="已统一核算"):
        add_item(db, month=month, user_id=2, project_id=item.project_id, amount=Decimal("90"),
                 recognized_on=date(2026, 11, 23), note=None, actor="pytest")
    _dated_salary_item(db, "BONUS", "2026-12-20", 20, month="2026-12-16")
    locked = _confirm_salary(db, "2026-12-16", date(2026, 12, 31))
    assert Decimal(locked["total"]) == 10

    day = date(2026, 11, 28)
    order = create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]},
                         trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "100"), ("SELL", "200")]:
        post_event(db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest")
    with pytest.raises(Validation, match="未配置"):
        calculate_batch(db, date(2027, 1, 1), date(2027, 1, 1))
    set_allocations(db, order.id, items=[
        {"user_id": 2, "role": "OWNER", "allocation_rate": "60"},
    ], actor="pytest")

    for uid in (None, 2):
        draft, = period_commissions(db, "2027-01-01", employee_id=uid)["items"]
        assert draft["user_id"] == 2
        assert draft["order_ids"] == [order.id]
        assert draft["orders"][0]["deferred_from"] == month
        assert Decimal(draft["payable"]) == 60
    batch = _confirm_salary(db, "2027-01-01", date(2027, 1, 1))
    assert Decimal(batch["total"]) == 60
    assert batch["items"][0]["order_ids"] == [order.id]
    assert not period_commissions(db, "2027-01-02")["items"]
    for key in (month, "2026-12-16"):
        old, = period_commissions(db, key)["items"]
        assert old["order_ids"] == []


def test_delete_item_rechecks_owner_after_batch_moves_items(v1_engine, monkeypatch):
    """删除读完旧草稿后，另一连接统一核算，奖金和扣款都不能从已锁工资和利润中消失。"""
    import pytest
    from sqlalchemy import text
    from sqlalchemy.orm import sessionmaker
    from app.core.errors import Validation
    from app.domain.base import Base
    from app.domain.users import User
    from app.finance.cashflow.reads.studio_reporting import _manual_costs
    from app.finance.payroll import items

    schema = "payroll_delete_" + uuid4().hex
    with v1_engine.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    isolated = v1_engine.execution_options(schema_translate_map={None: schema})
    factory = sessionmaker(bind=isolated, autoflush=False)
    try:
        Base.metadata.create_all(isolated)
        with factory.begin() as db:
            db.add(User(id=1, username="employee", display_name="员工", password_hash="unused"))
            db.flush()
            bonus = _dated_salary_item(db, "BONUS", "2026-12-03", 100)
            deduction = _dated_salary_item(db, "DEDUCTION", "2026-12-04", 20)
            db.flush()
            ids = [bonus.id, deduction.id]

        original = items.lock_employee_period

        def confirm_before_lock(*args, **kwargs):
            monkeypatch.setattr(items, "lock_employee_period", original)
            with factory.begin() as other:
                _confirm_salary(other, "2026-12-01", date(2026, 12, 5))
            return original(*args, **kwargs)

        monkeypatch.setattr(items, "lock_employee_period", confirm_before_lock)
        for item_id, reason in zip(ids, ("归属已变更", "已统一核算"), strict=True):
            with pytest.raises(Validation, match=reason), factory.begin() as db:
                items.delete_item(db, item_id=item_id, actor="pytest")
        with factory() as db:
            row, = period_commissions(db, "2026-12-01")["items"]
            assert Decimal(row["payable"]) == 80
            assert _manual_costs(db, None, None) == {date(2026, 12, 3): 100, date(2026, 12, 4): -20}
    finally:
        with v1_engine.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))


def test_split_salary_reminds_only_for_actual_unpaid_batch(seeded_client, seeded_db, headers):
    """奖金迁入分段工资后，原空草稿不显示待结算，实际待发批次仍提醒。"""
    assert seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 20}).status_code == 200
    _dated_salary_item(seeded_db, "BONUS", "2026-12-03", 100)
    _confirm_salary(seeded_db, "2026-12-01", date(2026, 12, 5))
    seeded_db.flush()

    def summary(key):
        response = seeded_client.get(f"/api/payroll/periods/{key}?summary_only=true", headers=headers)
        assert response.status_code == 200, response.text
        return response.json()

    original = summary("2026-11-16")
    assert original["items"] == []
    assert original["summary"]["payment_due"] is False
    actual = summary("2026-12-01")
    row, = actual["items"]
    assert row["status"] == "UNPAID" and Decimal(row["remaining"]) == 100
    assert actual["summary"]["payment_due"] is True


def test_legacy_stranded_items_follow_first_open_day_without_moving_profit(seeded_db, seeded_client, headers):
    """历史封存段的未锁奖扣只进紧邻空档，可纠错，确认后原损益日期不变。"""
    import pytest
    from sqlalchemy import select
    from app.core.errors import Validation
    from app.domain.payroll import PayrollStatement
    from app.finance.cashflow.reads.studio_reporting import _manual_costs
    from app.finance.payroll.items import delete_item

    db = seeded_db
    month = "2026-11-16"
    _dated_salary_item(db, "BONUS", "2026-11-17", 10)
    _confirm_salary(db, month, date(2026, 11, 30))
    old = db.scalar(select(PayrollStatement))
    old.snapshot = {key: value for key, value in old.snapshot.items() if key != "batch_end"}
    original = dict(old.snapshot)
    _dated_salary_item(db, "BONUS", "2026-12-03", 20, "2026-12-01")
    _confirm_salary(db, "2026-12-01", date(2026, 12, 15))
    # 模拟旧入口在另一名员工锁薪后留下的草稿，包括没有项目日期的早期数据。
    bonus = _dated_salary_item(db, "BONUS", "2026-12-20", 90, "2026-12-16")
    fee = _dated_salary_item(db, "DEDUCTION", "2026-12-21", 15, "2026-12-16")
    mistake = _dated_salary_item(db, "BONUS", "2026-12-22", 5, "2026-12-16")
    draft = db.get(PayrollStatement, bonus.statement_id)
    draft.month, draft.user_id = date.fromisoformat(month), 2
    bonus.recognized_on, fee.recognized_on, mistake.recognized_on = date(2026, 11, 23), None, date(2026, 11, 24)
    db.flush()
    delete_item(db, item_id=mistake.id, actor="pytest")
    db.flush()
    costs = _manual_costs(db, None, None)
    assert costs[date(2026, 11, 23)] == 90 and costs[date(2026, 11, 16)] == -15
    for uid in (None, 2):
        row, = period_commissions(db, "2026-12-16", employee_id=uid)["items"]
        assert row["user_id"] == 2 and Decimal(row["payable"]) == 75
        assert [item["recognized_on"] for item in row["items"]] == ["2026-11-23", month]
    with pytest.raises(Validation, match="没有可核算"):
        calculate_batch(db, date(2026, 12, 17), date(2026, 12, 18))
    result = _confirm_salary(db, "2026-12-16", date(2026, 12, 16))
    assert Decimal(result["total"]) == 75
    db.flush()
    db.expire_all()
    locked, = period_commissions(db, "2026-12-16")["items"]
    response = seeded_client.post("/api/payroll/periods/2026-12-16/employees/2/payments",
                                  headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"pool_id": 1, "amount": "75", "occurred_on": "2026-12-17",
                                        "expected_revision": locked["revision"]})
    assert response.status_code == 201 and response.json()["remaining"] == "0.00"
    assert old.snapshot == original
    assert _manual_costs(db, None, None) == costs
    assert not period_commissions(db, "2026-12-17")["items"]
    with pytest.raises(Validation, match="锁定|已统一核算"):
        delete_item(db, item_id=bonus.id, actor="pytest")
