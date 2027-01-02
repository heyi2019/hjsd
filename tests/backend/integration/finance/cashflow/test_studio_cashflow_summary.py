"""CASHFLOW-01 工作室收支面板汇总契约（FIN-04 /cashflows/studio-summary）。

前端 `frontend/src/finance/studio/StudioExpensePanel.tsx` 原先发两次 `/cashflows`（收入一次、支出一次），
自己按 `source === "OTHER"` 过滤、再用 `reduce + toFixed` 算出已入账收入/支出/净额。
这套口径散在组件里有三个问题：`limit` 截断会少算、浮点累加、属性配对规则改一次就漂。

汇总搬后端后，这里守住：
1. 流水登记即生效，直接进入经营口径；
2. 只算手工登记（返点/押金/划转/订单事件流水都不算工作室收支）；
3. 支出认 OPERATING_EXPENSE、收入认 SELF_REVENUE，不能互相串；
4. 汇总不受 items 的 limit 影响，净额由后端算。
"""
from __future__ import annotations

from uuid import uuid4

from datetime import date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.domain.foundation import AuditLog, Pool
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.cashflow import Cashflow
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
from app.finance.overview.balances import pool_balance
from app.finance.cashflow.writes.create import create_cashflow
from integration.shared.historical_reversal import historical_reversal as reverse_cashflow
from app.operations.reports.monthly_pnl import monthly_pnl_report

pytestmark = pytest.mark.db
TODAY = date(2026, 10, 4)


def test_independent_business_cashflow_rejects_retired_form_values(seeded_client, seeded_db, headers):
    """独立业务流水不再接收旧表单值；历史数据仍保留。"""
    seeded_db.add(OrderFormField(order_type_code="FUNDFLOW", field_key="legacy_receipt", label="旧凭据",
                                 field_type="TEXT", is_custom=True, is_active=True, required=True,
                                 created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    pool = _pool(seeded_db)
    flow = create_cashflow(seeded_db, pool_id=pool.id, occurred_on=TODAY, direction="IN",
                           category="OTHER", amount="10", actor="pytest")
    flow.form_extra = {"note_extra": "历史值"}
    seeded_db.commit()
    payload = {"pool_id": pool.id, "occurred_on": TODAY.isoformat(), "direction": "IN", "category": "OTHER", "amount": "11"}
    response = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={**payload, "form_extra": {"note_extra": "旧输入"}})
    assert response.status_code == 422, response.text
    assert seeded_db.get(Cashflow, flow.id).form_extra == {"note_extra": "历史值"}
    created = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert created.status_code == 201, created.text
    assert created.json()["form_extra"] is None
    invalid = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex},
                                 json={**payload, "form_extra_scope": "FUNDFLOW"})
    assert invalid.status_code == 422, invalid.text
    assert "form_extra_scope" in invalid.text


def _pool(seeded_db) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None
    return pool


def _flow(
    seeded_db,
    *,
    direction: str,
    attribute: str,
    amount: str,
    category: str = "房租",
    note: str = "memo",
):
    """手工登记一笔工作室收支：nature 与方向对齐，属性由调用方指定。"""
    return create_cashflow(
        seeded_db,
        pool_id=_pool(seeded_db).id,
        occurred_on=TODAY,
        direction=direction,
        ledger_type="STUDIO",
        accounting_attribute=attribute,
        category=category,
        amount=Decimal(amount),
        actor="pytest",
        note=note,
    )


def _summary(seeded_client, headers, **params) -> dict:
    response = seeded_client.get(
        "/api/cashflows/studio-summary", headers=headers, params=params
    )
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize("editing", [False, True])
def test_studio_conditional_field_tracks_direction_and_preserves_history(seeded_client, seeded_db, headers, editing):
    if editing:
        flow = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="120")
        flow.form_extra = {"other_history": "历史字段"}
        seeded_db.flush()
        url = f"/api/cashflows/{flow.id}"
    else:
        url = "/api/cashflows"
    direction = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == "STUDIOEXP", OrderFormField.field_key == "direction",
    ))
    if direction is None:
        seeded_db.add(OrderFormField(order_type_code="STUDIOEXP", field_key="direction", label="收支",
                                     is_active=True, is_custom=False, required=True, locked=True, created_by="pytest", updated_by="pytest"))
        seeded_db.flush()
    create_order_form_field(
        seeded_db, order_type_code="STUDIOEXP", field_key="receipt", label="支出凭据", actor="pytest",
        required_when={"field": "direction", "op": "eq", "values": ["OUT"]},
    )
    seeded_db.commit()
    payload = {"pool_id": _pool(seeded_db).id, "occurred_on": TODAY.isoformat(),
               "ledger_type": "STUDIO", "direction": "OUT", "accounting_attribute": "OPERATING_EXPENSE",
               "category": "房租", "amount": "120"}
    request = seeded_client.put if editing else seeded_client.post
    missing = request(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert missing.status_code == 422, missing.text
    assert "支出凭据" in missing.text
    spoofed = request(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"direction": "IN"}})
    assert spoofed.status_code == 422, spoofed.text
    assert "支出凭据" in spoofed.text
    saved = request(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"receipt": "凭据A"}})
    assert saved.status_code == (200 if editing else 201), saved.text
    assert saved.json()["form_extra"]["receipt"] == "凭据A"
    if editing:
        assert saved.json()["form_extra"]["other_history"] == "历史字段"
    income = request(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        **payload, "direction": "IN", "accounting_attribute": "SELF_REVENUE", "category": "货款", "form_extra": {},
    })
    assert income.status_code == (200 if editing else 201), income.text
    assert "receipt" not in (income.json()["form_extra"] or {})
    if editing:
        assert income.json()["form_extra"]["other_history"] == "历史字段"


def test_summary_counts_only_manual_flows(seeded_client, seeded_db, headers):
    expense = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="300")
    income = _flow(seeded_db, direction="IN", attribute="SELF_REVENUE", amount="800")
    # 模拟历史异常数据：保留对旧记录的查询隔离验证。
    legacy_rebate = _flow(seeded_db, direction="IN", attribute="SELF_REVENUE", amount="50")
    legacy_rebate.category = "REBATE"
    # 历史属性不配对：收入 + 运营消耗，不能进收入合计。
    legacy_mismatch = _flow(seeded_db, direction="IN", attribute="SELF_REVENUE", amount="70")
    legacy_mismatch.accounting_attribute = "OPERATING_EXPENSE"
    seeded_db.flush()

    payload = _summary(seeded_client, headers)

    numbers = {item["flow_no"] for item in payload["items"]}
    assert expense.flow_no in numbers
    assert income.flow_no in numbers
    assert payload["count"] == 2
    assert Decimal(payload["expense"]) == Decimal("300.00")
    assert Decimal(payload["income"]) == Decimal("800.00")
    assert Decimal(payload["net"]) == Decimal("500.00")


def test_studio_create_rejects_invisible_flows_and_defaults_income_attribute(seeded_client, seeded_db, headers):
    payload = {"pool_id": _pool(seeded_db).id, "occurred_on": TODAY.isoformat(),
               "ledger_type": "STUDIO", "direction": "IN", "category": "货款", "amount": "100"}
    for changes in (
        {"accounting_attribute": "OPERATING_EXPENSE"},
        {"direction": "OUT", "accounting_attribute": "SELF_REVENUE"},
        {"category": "REBATE", "accounting_attribute": "SELF_REVENUE"},
        {"category": "DEPOSIT_CANCEL", "accounting_attribute": "SELF_REVENUE"},
    ):
        response = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, **changes})
        assert response.status_code == 422, response.text
    assert _summary(seeded_client, headers)["count"] == 0
    response = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert response.status_code == 201, response.text
    assert response.json()["accounting_attribute"] == "SELF_REVENUE"
    summary = _summary(seeded_client, headers)
    assert [item["flow_no"] for item in summary["items"]] == [response.json()["flow_no"]]
    assert Decimal(summary["income"]) == Decimal("100.00")


def test_historical_studio_cancel_category_remains_visible_and_can_be_corrected(seeded_client, seeded_db, headers):
    flow = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="25")
    flow.category = "DEPOSIT_CANCEL"
    seeded_db.flush()
    summary = _summary(seeded_client, headers)
    assert [item["flow_no"] for item in summary["items"]] == [flow.flow_no]
    assert Decimal(summary["expense"]) == Decimal("25.00")
    payload = {"pool_id": flow.pool_id, "occurred_on": TODAY.isoformat(), "direction": "OUT",
               "accounting_attribute": "OPERATING_EXPENSE", "category": "房租", "amount": "25"}
    response = seeded_client.put(f"/api/cashflows/{flow.id}", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["category"] == "房租"


def test_studio_create_and_edit_use_studio_custom_field_rules(seeded_client, seeded_db, headers):
    for scope, key, label in [("STUDIOEXP", "studio_note", "工作室凭据"), ("FUNDFLOW", "business_note", "业务凭据")]:
        if scope == "FUNDFLOW":
            seeded_db.add(OrderFormField(order_type_code=scope, field_key=key, label=label,
                                         field_type="TEXT", required=True, is_custom=True,
                                         created_by="pytest", updated_by="pytest"))
        else:
            create_order_form_field(seeded_db, order_type_code=scope, field_key=key, label=label, required=True, actor="pytest")
    seeded_db.commit()
    payload = {
        "pool_id": _pool(seeded_db).id, "occurred_on": TODAY.isoformat(),
        "direction": "OUT", "ledger_type": "STUDIO", "accounting_attribute": "OPERATING_EXPENSE",
        "category": "房租", "amount": "120.00",
    }
    missing = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert missing.status_code == 422, missing.text
    assert "工作室凭据" in missing.text
    bypass_create = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra_scope": "FUNDFLOW", "form_extra": {"business_note": "凭据2"}})
    assert bypass_create.status_code == 422, bypass_create.text
    assert "form_extra_scope" in bypass_create.text
    created = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"studio_note": "凭据1"}})
    assert created.status_code == 201, created.text
    assert created.json()["form_extra"] == {"studio_note": "凭据1"}
    flow_id = created.json()["id"]
    bypass = seeded_client.put(f"/api/cashflows/{flow_id}", headers=headers, json={**payload, "form_extra_scope": "FUNDFLOW", "form_extra": {"business_note": "凭据2"}})
    assert bypass.status_code == 422, bypass.text
    explicit_scope = seeded_client.put(f"/api/cashflows/{flow_id}", headers=headers, json={**payload, "form_extra_scope": "STUDIOEXP", "form_extra": {"studio_note": "凭据3"}})
    assert explicit_scope.status_code == 422, explicit_scope.text
    saved = seeded_client.put(f"/api/cashflows/{flow_id}", headers=headers, json={**payload, "form_extra": {"studio_note": "凭据3"}})
    assert saved.status_code == 200, saved.text
    assert saved.json()["form_extra"] == {"studio_note": "凭据3"}
    reverse = seeded_client.post(f"/api/cashflows/{flow_id}/reverse", headers=headers, json={
        "reversed_on": TODAY.isoformat(), "reason": "登记错误", "form_extra_scope": "STUDIOREV",
    })
    assert reverse.status_code == 404
    flow = seeded_db.get(Cashflow, flow_id, populate_existing=True)
    assert flow.deleted_at is None
    assert flow.form_extra == {"studio_note": "凭据3"}


def test_studio_dictionary_codes_survive_create_edit_and_filter(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from scripts.test_example_seed import seed_example_catalog

    seed_catalog(seeded_db, actor="pytest")
    seed_example_catalog(seeded_db)
    seeded_db.commit()
    payload = {
        "pool_id": _pool(seeded_db).id, "occurred_on": TODAY.isoformat(),
        "direction": "OUT", "ledger_type": "STUDIO", "accounting_attribute": "OPERATING_EXPENSE",
        "category": "studio_expense_item_01", "amount": "120.00",
    }
    created = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert created.status_code == 201, created.text
    assert created.json()["category"] == "studio_expense_item_01"
    saved = seeded_client.put(f"/api/cashflows/{created.json()['id']}", headers=headers,
                              json={**payload, "amount": "150.00"})
    assert saved.status_code == 200, saved.text
    assert saved.json()["category"] == "studio_expense_item_01"
    summary = _summary(seeded_client, headers, category="studio_expense_item_01")
    assert summary["count"] == 1
    assert Decimal(summary["expense"]) == Decimal("150.00")


def test_studio_custom_fields_round_trip_through_list_and_edit(seeded_client, seeded_db, headers):
    create_order_form_field(seeded_db, order_type_code="STUDIOEXP", field_key="receipt",
                            label="凭据", required=False, actor="pytest")
    seeded_db.commit()
    payload = {"pool_id": _pool(seeded_db).id, "occurred_on": TODAY.isoformat(),
               "ledger_type": "STUDIO", "direction": "OUT", "accounting_attribute": "OPERATING_EXPENSE",
               "category": "房租", "amount": "120", "form_extra": {"receipt": "单据A"}}
    created = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert created.status_code == 201, created.text
    item = _summary(seeded_client, headers)["items"][0]
    assert item["form_extra"] == {"receipt": "单据A"}
    listing = seeded_client.get("/api/cashflows", headers=headers, params={"keyword": item["flow_no"]})
    assert listing.status_code == 200, listing.text
    assert listing.json()["items"][0]["form_extra"] == {"receipt": "单据A"}
    saved = seeded_client.put(f"/api/cashflows/{item['id']}", headers=headers,
                              json={**payload, "amount": "150", "form_extra": item["form_extra"]})
    assert saved.status_code == 200, saved.text
    assert saved.json()["form_extra"] == {"receipt": "单据A"}
    assert _summary(seeded_client, headers)["items"][0]["form_extra"] == {"receipt": "单据A"}


def test_edit_studio_cashflow_saves_operator_and_rejects_invalid_operator(seeded_client, seeded_db, headers):
    flow = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="120")
    payload = {
        "pool_id": flow.pool_id,
        "occurred_on": TODAY.isoformat(),
        "direction": "OUT",
        "ledger_type": "STUDIO",
        "accounting_attribute": "OPERATING_EXPENSE",
        "category": "房租",
        "amount": "150.00",
        "note": "调整",
        "operator_user_ids": [1, 2],
    }
    response = seeded_client.put(f"/api/cashflows/{flow.id}", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["operator_user_ids"] == [1, 2]
    assert _summary(seeded_client, headers)["items"][0]["operator_user_ids"] == [1, 2]
    audit = seeded_db.scalar(select(AuditLog).where(
        AuditLog.entity_type == "cashflow", AuditLog.entity_id == flow.flow_no,
        AuditLog.action == "CASHFLOW_UPDATE",
    ))
    assert audit is not None
    assert audit.before_json["operator_user_ids"] is None
    assert audit.after_json["operator_user_ids"] == [1, 2]

    response = seeded_client.put(
        f"/api/cashflows/{flow.id}", headers=headers,
        json={**payload, "operator_user_ids": [999999], "amount": "999"},
    )
    assert response.status_code == 422, response.text
    saved = _summary(seeded_client, headers)["items"][0]
    assert saved["operator_user_ids"] == [1, 2]
    assert Decimal(saved["amount"]) == Decimal("150.00")


def test_reversed_flag_survives_date_direction_and_page_filters(seeded_client, seeded_db, headers):
    reversed_flow = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="100")
    live_flow = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="200")
    reverse_cashflow(seeded_db, reversed_flow.id, reversed_on=TODAY + timedelta(days=1), actor="pytest", reason="登记有误")
    params = {"occurred_from": TODAY.isoformat(), "occurred_to": TODAY.isoformat()}
    studio = _summary(seeded_client, headers, **params)
    by_no = {item["flow_no"]: item for item in studio["items"]}
    assert by_no[reversed_flow.flow_no]["is_reversed"] is True
    assert by_no[live_flow.flow_no]["is_reversed"] is False
    listing = seeded_client.get("/api/cashflows", headers=headers, params={**params, "direction": "OUT", "keyword": reversed_flow.flow_no, "limit": 1})
    assert listing.status_code == 200, listing.text
    assert listing.json()["items"][0]["is_reversed"] is True


def test_reversal_offsets_expense_and_income(seeded_client, seeded_db, headers):
    """工作室手工收支冲销后，冲销流水应留在工作室账簿并反向抵消，净额归零。"""
    expense = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="100")
    income = _flow(seeded_db, direction="IN", attribute="SELF_REVENUE", amount="250")

    before = _summary(seeded_client, headers)
    assert Decimal(before["expense"]) == Decimal("100.00")
    assert Decimal(before["income"]) == Decimal("250.00")

    rev_expense = reverse_cashflow(
        seeded_db, expense.id, reversed_on=TODAY, actor="pytest", reason="支出录错冲销"
    )
    rev_income = reverse_cashflow(
        seeded_db, income.id, reversed_on=TODAY, actor="pytest", reason="收入录错冲销"
    )
    # 冲销流水继承原流水账簿（STUDIO），而不是落到默认 BUSINESS。
    assert rev_expense.ledger_type == "STUDIO"
    assert rev_income.ledger_type == "STUDIO"

    after = _summary(seeded_client, headers)
    assert Decimal(after["expense"]) == Decimal("0.00")
    assert Decimal(after["income"]) == Decimal("0.00")
    assert Decimal(after["net"]) == Decimal("0.00")
    # 明细与汇总同源：两条原流水 + 两条冲销都计入笔数（毛额呈现）。
    numbers = {item["flow_no"] for item in after["items"]}
    assert {expense.flow_no, income.flow_no, rev_expense.flow_no, rev_income.flow_no} <= numbers
    assert after["count"] == 4


def test_category_filter_includes_reversals_of_that_category(seeded_client, seeded_db, headers):
    rent = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="100", category="房租")
    sale = _flow(seeded_db, direction="IN", attribute="SELF_REVENUE", amount="250", category="货款")
    rent_reverse = reverse_cashflow(seeded_db, rent.id, reversed_on=TODAY + timedelta(days=1), actor="pytest", reason="冲销房租")
    sale_reverse = reverse_cashflow(seeded_db, sale.id, reversed_on=TODAY + timedelta(days=1), actor="pytest", reason="冲销货款")

    rent_result = _summary(seeded_client, headers, category="房租", limit=1)
    assert [item["flow_no"] for item in rent_result["items"]] == [rent_reverse.flow_no]
    assert rent_result["count"] == 2
    assert (rent_result["count_in"], rent_result["count_out"]) == (0, 2)
    assert Decimal(rent_result["expense"]) == Decimal("0.00")
    sale_result = _summary(seeded_client, headers, category="货款")
    assert {item["flow_no"] for item in sale_result["items"]} == {sale.flow_no, sale_reverse.flow_no}
    assert (sale_result["count_in"], sale_result["count_out"]) == (2, 0)
    assert Decimal(sale_result["income"]) == Decimal("0.00")
    next_day = _summary(seeded_client, headers, category="房租", occurred_from=(TODAY + timedelta(days=1)).isoformat())
    assert [item["flow_no"] for item in next_day["items"]] == [rent_reverse.flow_no]
    assert (next_day["count_in"], next_day["count_out"]) == (0, 1)
    assert Decimal(next_day["expense"]) == Decimal("-100.00")


def test_business_reversal_not_in_studio_scope(seeded_client, seeded_db, headers):
    """业务账簿手工流水被冲销，冲销流水不进工作室面板（账簿隔离）。"""
    biz = create_cashflow(
        seeded_db, pool_id=_pool(seeded_db).id, occurred_on=TODAY, direction="OUT",
        ledger_type="BUSINESS", accounting_attribute="OPERATING_EXPENSE",
        category="房租", amount=Decimal("300"), actor="pytest",
    )
    rev = reverse_cashflow(
        seeded_db, biz.id, reversed_on=TODAY, actor="pytest", reason="业务支出冲销"
    )
    assert rev.ledger_type == "BUSINESS"

    payload = _summary(seeded_client, headers)
    assert payload["items"] == []
    assert Decimal(payload["expense"]) == Decimal("0.00")
    assert Decimal(payload["net"]) == Decimal("0.00")


def test_studio_deletion_removes_amount_from_original_period(seeded_client, seeded_db, headers):
    removed = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="1000")
    kept = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="2000")
    removed.deleted_at = datetime(2026, 11, 1)
    seeded_db.flush()

    params = {"occurred_from": TODAY.isoformat(), "occurred_to": TODAY.isoformat()}
    studio = _summary(seeded_client, headers, **params)
    assert [row["id"] for row in studio["items"]] == [kept.id]
    assert studio["count"] == 1
    assert (Decimal(studio["income"]), Decimal(studio["expense"]), Decimal(studio["net"])) == (0, 2000, -2000)

    listing = seeded_client.get("/api/cashflows", headers=headers, params=params)
    assert listing.status_code == 200, listing.text
    page = listing.json()
    assert [row["id"] for row in page["items"]] == [kept.id]
    assert (page["total"], Decimal(page["total_in"]), Decimal(page["total_out"])) == (1, 0, 2000)

    balance = pool_balance(seeded_db, kept.pool_id)
    assert (balance["income"], balance["expense"], balance["available"]) == (0, 2000, -2000)
    pnl = monthly_pnl_report(seeded_db, from_date=TODAY, to_date=date(2026, 11, 30))
    assert [(row["month"], row["operating_expense"]) for row in pnl["items"]] == [("2026-10", 2000)]


def test_deleted_studio_income_preserves_existing_reconciliation(seeded_client, seeded_db, headers):
    income = _flow(seeded_db, direction="IN", attribute="SELF_REVENUE", amount="90")
    data = {"pool_id": income.pool_id, "reconciled_on": TODAY.isoformat(), "statement_balance": "90",
            "expected_system_balance": "90", "unmatched_flow_ids": [income.id]}
    original = seeded_client.post("/api/reconciliations", headers=headers, json=data)
    assert original.status_code == 201, original.text
    income.deleted_at = datetime(2026, 11, 1)
    seeded_db.flush()

    params = {"pool_id": income.pool_id, "reconciled_on": TODAY.isoformat()}
    preview = seeded_client.get("/api/reconciliations/preview", headers=headers, params=params)
    assert preview.status_code == 200, preview.text
    assert Decimal(preview.json()["system_balance"]) == 0
    existing = seeded_client.get("/api/reconciliations/page", headers=headers, params={"pool_id": income.pool_id})
    assert existing.status_code == 200, existing.text
    snapshot = existing.json()["items"][0]
    assert Decimal(snapshot["system_balance"]) == 90
    assert snapshot["unmatched_flow_ids"] == [income.id]
    invalid = seeded_client.post("/api/reconciliations", headers=headers, json={
        **data, "reconciled_on": (TODAY + timedelta(days=1)).isoformat(), "statement_balance": "0",
    })
    assert invalid.status_code == 422, invalid.text
    assert "未达流水不存在" in invalid.text


def test_replaying_creation_of_deleted_studio_flow_does_not_return_a_live_entry(seeded_client, seeded_db, headers):
    request_headers = {**headers, "Idempotency-Key": uuid4().hex}
    data = {"pool_id": _pool(seeded_db).id, "occurred_on": TODAY.isoformat(), "direction": "OUT",
            "ledger_type": "STUDIO", "category": "房租", "amount": "100"}
    created = seeded_client.post("/api/cashflows", headers=request_headers, json=data)
    assert created.status_code == 201, created.text
    confirmation = {key: data[key] for key in ("pool_id", "occurred_on", "direction", "amount")}
    removed = seeded_client.request("DELETE", f"/api/cashflows/{created.json()['id']}",
                                    headers=headers, json={"expected": confirmation, "expected_revision": created.json()["revision"]})
    assert removed.status_code == 204, removed.text
    replay = seeded_client.post("/api/cashflows", headers=request_headers, json=data)
    assert replay.status_code == 404, replay.text
    assert _summary(seeded_client, headers)["count"] == 0


def test_summary_paginates_items_without_changing_totals(seeded_client, seeded_db, headers):
    first = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="100")
    second = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="200")
    third = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="300")
    first_page = _summary(seeded_client, headers, limit=1)
    assert [item["flow_no"] for item in first_page["items"]] == [third.flow_no]
    assert first_page["count"] == 3
    assert Decimal(first_page["expense"]) == Decimal("600.00")
    assert Decimal(first_page["net"]) == Decimal("-600.00")
    page = _summary(seeded_client, headers, limit=1, offset=1)
    assert [item["flow_no"] for item in page["items"]] == [second.flow_no]
    assert page["count"] == 3
    assert Decimal(page["expense"]) == Decimal("600.00")
    last = _summary(seeded_client, headers, limit=1, offset=2)
    assert [item["flow_no"] for item in last["items"]] == [first.flow_no]


def test_summary_excludes_order_event_flows(seeded_client, seeded_db, headers):
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event
    from app.business.inventory.account_create import create_account

    account = create_account(
        seeded_db,
        game_account="studio-summary-acc",
        actor="pytest",
        business_mode="SELF",
        inventory_type="RECOVERY",
    )
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
    )
    # 订单事件派生的 BUY 流水挂在 order_event_id 上，source 是 ORDER_EVENT。
    post_event(
        seeded_db,
        order.id,
        event_type="BUY",
        amount=Decimal("500"),
        occurred_on=TODAY,
        actor="pytest",
        pool_id=_pool(seeded_db).id,
    )

    payload = _summary(seeded_client, headers)

    assert payload["items"] == []
    assert Decimal(payload["expense"]) == Decimal("0.00")


def test_summary_excludes_order_plain_cashflows(seeded_client, seeded_db, headers):
    """订单普通资金流水（挂 order_id 但无事件/押金/划转）属性命中也不算工作室收支。"""
    from app.business.orders.creation.create import create_order
    from app.business.inventory.account_create import create_account

    account = create_account(
        seeded_db,
        game_account="studio-summary-plain-acc",
        actor="pytest",
        business_mode="SELF",
        inventory_type="RECOVERY",
    )
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
    )
    create_cashflow(
        seeded_db,
        pool_id=_pool(seeded_db).id,
        occurred_on=TODAY,
        direction="OUT",
        accounting_attribute="OPERATING_EXPENSE",
        ledger_type="BUSINESS",
        category="房租",
        amount=Decimal("450"),
        actor="pytest",
        order_id=order.id,
        note="订单普通支出",
    )
    # 真正的工作室手工支出必须仍在：确认过滤只排订单流水、不误伤手工登记。
    _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="90")

    payload = _summary(seeded_client, headers)

    amounts = {Decimal(item["amount"]) for item in payload["items"]}
    assert Decimal("450.00") not in amounts
    assert Decimal("90.00") in amounts
    assert Decimal(payload["expense"]) == Decimal("90.00")
    assert Decimal(payload["net"]) == Decimal("-90.00")


def test_pool_ids_filter(seeded_client, seeded_db, headers):
    other = Pool(
        code="STUDIO-OTHER",
        name="另一工作室",
        status="ACTIVE",
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(other)
    seeded_db.commit()

    mine = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="100")
    create_cashflow(
        seeded_db,
        pool_id=other.id,
        occurred_on=TODAY,
        direction="OUT",
        accounting_attribute="OPERATING_EXPENSE",
        category="房租",
        amount=Decimal("900"),
        actor="pytest",
        note="别的池",
    )

    payload = _summary(seeded_client, headers, pool_ids=str(mine.pool_id))

    assert payload["count"] == 1
    assert Decimal(payload["expense"]) == Decimal("100.00")


def test_pool_ids_rejects_invalid_database_ids(seeded_client, headers):
    """工作室汇总拒绝非整数、越界和混合无效的账户列表。"""
    for pool_ids in ("1,abc", "0", "-1", "2147483648", "1,2147483648"):
        response = seeded_client.get("/api/cashflows/studio-summary", headers=headers, params={"pool_ids": pool_ids})
        assert response.status_code == 422, (pool_ids, response.text)
        assert response.json()["details"] == {"field": "pool_ids", "value": pool_ids}


@pytest.mark.parametrize(("direction", "attribute", "code"), [
    ("OUT", "OPERATING_EXPENSE", "STUDIO_EXPENSE_ITEM"),
    ("IN", "SELF_REVENUE", "STUDIO_INCOME_ITEM"),
])
def test_disabled_studio_category_preserves_history(seeded_db, direction, attribute, code):
    from app.core.errors import Validation
    from app.domain.options import OptionSet
    historical = _flow(seeded_db, direction=direction, attribute=attribute, amount="12", category="item_01")
    seeded_db.add(OptionSet(code=code, label="费用科目", group="BUSINESS", editable=True,
                            options=[{"value": "item_01", "label": "旧费用", "disabled": True}],
                            created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    with pytest.raises(Validation, match="已停用"):
        _flow(seeded_db, direction=direction, attribute=attribute, amount="12", category="item_01")
    assert seeded_db.get(Cashflow, historical.id).category == "item_01"


def test_configured_income_item_label_used_in_cashflow_export(seeded_db):
    from app.domain.options import OptionSet
    from app.settings.lists.services.labels import get_value_labels
    seeded_db.add(OptionSet(code="STUDIO_INCOME_ITEM", label="收入科目", group="FUND", editable=True,
                            options=[{"value": "studio_income_item_03", "label": "服务收入"}],
                            created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    assert get_value_labels(seeded_db, "CASHFLOW")["category"]["studio_income_item_03"] == "服务收入"


@pytest.mark.parametrize(("direction", "attribute", "code"), [
    ("IN", "SELF_REVENUE", "STUDIO_INCOME_ITEM"),
    ("OUT", "OPERATING_EXPENSE", "STUDIO_EXPENSE_ITEM"),
])
def test_used_studio_category_cannot_be_deleted(seeded_db, seeded_client, headers, direction, attribute, code):
    from app.domain.options import OptionSet
    options = [{"value": "used_01", "label": "已使用"}, {"value": "unused_01", "label": "未使用"}]
    seeded_db.add(OptionSet(code=code, label="科目", group="FUND", editable=True, options=options, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    assert seeded_client.get(f"/api/option-sets/{code}", headers=headers).json()["used_values"] == []
    _flow(seeded_db, direction=direction, attribute=attribute, amount="12", category="used_01")
    seeded_db.commit()
    url = f"/api/option-sets/{code}"
    loaded = seeded_client.get(url, headers=headers)
    assert loaded.status_code == 200
    assert loaded.json()["used_values"] == ["used_01"]
    rejected = seeded_client.put(url, headers=headers, json={"options": [options[1]], "expected_options": options})
    assert rejected.status_code in (400, 409, 422)
    assert "使用" in rejected.text
    allowed = seeded_client.put(url, headers=headers, json={"options": [options[0]], "expected_options": options})
    assert allowed.status_code == 200, allowed.text


@pytest.mark.parametrize(("direction", "attribute", "code"), [
    ("IN", "SELF_REVENUE", "STUDIO_INCOME_ITEM"),
    ("OUT", "OPERATING_EXPENSE", "STUDIO_EXPENSE_ITEM"),
])
def test_deleted_studio_category_rejects_new_flows_but_keeps_history(seeded_db, direction, attribute, code):
    from app.core.errors import Validation
    from app.domain.options import OptionSet
    from app.shared.options.option_archive import archive_option_items
    from app.finance.cashflow.writes.studio import update_cashflow
    historical = _flow(seeded_db, direction=direction, attribute=attribute, amount="12", category="old_item_01")
    seeded_db.add(OptionSet(code=code, label="科目", group="FUND", editable=True, options=[], created_by="pytest", updated_by="pytest"))
    archive_option_items(seeded_db, code, [{"value": "old_item_01", "label": "旧科目"}], actor="pytest")
    seeded_db.flush()
    with pytest.raises(Validation, match="已删除"):
        _flow(seeded_db, direction=direction, attribute=attribute, amount="12", category="old_item_01")
    updated = update_cashflow(seeded_db, historical.id, pool_id=historical.pool_id, occurred_on=TODAY,
                              direction=direction, accounting_attribute=attribute, category="old_item_01",
                              amount="15", actor="pytest")
    assert updated.category == "old_item_01"
    assert updated.amount == Decimal("15")


def _prior_profit(db, amount):
    return create_cashflow(db, pool_id=_pool(db).id, occurred_on=TODAY - timedelta(days=60),
                           direction="IN", category="OTHER", amount=amount, ledger_type="STUDIO", actor="pytest")


def test_withdrawal_rejects_capital_only_and_counts_losses_across_pools(seeded_db):
    from app.core.errors import Validation
    from app.core.security import CurrentUser, ROLE_SUPER_ADMIN

    user = CurrentUser.build(id=1, username="admin", roles=[ROLE_SUPER_ADMIN])
    primary = _pool(seeded_db)
    other = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE", Pool.id != primary.id))
    def post(pool, category, value, day=TODAY):
        return create_cashflow(seeded_db, pool_id=pool.id, occurred_on=day, direction="IN" if category == "投资款" else "OUT",
                               category=category, amount=value, ledger_type="STUDIO", actor=user.username, user=user)

    post(other, "投资款", "1000")
    with pytest.raises(Validation, match="累计未提取利润"):
        post(other, "利润提取", "0.01")
    _prior_profit(seeded_db, "150")
    post(primary, "房租", "20")
    post(primary, "利润提取", "30")
    post(other, "利润提取", "20", date.today() + timedelta(days=1))
    with pytest.raises(Validation, match="累计未提取利润"):
        post(other, "利润提取", "80.01")
    post(other, "利润提取", "80")
    assert pool_balance(seeded_db, other.id)["available"] == Decimal("920")
    assert monthly_pnl_report(seeded_db)["total"]["operating_profit"] == Decimal("130")


def test_withdrawal_edit_excludes_original_only_and_rechecks_destination(seeded_db, seeded_client, headers):
    from app.core.errors import Validation
    from app.core.security import CurrentUser, ROLE_SUPER_ADMIN
    from app.finance.cashflow.writes.studio import update_cashflow
    from app.finance.write_revisions import studio_revision

    user = CurrentUser.build(id=1, username="admin", roles=[ROLE_SUPER_ADMIN])
    first = _pool(seeded_db)
    other = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE", Pool.id != first.id))
    _prior_profit(seeded_db, "100")
    create_cashflow(seeded_db, pool_id=first.id, occurred_on=TODAY, direction="IN",
                    category="投资款", amount="200", ledger_type="STUDIO", actor=user.username, user=user)
    fields = dict(occurred_on=TODAY, direction="OUT", category="利润提取", actor=user.username, user=user)
    flow = create_cashflow(seeded_db, pool_id=first.id, ledger_type="STUDIO", amount="80", **fields)
    def preview(pool):
        result = seeded_client.get("/api/cashflows/withdrawal-limits", headers=headers,
                                   params={"pool_id": pool.id, "cashflow_id": flow.id})
        assert result.status_code == 200, result.text
        return {key: Decimal(value) for key, value in result.json().items()}

    assert preview(first) == {"available": 300, "unwithdrawn_profit": 100, "max_amount": 100}
    assert preview(other) == {"available": 0, "unwithdrawn_profit": 100, "max_amount": 0}

    def change(pool, value):
        update_cashflow(seeded_db, flow.id, pool_id=pool.id, amount=value, expected_revision=studio_revision(flow), **fields)
    change(first, "100")
    with pytest.raises(Validation, match="账户可用余额"):
        change(other, "1")
    with pytest.raises(Validation, match="累计未提取利润"):
        change(first, "100.01")
    assert (flow.pool_id, flow.amount) == (first.id, Decimal("100"))
    change(first, "75")
    create_cashflow(seeded_db, pool_id=first.id, ledger_type="STUDIO", amount="25", **fields)
    assert pool_balance(seeded_db, first.id)["available"] == Decimal("200")


def test_withdrawal_api_checks_workshop_profit_despite_limited_pool_access(seeded_db, seeded_client, app):
    from app.core.security import CurrentUser, ROLE_SUPER_ADMIN
    from app.settings.auth.session import get_current_user

    primary = _pool(seeded_db)
    other = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE", Pool.id != primary.id))
    root = CurrentUser.build(id=1, username="admin", roles=[ROLE_SUPER_ADMIN])
    _prior_profit(seeded_db, "100")
    original = create_cashflow(seeded_db, pool_id=primary.id, occurred_on=TODAY, direction="OUT", category="利润提取",
                    ledger_type="STUDIO", amount="60", actor=root.username, user=root)
    create_cashflow(seeded_db, pool_id=other.id, occurred_on=TODAY, direction="IN", category="投资款",
                    ledger_type="STUDIO", amount="500", actor=root.username, user=root)
    user = CurrentUser(id=1, username="operator", permissions=frozenset({"studio.withdraw"}), pool_ids=frozenset({other.id}))
    app.dependency_overrides[get_current_user] = lambda: user
    path = "/api/cashflows/withdrawal-limits"
    result = seeded_client.get(path, params={"pool_id": other.id})
    assert result.status_code == 200, result.text
    assert {k: Decimal(v) for k, v in result.json().items()} == {"available": 500, "unwithdrawn_profit": 40, "max_amount": 40}
    assert seeded_client.get(path, params={"pool_id": primary.id}).status_code == 404
    assert seeded_client.get(path, params={"pool_id": other.id, "cashflow_id": original.id}).status_code == 403
    body = {"pool_id": other.id, "occurred_on": TODAY.isoformat(), "ledger_type": "STUDIO",
            "direction": "OUT", "category": "利润提取"}
    key = {"Idempotency-Key": uuid4().hex}
    blocked = seeded_client.post("/api/cashflows", headers=key, json={**body, "amount": "40.01"})
    assert blocked.status_code == 422 and "累计未提取利润" in blocked.text
    assert pool_balance(seeded_db, other.id)["available"] == Decimal("500")
    key = {"Idempotency-Key": uuid4().hex}
    for _ in range(2):
        accepted = seeded_client.post("/api/cashflows", headers=key, json={**body, "amount": "40"})
        assert accepted.status_code == 201, accepted.text
    assert pool_balance(seeded_db, other.id)["available"] == Decimal("460")
    assert Decimal(seeded_client.get(path, params={"pool_id": other.id}).json()["max_amount"]) == 0


def test_withdrawal_edit_does_not_add_back_amount_covered_by_calibration(seeded_db):
    from app.core.errors import Validation
    from app.core.security import CurrentUser, ROLE_SUPER_ADMIN
    from app.domain.trade_models.cashflow import Reconciliation
    from app.finance.cashflow.writes.studio import update_cashflow
    from app.finance.write_revisions import studio_revision

    user = CurrentUser.build(id=1, username="admin", roles=[ROLE_SUPER_ADMIN])
    pool = _pool(seeded_db)
    _prior_profit(seeded_db, "200")
    fields = dict(pool_id=pool.id, occurred_on=TODAY, direction="OUT", category="利润提取", actor=user.username, user=user)
    flow = create_cashflow(seeded_db, ledger_type="STUDIO", amount="20", **fields)
    seeded_db.add(Reconciliation(
        pool_id=pool.id, reconciled_on=TODAY, account_label=pool.name, statement_balance=30, system_balance=180,
        difference=-150, calibration_flow_ids=[flow.id], adjust_balance=True, status="RESOLVED",
        created_by="pytest", updated_by="pytest",
    ))
    seeded_db.flush()
    assert pool_balance(seeded_db, pool.id)["available"] == Decimal("30")
    with pytest.raises(Validation, match="账户可用余额"):
        update_cashflow(seeded_db, flow.id, amount="30.01", expected_revision=studio_revision(flow), **fields)
    assert flow.amount == Decimal("20")


def test_studio_investment_increases_cash_without_operating_income(seeded_db):
    from app.core.security import CurrentUser
    from app.finance.cashflow.reads.studio import studio_summary

    pool = _pool(seeded_db)
    user = CurrentUser.build(id=1, username="admin", roles=["CUSTOM_SUPER_ADMIN"])
    before = monthly_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)
    create_cashflow(seeded_db, pool_id=pool.id, occurred_on=TODAY, direction="IN",
                    category="投资款", amount="100000", ledger_type="STUDIO", note="投资款",
                    actor=user.username, user=user)
    seeded_db.flush()
    assert pool_balance(seeded_db, pool.id)["available"] == Decimal("100000")
    _prior_profit(seeded_db, "1200")
    create_cashflow(seeded_db, pool_id=pool.id, occurred_on=TODAY, direction="OUT",
                    category="利润提取", amount="1200", ledger_type="STUDIO", actor=user.username, user=user)
    for category in (None, "投资款", "利润提取"):
        summary = studio_summary(seeded_db, category=category, occurred_from=TODAY)
        assert summary["items"] == []
        assert all(Decimal(summary[key]) == 0 for key in ("income", "expense", "net", "count", "count_in", "count_out"))
    assert pool_balance(seeded_db, pool.id)["available"] == Decimal("100000")
    from app.operations.reports.investment import investment_report
    report = investment_report(seeded_db, from_date=TODAY, to_date=TODAY, user=user)
    assert report["total"] == {"investment": Decimal("100000"), "withdrawal": Decimal("1200"), "operating_profit": 0, "net_profit": 0}
    assert monthly_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY) == before


def test_capital_permissions_are_separate_and_protected(seeded_db):
    from app.core.errors import PermissionDenied
    from app.core.security import CurrentUser, ROLE_PERMISSIONS, ROLE_SUPER_ADMIN
    from app.finance.cashflow.writes.studio import _assert_editable_studio_cashflow
    from app.finance.studio_import.service import references
    from app.settings.users._validation import protect_capital_account

    admin = CurrentUser.build(id=1, username="ordinary", roles=["ADMIN"])
    root = CurrentUser.build(id=2, username="admin", roles=[ROLE_SUPER_ADMIN])
    assert root.is_admin and root.is_super_admin and not admin.is_super_admin
    with pytest.raises(PermissionDenied):
        protect_capital_account(seeded_db, admin, role=ROLE_SUPER_ADMIN)
    pool = _pool(seeded_db)
    _prior_profit(seeded_db, "123")
    for category, direction, permission in [("投资款", "IN", "studio.invest"), ("利润提取", "OUT", "studio.withdraw")]:
        assert [role for role, grants in ROLE_PERMISSIONS.items() if permission in grants] == [ROLE_SUPER_ADMIN]
        assert category not in references(seeded_db, admin).categories[direction]
        assert category not in references(seeded_db, root).categories[direction]
        values = dict(pool_id=pool.id, occurred_on=TODAY, direction=direction, ledger_type="STUDIO",
                      amount="123", category=category, actor="pytest")
        with pytest.raises(PermissionDenied):
            create_cashflow(seeded_db, user=admin, **values)
        flow = create_cashflow(seeded_db, user=root, **values)
        seeded_db.flush()
        for action in ("编辑", "删除"):
            with pytest.raises(PermissionDenied):
                _assert_editable_studio_cashflow(seeded_db, flow.id, admin, action=action)
        assert monthly_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)["items"] == []


def test_profit_withdrawal_debits_selected_account_only_without_profit_change(seeded_db):
    from app.core.errors import Validation
    from app.core.security import CurrentUser, ROLE_SUPER_ADMIN

    user = CurrentUser.build(id=1, username="admin", roles=[ROLE_SUPER_ADMIN])
    pools = list(seeded_db.scalars(select(Pool).where(Pool.status == "ACTIVE").order_by(Pool.id)))[:2]
    assert len(pools) == 2
    _prior_profit(seeded_db, "200")
    with pytest.raises(Validation, match="账户可用余额"):
        create_cashflow(seeded_db, pool_id=pools[1].id, occurred_on=TODAY, direction="OUT",
                        category="利润提取", amount="0.01", ledger_type="STUDIO", actor=user.username, user=user)
    create_cashflow(seeded_db, pool_id=pools[1].id, occurred_on=TODAY, direction="IN",
                    category="投资款", amount="123.45", ledger_type="STUDIO", actor=user.username, user=user)
    before = monthly_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)
    create_cashflow(seeded_db, pool_id=pools[1].id, occurred_on=TODAY, direction="OUT",
                    category="利润提取", amount="123.45", ledger_type="STUDIO", actor=user.username, user=user)
    seeded_db.flush()
    assert [pool_balance(seeded_db, p.id)["available"] for p in pools] == [Decimal("200"), 0]
    assert monthly_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY) == before



@pytest.mark.parametrize("grant", ["investment.read", "studio.invest", "studio.withdraw", "studio.create", "report.read"])
def test_investment_permissions_are_independent(seeded_db, seeded_client, app, grant):
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    pool = _pool(seeded_db)
    _prior_profit(seeded_db, "10")
    user = CurrentUser(id=1, username="capital-operator", permissions=frozenset({grant}),
                       pool_ids=frozenset({pool.id}))
    app.dependency_overrides[get_current_user] = lambda: user
    report = seeded_client.get("/api/reports/investment")
    assert report.status_code == (200 if grant == "investment.read" else 403)
    preview = seeded_client.get("/api/cashflows/withdrawal-limits", params={"pool_id": pool.id})
    assert preview.status_code == (200 if grant == "studio.withdraw" else 403)
    for category, direction, permission in [("投资款", "IN", "studio.invest"), ("利润提取", "OUT", "studio.withdraw"),
                                            ("OTHER", "IN", "studio.create")]:
        body = {"pool_id": pool.id, "occurred_on": TODAY.isoformat(), "direction": direction,
                "ledger_type": "STUDIO", "category": category, "amount": "10"}
        key = {"Idempotency-Key": uuid4().hex}
        result = seeded_client.post("/api/cashflows", json=body, headers=key)
        assert result.status_code == (201 if grant == permission else 403), result.text
        confirmed = seeded_client.post("/api/cashflows/confirmation", json=body, headers=key)
        assert confirmed.status_code == (200 if grant == permission else 403), confirmed.text


def test_studio_comparison_configured_period_matches_details(seeded_client, seeded_db, headers, monkeypatch):
    from app.domain.options import OptionSet
    from app.finance.cashflow.reads import studio_comparison

    class ReportDate(date):
        @classmethod
        def today(cls):
            return cls(2026, 3, 5)

    monkeypatch.setattr(studio_comparison, "date", ReportDate)
    config = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_PERIOD"))
    if config is None:
        config = OptionSet(code="BUSINESS_PERIOD", label="业务期间", created_by="pytest", updated_by="pytest")
        seeded_db.add(config)
    config.options = [{"value": "start_day", "label": "31"}]
    monkeypatch.setitem(globals(), "TODAY", date(2026, 2, 27))
    prior = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="25.10")
    monkeypatch.setitem(globals(), "TODAY", date(2026, 2, 28))
    payroll = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="90", category="工资扣款退回")
    payroll.entry_source = "PAYROLL"
    current = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="70.20")
    reversal = reverse_cashflow(seeded_db, prior.id, reversed_on=TODAY, actor="pytest", reason="历史更正")
    _flow(seeded_db, direction="IN", attribute="SELF_REVENUE", amount="11", category="货款")
    seeded_db.commit()
    response = seeded_client.get("/api/cashflows/studio-comparison", headers=headers)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["current"] == {"from_date": "2026-02-28", "to_date": "2026-03-30"}
    assert result["previous"] == {"from_date": "2026-01-31", "to_date": "2026-02-27"}
    rows = {(r["category"], r["direction"]): r for r in result["items"]}
    assert not any(category == "工资扣款退回" for category, _ in rows)
    rent = rows["房租", "OUT"]
    assert [Decimal(rent[k]) for k in ("current", "previous", "change")] == list(map(Decimal, ("45.10", "25.10", "20.00")))
    assert Decimal(rows["货款", "IN"]["previous"]) == 0
    details = _summary(seeded_client, headers, category="房租", effective_direction="OUT",
                       occurred_from="2026-02-28", occurred_to="2026-03-30")
    assert Decimal(details["expense"]) == Decimal(rent["current"])
    assert {r["flow_no"] for r in details["items"]} == {current.flow_no, reversal.flow_no}


def test_studio_omitted_note_preserves_text_but_null_clears(seeded_client, seeded_db, headers):
    """停用备注后改金额不丢原文，重新启用可主动清空。"""
    flow = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="25")
    flow.note = "房租收据"
    seeded_db.flush()
    data = {"pool_id": flow.pool_id, "occurred_on": TODAY.isoformat(), "direction": "OUT",
            "accounting_attribute": "OPERATING_EXPENSE", "category": "房租", "amount": "30"}
    url = f"/api/cashflows/{flow.id}"
    saved = seeded_client.put(url, headers=headers, json=data)
    assert saved.status_code == 200 and saved.json()["note"] == "房租收据"
    cleared = seeded_client.put(url, headers=headers, json={**data, "note": None})
    assert cleared.status_code == 200 and cleared.json()["note"] is None


def test_studio_category_rollup_moves_with_edits_and_matches_raw_pagination(seeded_db, monkeypatch):
    """修改分类后旧科目清零，按科目汇总不受分页影响，缺少日额时明细结果一致。"""
    from app.domain.trade_models.cashflow_totals import StudioDailyTotal
    from app.finance.cashflow.reads import studio_rollup
    from app.finance.cashflow.reads.studio import studio_summary

    flow = _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="10.20", category="房租")
    _flow(seeded_db, direction="OUT", attribute="OPERATING_EXPENSE", amount="0.30", category="办公")
    flow.category = "办公"
    seeded_db.flush()
    assert studio_rollup.totals_ready(seeded_db)
    assert seeded_db.execute(select(StudioDailyTotal.category, StudioDailyTotal.entries)
                             .where(StudioDailyTotal.entries > 0)).all() == [("办公", 2)]
    assert studio_summary(seeded_db, category="房租")["count"] == 0
    query = dict(category="办公", effective_direction="OUT", limit=1, offset=1)
    page = studio_summary(seeded_db, **query)
    assert len(page["items"]) == 1 and page["count_out"] == 2
    assert page["expense"] == Decimal("10.50")
    monkeypatch.setattr(studio_rollup, "totals_ready", lambda session, *, studio: False)
    assert studio_summary(seeded_db, **query) == page


@pytest.mark.parametrize("refund_only", [True, False])
def test_legacy_payroll_links_protect_studio_and_identify_ledger(seeded_db, seeded_client, headers, refund_only):
    """工资发放关联优先于缺失的来源标记，保护实发、扣款及原笔冲销，普通同类流水仍保留。"""
    from app.domain.payroll import PayrollPayment, PayrollStatement
    from app.finance.payroll.payments import payment_totals

    db = seeded_db
    statement = PayrollStatement(month=date(2026, 9, 16), user_id=1, locked_at=datetime(2026, 10, 16),
                                 snapshot={"user_name": "历史员工"}, created_by="pytest", updated_by="pytest")
    db.add(statement)
    db.flush()
    flows = []
    parts = [("OUT", "工资扣款退回", "30")] if refund_only else [("OUT", "工资", "40"), ("IN", "工资扣款", "10")]
    for direction, category, amount in parts:
        flow = create_cashflow(db, pool_id=1, occurred_on=date(2026, 10, 20), direction=direction, category=category,
                               ledger_type="STUDIO", amount=amount, entry_source="PAYROLL", payroll_generated=True,
                               note="历史发放备注", actor="pytest")
        flow.entry_source = None
        flows.append(flow)
    db.add(PayrollPayment(statement_id=statement.id, cashflow_id=flows[0].id, amount=Decimal("30"),
                          deduction_cashflow_id=None if refund_only else flows[1].id,
                          created_by="pytest", updated_by="pytest"))
    ordinary = _flow(db, direction="OUT", attribute="OPERATING_EXPENSE", amount="5", category=parts[0][1])
    db.flush()
    before = pool_balance(db, 1)["available"]
    ledger = {entry["id"]: entry for entry in seeded_client.get("/api/cashflows", headers=headers).json()["items"]}
    assert ledger[ordinary.id]["entry_source"] != "PAYROLL"
    for flow in flows:
        item = ledger[flow.id]
        assert (item["entry_source"], item["payroll_month"], item["payroll_user_id"]) == ("PAYROLL", "2026-09", 1)
        assert item["payroll_user_name"] and item["note"] == "历史发放备注"
        path = f"/api/cashflows/{flow.id}"
        expected = {key: item[key] for key in ("pool_id", "occurred_on", "direction", "amount")}
        deleted = seeded_client.request("DELETE", path, headers=headers,
                                        json={"expected": expected, "expected_revision": item["revision"]})
        assert deleted.status_code == 422 and "工资发放流水已锁定" in deleted.text
        edited = seeded_client.put(path, headers=headers, json={**expected, "direction": "OUT", "category": "房租",
                                   "accounting_attribute": "OPERATING_EXPENSE", "amount": "99", "ledger_type": "STUDIO"})
        assert edited.status_code == 422 and "工资发放流水已锁定" in edited.text
    assert pool_balance(db, 1)["available"] == before
    assert payment_totals(db, statement.id)[0] == 30
    assert Decimal(seeded_client.get("/api/reports/payroll-expenses", headers=headers).json()["total"]["net"]) == 30
    assert monthly_pnl_report(db)["total"]["net_profit"] == -5

    def check_summary():
        panel = _summary(seeded_client, headers, limit=1)
        assert (panel["count"], panel["count_in"], panel["count_out"]) == (1, 0, 1)
        assert Decimal(panel["expense"]) == 5 and Decimal(panel["net"]) == -5
        assert [row["id"] for row in panel["items"]] == [ordinary.id]
        assert _summary(seeded_client, headers, category=parts[0][1])["count"] == 1

    check_summary()
    reversal = reverse_cashflow(db, flows[0].id, reversed_on=date(2026, 11, 1), actor="pytest", reason="历史冲销")
    check_summary()
    reversed_row, = seeded_client.get("/api/cashflows", headers=headers, params={"flow_no": reversal.flow_no}).json()["items"]
    assert reversed_row["entry_source"] == "PAYROLL" and reversed_row["payroll_user_id"] == 1
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    viewer = CurrentUser.build(id=5, username="viewer", roles=["VIEWER"], owner_scope="ALL", pool_ids=frozenset({1}))
    scoped_headers = {"Authorization": f"Bearer {build_access_token(viewer)}"}
    visible = {row["id"]: row for row in seeded_client.get("/api/cashflows", headers=scoped_headers).json()["items"]}
    for flow in [*flows, reversal]:
        row = visible[flow.id]
        assert row["entry_source"] == "PAYROLL"
        assert all(row[key] is None for key in ("note", "payroll_user_id", "payroll_user_name", "payroll_month"))
    search = seeded_client.get("/api/cashflows", headers=scoped_headers, params={"keyword": "历史发放备注"})
    assert search.json()["items"] == []
    db.expire_all()
    assert all(flow.entry_source is None for flow in flows)
