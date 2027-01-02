"""EXPORT-01 库存台账导出由服务端按注册列输出。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from contextlib import contextmanager, nullcontext
from openpyxl import load_workbook
import csv
import io
import json
import pytest
from types import SimpleNamespace
from sqlalchemy import event as sqlalchemy_event, text
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.shared.order_detail.view import execution, execution_export
from app.business.inventory.account_create import create_account
from app.business.inventory_ledger import inventory_ledger_export as inventory_export
from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentDisposition
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.shared.audit import record_audit


def test_visible_order_and_inventory_exports_show_customer_roles(seeded_client, headers, seeded_db):
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.domain.parties import OrderCustomerRole

    account = create_account(seeded_db, game_account="customer-export-test", game_type="原神", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    seller = create_customer(seeded_db, display_name="卖家甲", actor="pytest")
    buyer = create_customer(seeded_db, display_name="买家乙", actor="pytest")
    seeded_db.add_all([OrderCustomerRole(order_id=order.id, customer_id=seller.id, role="SELLER"), OrderCustomerRole(order_id=order.id, customer_id=buyer.id, role="BUYER")])
    seeded_db.commit()
    for endpoint in ("/api/orders/export.csv", "/api/stocks/inventory/ledger/export.csv"):
        response = seeded_client.get(endpoint, headers=headers, params={"mode": "visible", "keyword": "customer-export-test"})
        assert response.status_code == 200, response.text
        row = next(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"))))
        assert row["客户"] == "卖家 卖家甲 · 买家 买家乙"
    for mode in ("readable", "full"):
        response = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": mode, "keyword": "customer-export-test"})
        assert response.status_code == 200, response.text
        rows = list(load_workbook(io.BytesIO(response.content), read_only=True)["主订单信息"].values)
        customers = rows[1][rows[0].index("客户")]
        if mode == "readable":
            assert customers == "卖家 卖家甲 · 买家 买家乙"
        else:
            assert json.loads(customers) == [{"name": "卖家甲", "role": "SELLER"}, {"name": "买家乙", "role": "BUYER"}]
            workbook = load_workbook(io.BytesIO(response.content))
            sheet = workbook["主订单信息"]
            sheet.cell(2, rows[0].index("客户") + 1).value = '[{"name":"其他人","role":"SELLER"}]'
            changed = io.BytesIO()
            workbook.save(changed)
            preview = seeded_client.post("/api/order-imports/preview", headers=headers,
                data={"existing": "update", "sections": "cashflows"},
                files={"file": ("订单.xlsx", changed.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
            assert preview.status_code == 200, preview.text
            assert "客户与系统当前值不一致" in "；".join(preview.json()["rows"][0]["errors"])


def test_inventory_export_uses_latest_sale_after_resale_and_cancellation(seeded_client, headers, seeded_db):
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest",
                         account_snapshot={"game_account": "resale-export"})
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
    for day, amount in [(2, "150"), (4, "180")]:
        sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=amount,
                             occurred_on=date(2026, 10, day), actor="pytest")
        post_event(seeded_db, order.id, event_type="CANCEL", amount=amount, offset_event_id=sale.id,
                   pool_id=sale.pool_id, occurred_on=date(2026, 10, day + 1), actor="pytest", reason="取消售出")
    seeded_db.commit()
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200, detail.text
    sold_at = detail.json()["detail_view"]["lifecycle"]["sold_at"]
    assert sold_at.startswith("2026-10-04T")
    for extension in ("csv", "xlsx"):
        result = seeded_client.get(f"/api/stocks/inventory/ledger/export.{extension}", headers=headers,
                                   params={"mode": "full", **{"keyword": "resale-export"}})
        assert result.status_code == 200, result.text
        if extension == "csv":
            rows = list(csv.DictReader(io.StringIO(result.text.lstrip("\ufeff"))))
        else:
            sheet = list(load_workbook(io.BytesIO(result.content), data_only=True)["库存台账"].values)
            rows = [dict(zip(sheet[0], row)) for row in sheet[1:]]
        assert len(rows) == 1 and rows[0]["出售时间"] == sold_at[:16].replace("T", " ")


def test_inventory_search_and_export_use_game_and_channel_labels(seeded_client, headers, seeded_db):
    from app.domain.foundation import GameTypeOption
    from app.settings.field_definitions.games.game_types import update_game_type
    from sqlalchemy import select

    game = seeded_db.scalar(select(GameTypeOption).where(GameTypeOption.name == "原神"))
    game = update_game_type(seeded_db, game.id, expected={"name": game.name, "sort_order": game.sort_order, "channel_regions": game.channel_regions}, actor="pytest", channel_regions=[{"label": "安卓QQ"}])
    account = create_account(seeded_db, game_account="code-search", game_type=game.value,
                             channel_region=game.channel_regions[0]["value"], business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    seeded_db.commit()
    response = seeded_client.get("/api/stocks/inventory/ledger", headers=headers, params={"keyword": "原神"})
    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    exported = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "full"})
    assert exported.status_code == 200, exported.text
    assert "原神" in exported.text
    assert "安卓QQ" in exported.text
    records = list(csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))))
    assert records[0]["游戏账号/产品"] == "code-search"
    assert game.value not in exported.text
    assert game.channel_regions[0]["value"] not in exported.text

    channel_code = game.channel_regions[0]["value"]
    update_game_type(seeded_db, game.id, expected={"name": game.name, "sort_order": game.sort_order, "channel_regions": game.channel_regions}, actor="pytest", name="原神新版",
                     channel_regions=[{"value": channel_code, "label": "安卓新区"}])
    seeded_db.commit()
    for mode in ("full", "visible"):
        result = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": mode})
        assert result.status_code == 200, result.text
        assert "原神" in result.text
        assert "原神新版" not in result.text
        if mode == "full":
            assert "安卓QQ" in result.text
            assert "安卓新区" not in result.text


def test_visible_inventory_export_uses_configured_columns_and_no_detail_reads(seeded_client, headers, seeded_db, monkeypatch):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    account = create_account(seeded_db, game_account="=visible", game_type="原神", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    create_order_form_field(seeded_db, order_type_code="HS", field_key="trade_role", label="交易角色", field_type="SELECT",
                            options=[{"value": "BUYER", "label": "买家"}], actor="pytest")
    order.form_extra = {"trade_role": "BUYER"}
    seeded_db.flush()
    added = seeded_client.post("/api/list-columns/INVENTORY/custom", headers=headers, json={"source_scope": "HS", "field_key": "trade_role", "label": "交易角色"})
    assert added.status_code == 200, added.text
    columns = added.json()["columns"]
    selected = ["extra:trade_role", "order_no", "account_game_account"]
    columns.sort(key=lambda item: selected.index(item["key"]) if item["key"] in selected else len(selected))
    changed = seeded_client.put("/api/list-columns/INVENTORY", headers=headers, json={"items": [
        {"column_key": item["key"], "is_visible": item["key"] in selected, "sort_order": index * 10}
        for index, item in enumerate(columns)
    ]})
    assert changed.status_code == 200, changed.text
    monkeypatch.setattr(inventory_export, "load_order_execution_batch", lambda *_: pytest.fail("可见列导出不应读取完整详情"))
    response = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "visible"})
    assert response.status_code == 200, response.text
    reader = csv.DictReader(io.StringIO(response.text.lstrip("\ufeff")))
    assert reader.fieldnames == ["交易角色", "订单号", "游戏账号/产品"]
    assert next(reader) == {"交易角色": "买家", "订单号": order.order_no, "游戏账号/产品": "'=visible"}
    assert response.headers["X-Inventory-Detail-Failures"] == "0"


@pytest.mark.parametrize("role,allowed", [("admin", True), ("operator", True), ("finance", True), ("auditor", True), ("viewer", False), ("employee", False)])
def test_inventory_and_order_exports_require_export_permission(seeded_client, role, allowed):
    for path in ("/api/orders/export.csv", "/api/orders/export.xlsx", "/api/stocks/export.csv", "/api/stocks/inventory/ledger/export.csv", "/api/stocks/inventory/ledger/export.xlsx"):
        response = seeded_client.get(path, headers={"X-Dev-User": role}, params={"mode": "full"})
        assert response.status_code == (200 if allowed else 403), (role, path, response.text[:200])


def test_inventory_export_masks_incomplete_finance_for_restricted_pool(seeded_client, seeded_db, monkeypatch):
    from app.settings.auth.session import get_current_user

    account = create_account(seeded_db, game_account="limited-funds", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="123.45", occurred_on=date(2026, 10, 1), actor="pytest")
    reader = CurrentUser.build(id=2, username="limited", roles=["OPERATOR"], owner_scope="ALL", pool_ids=frozenset({2}))
    monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: reader)

    for extension in ("csv", "xlsx"):
        response = seeded_client.get(f"/api/stocks/inventory/ledger/export.{extension}", params={"mode": "full"})
        assert response.status_code == 200
        assert response.headers["X-Inventory-Detail-Failures"] == "0"
        if extension == "csv":
            rows = csv.DictReader(io.StringIO(response.text.lstrip("\ufeff")))
            row = next(item for item in rows if item["订单号"] == order.order_no)
            assert not row["资金明细"]
        else:
            workbook = load_workbook(io.BytesIO(response.content), data_only=True)
            sheet = iter(workbook["库存台账"].values)
            columns = next(sheet)
            row = next(dict(zip(columns, item)) for item in sheet if item[0] == order.order_no)
            assert all(item[0] != order.order_no for item in workbook["资金明细"].values)
        for field in ("支出笔数", "收入笔数", "总支出", "总收入"):
            assert row[field] == "不可用"


def test_export_recovers_when_batch_loading_fails(seeded_client, headers, seeded_db, monkeypatch):
    account = create_account(seeded_db, game_account="export-no-batch-loader", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
    def fail_batch(*_args, **_kwargs):
        raise RuntimeError("批量加载失败")
    monkeypatch.setattr(inventory_export, "load_order_execution_batch", fail_batch)

    response = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "full"})
    assert response.status_code == 200, response.text
    assert response.headers["X-Inventory-Detail-Failures"] == "0"
    rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
    assert next(row for row in rows if row["订单号"] == order.order_no)["支出笔数"] == "1"
    workbook_response = seeded_client.get("/api/stocks/inventory/ledger/export.xlsx", headers=headers, params={"mode": "full"})
    assert workbook_response.status_code == 200
    workbook = load_workbook(io.BytesIO(workbook_response.content), data_only=True)
    assert workbook.sheetnames == ["库存台账", "执行明细", "资金明细"]
    finance = list(workbook["资金明细"].values)
    assert "订单号" in finance[0] and "金额" in finance[0]
    record = dict(zip(finance[0], finance[1]))
    assert record["订单号"] == order.order_no
    assert Decimal(str(record["金额"])) == Decimal("100.00")


def test_inventory_export_excludes_deposit_loss_reclassification(seeded_client, headers, seeded_db):
    from integration.shared.deposit_test_data import deposit_counterparty
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.finance.deposits.lifecycle import lose_deposit, return_deposit
    from app.finance.deposits.writes import create_deposit

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="deposit-export-basis", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id,
                             source_order_id=order.id, amount="1000", paid_on=day, actor="pytest")
    lost = lose_deposit(seeded_db, deposit.id, amount="300", lost_on=day, category="OPERATING_COST", reason="核对", actor="pytest")
    return_deposit(seeded_db, deposit.id, amount="700", released_on=day, actor="pytest")
    seeded_db.commit()
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200, detail.text
    rows = detail.json()["detail_view"]["finance_rows"]
    assert lost.flow_no not in [row["flow_no"] for row in rows]
    assert sorted((row["direction"], Decimal(row["amount"])) for row in rows) == [("支出", Decimal("1000")), ("收入", Decimal("700"))]
    assert Decimal(detail.json()["finance_summary"]["net_amount"]) == Decimal("-300")
    response = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "full"})
    assert response.status_code == 200, response.text
    row = next(item for item in csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))) if item["订单号"] == order.order_no)
    assert Decimal(row["成本"]) == 0
    assert row["支出笔数"] == "1" and row["收入笔数"] == "1"
    assert Decimal(row["总支出"]) == Decimal("1000") and Decimal(row["总收入"]) == Decimal("700")
    xlsx = seeded_client.get("/api/stocks/inventory/ledger/export.xlsx", headers=headers, params={"mode": "full"})
    assert xlsx.status_code == 200, xlsx.text
    records = list(load_workbook(io.BytesIO(xlsx.content), data_only=True)["资金明细"].values)
    flows = [dict(zip(records[0], record)) for record in records[1:]]
    assert len(flows) == 2
    assert lost.flow_no not in [flow["流水号"] for flow in flows]


def test_inventory_export_classifies_rebate_as_finance(seeded_client, headers, seeded_db):
    from app.finance.rebates.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="rebate-finance-export", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="2550", occurred_on=day, actor="pytest")
    create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="30", collected_on=day, actor="pytest")
    seeded_db.commit()

    response = seeded_client.get("/api/stocks/inventory/ledger/export.xlsx", headers=headers, params={"mode": "full"})
    assert response.status_code == 200, response.text
    workbook = load_workbook(io.BytesIO(response.content), data_only=True)
    ledger = seeded_client.get("/api/stocks/inventory/ledger", headers=headers).json()
    item = next(item for item in ledger["items"] if item["account"]["id"] == account.id)
    assert Decimal(item["account"]["actual_cost"]) == Decimal("2520")
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    assert Decimal(detail["account"]["actual_cost"]) == Decimal("2520")
    visible = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "visible"})
    rows = csv.DictReader(io.StringIO(visible.text.lstrip("\ufeff")))
    assert Decimal(next(row["成本"] for row in rows if row["订单号"] == order.order_no)) == Decimal("2520")
    execution = list(workbook["执行明细"].values)
    finance = list(workbook["资金明细"].values)
    execution_rows = [dict(zip(execution[0], row)) for row in execution[1:]]
    finance_rows = [dict(zip(finance[0], row)) for row in finance[1:]]
    assert not any(row["动作"] == "返点" for row in execution_rows)
    assert any(row["类型"] == "返点收入" and Decimal(str(row["金额"])) == Decimal("30.00") for row in finance_rows)


def test_inventory_csv_escapes_formula_like_account_text(monkeypatch):
    account = SimpleNamespace(source_order_no="", business_mode="SELF", inventory_type="RECOVERY", game_type="", game_account=None,
                              camp_account="", stock_no="KU", actual_cost=Decimal("-12.50"), inventory_status="IN_STOCK",
                              inventory_age_days=0, created_by="pytest", channel_region="", bound_phone="",
                              has_secondary=None, account_description="=1+1", account_images=[], note="@SUM(A1)")
    monkeypatch.setattr(inventory_export, "load_order_execution_batch", lambda *_, **_kwargs: [None])
    monkeypatch.setattr(inventory_export, "game_reference_labels", lambda _db: ({}, {}))
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    db = SimpleNamespace(begin_nested=nullcontext)
    csv_text, _ = inventory_export.build_inventory_ledger_csv([(None, SimpleNamespace(id=1, account_snapshot=None))], [account], db=db, user=user)
    row = next(csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff"))))
    assert row["账号描述"] == "'=1+1"
    assert row["备注"] == "'@SUM(A1)"
    assert row["成本"] == "-12.50"


def test_inventory_csv_keeps_other_batches_when_one_detail_fails(monkeypatch, caplog):
    account = SimpleNamespace(source_order_no="", business_mode="SELF", inventory_type="RECOVERY", game_type="", game_account=None,
                              camp_account="", stock_no="KU", actual_cost=Decimal("0"), inventory_status="IN_STOCK",
                              inventory_age_days=0, created_by="pytest", channel_region="", bound_phone="",
                              has_secondary=None, account_description="", account_images=[], note="")
    pairs = [(None, SimpleNamespace(id=i, account_snapshot=None)) for i in range(1001)]
    detail = SimpleNamespace(orders=[], detail_view=None,
                             finance_summary=SimpleNamespace(total_expense=Decimal("7"), total_income=Decimal("8")))
    batches = []

    def load_batch(_db, ids, _user, **_kwargs):
        batches.append(len(ids))
        if ids[0] == 500:
            return [None] * len(ids)
        if ids[0] == 0:
            raise RuntimeError("批量读取失败")
        return [detail] * len(ids)
    def load_one(_db, order_id, _user):
        if order_id == 1:
            raise RuntimeError("单条读取失败")
        return detail
    monkeypatch.setattr(inventory_export, "load_order_execution_batch", load_batch)
    monkeypatch.setattr(inventory_export, "load_order_execution", load_one)
    monkeypatch.setattr(inventory_export, "game_reference_labels", lambda _db: ({}, {}))
    db = SimpleNamespace(begin_nested=nullcontext)
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    csv_text, failed = inventory_export.build_inventory_ledger_csv(pairs, [account] * len(pairs), db=db, user=user)
    rows = list(csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff"))))
    assert batches == [500, 500, 1]
    assert len(rows) == 1001
    assert failed == 501
    assert caplog.messages.count("库存导出逐单回退：批量异常 RuntimeError，批次 500，逐单异常 1") == 1
    assert "批量读取失败" not in caplog.text and "单条读取失败" not in caplog.text
    assert all(row["总收入"] == "不可用" for row in rows[500:1000])
    assert rows[0]["总收入"] == "8"
    assert rows[1]["总收入"] == "不可用"
    assert rows[-1]["总收入"] == "8"


@pytest.mark.parametrize("format_name", ["csv", "xlsx"])
def test_inventory_export_counts_detail_as_failed_when_savepoint_release_fails(monkeypatch, format_name):
    account = SimpleNamespace(source_order_no="", business_mode="SELF", inventory_type="RECOVERY", game_type="", game_account=None,
                              camp_account="", stock_no="KU", actual_cost=Decimal("0"), inventory_status="IN_STOCK",
                              inventory_age_days=0, created_by="pytest", channel_region="", bound_phone="",
                              has_secondary=None, account_description="", account_images=[], note="")
    pairs = [(None, SimpleNamespace(id=i, order_no=f"HS{i}", account_snapshot=None)) for i in (1, 2)]
    detail = SimpleNamespace(orders=[], detail_view=None,
                             finance_summary=SimpleNamespace(total_expense=Decimal("7"), total_income=Decimal("8")))
    calls = 0
    @contextmanager
    def begin_nested():
        nonlocal calls
        calls += 1
        current = calls
        yield
        if current == 2:
            raise RuntimeError("保存点释放失败")
    def fail_batch(*_args, **_kwargs):
        raise RuntimeError("批量读取失败")
    monkeypatch.setattr(inventory_export, "load_order_execution_batch", fail_batch)
    monkeypatch.setattr(inventory_export, "load_order_execution", lambda *_: detail)
    monkeypatch.setattr(inventory_export, "game_reference_labels", lambda _db: ({}, {}))
    db = SimpleNamespace(begin_nested=begin_nested)
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    if format_name == "csv":
        content, failed = inventory_export.build_inventory_ledger_csv(pairs, [account, account], db=db, user=user)
        assert len(list(csv.DictReader(io.StringIO(content.lstrip("\ufeff"))))) == 2
    else:
        content, failed = inventory_export.build_inventory_workbook(pairs, [account, account], db=db, user=user)
        assert load_workbook(io.BytesIO(content), data_only=True)["库存台账"].max_row == 3
    assert failed == 1


def test_inventory_export_batches_order_detail_queries(seeded_client, headers, seeded_db):
    order_numbers = []
    for i in range(5):
        account = create_account(seeded_db, game_account=f"inventory-export-batch-{i}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
        order_numbers.append(order.order_no)
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
    statements, audits, recoveries = [], [], []

    def capture(_conn, _cursor, statement, _parameters, _context, _many):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select") and "from order_events" in sql:
            statements.append(sql)
        if sql.startswith("select") and "from audit_logs" in sql:
            audits.append(sql)
        if sql.startswith("select") and "from installments join order_events" in sql:
            recoveries.append(sql)

    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        response = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "full"})
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert response.status_code == 200, response.text
    assert all(number in response.text for number in order_numbers)
    assert len(statements) <= 4
    assert len(audits) <= 1
    assert len(recoveries) <= 2


@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_inventory_full_export_reuses_account_outputs(seeded_client, headers, seeded_db, monkeypatch, extension):
    account = create_account(seeded_db, game_account="export-shared-account-output", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
    original = execution_export._account_outputs
    calls = []
    def capture(*args, **kwargs):
        calls.append(1)
        return original(*args, **kwargs)
    monkeypatch.setattr(execution_export, "_account_outputs", capture)
    response = seeded_client.get(f"/api/stocks/inventory/ledger/export.{extension}", headers=headers, params={"mode": "full"})
    assert response.status_code == 200, response.text
    assert response.headers["X-Inventory-Detail-Failures"] == "0"
    if extension == "csv":
        rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
        assert next(row for row in rows if row["订单号"] == order.order_no)["支出笔数"] == "1"
    else:
        sheet = list(load_workbook(io.BytesIO(response.content), data_only=True)["资金明细"].values)
        assert any(dict(zip(sheet[0], row))["订单号"] == order.order_no for row in sheet[1:])
    assert calls == []


def test_batch_detail_rejects_mismatched_preloaded_account(seeded_db):
    accounts, orders = [], []
    for i in range(2):
        account = create_account(seeded_db, game_account=f"preloaded-account-{i}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        orders.append(create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id))
        accounts.append(account)
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    wrong = execution_export._account_outputs(seeded_db, [accounts[1]], user, loaded_orders=[orders[1]])[0]
    detail = execution_export.load_order_execution_details_for_export(
        seeded_db, [orders[0].id], user, account_outputs_by_order={orders[0].id: wrong},
    )[0]
    assert detail.account.id == accounts[0].id
    assert detail.account.game_account == "preloaded-account-0"
    assert detail.account.source_order_id == orders[0].id


def test_batch_detail_preserves_duplicate_order_ids_without_single_fallback(seeded_db, monkeypatch):
    account = create_account(seeded_db, game_account="batch-duplicate-order", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    expected = execution.load_order_execution_detail(seeded_db, order.id, user).model_dump(mode="json")
    def unexpected_fallback(*_args, **_kwargs):
        raise RuntimeError("不应退回逐单读取")
    monkeypatch.setattr(execution_export, "load_order_execution_detail", unexpected_fallback)
    details = execution_export.load_order_execution_details_for_export(seeded_db, [order.id, order.id], user)
    assert [detail.model_dump(mode="json") for detail in details] == [expected, expected]


def test_single_detail_reuses_source_order_and_operator_names_like_batch(seeded_db):
    account = create_account(seeded_db, game_account="detail-reuse", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100",
               occurred_on=date(2026, 10, 1), actor="pytest", operator_user_ids=[1])
    order.form_extra = {"business_responsible_ids": [2, 1]}
    seeded_db.flush()
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    queries = []

    def capture(_conn, _cursor, statement, _parameters, _context, _many):
        queries.append(" ".join(statement.lower().split()))

    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        detail = execution.load_order_execution_detail(seeded_db, order.id, user)
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)

    exported = execution_export.load_order_execution_details_for_export(seeded_db, [order.id], user)[0]
    assert detail.account.source_order_id == order.id
    assert detail.account.source_order_no == order.order_no
    assert detail.account.inventory_operator and detail.account.inventory_operator == detail.orders[0].operator
    event = detail.orders[0].events[0]
    assert event.operator == event.cashflows[0].operator == detail.account.inventory_operator.split("、")[-1]
    assert detail.model_dump(mode="json") == exported.model_dump(mode="json")
    assert not any("from orders where orders.account_id in" in sql for sql in queries)
    assert sum("from users where users.id in" in sql for sql in queries) == 1


def test_batch_detail_loads_business_operator_names_once(seeded_db):
    orders = []
    for i in range(3):
        account = create_account(seeded_db, game_account=f"batch-responsible-{i}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
        order.form_extra = {"business_responsible_ids": [1]}
        orders.append(order)
    seeded_db.flush()
    user_queries = []
    def capture(_conn, _cursor, statement, _parameters, _context, _many):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select") and "from users" in sql:
            user_queries.append(sql)
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        details = execution_export.load_order_execution_details_for_export(seeded_db, [order.id for order in orders], user)
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert all(detail is not None for detail in details)
    assert all(detail.account.inventory_operator and detail.account.inventory_operator != "-" for detail in details)
    assert all(detail.account.inventory_operator == detail.orders[0].operator for detail in details)
    assert len(user_queries) == 1


def test_restricted_inventory_batch_does_not_query_account_scope_per_row(seeded_db):
    orders = []
    for i in range(5):
        account = create_account(seeded_db, game_account=f"inventory-scope-batch-{i}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, form_extra={"business_responsible_ids": [1]})
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
        orders.append(order)
    statements = []
    def capture(_conn, _cursor, statement, _parameters, _context, _many):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select") and "from stocks" in sql and "where stocks.id =" in sql:
            statements.append(sql)
    user = CurrentUser.build(id=1, username="restricted", roles=["EMPLOYEE"], owner_scope="SELF")
    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        details = execution_export.load_order_execution_details_for_export(seeded_db, [order.id for order in orders], user)
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert all(detail is not None for detail in details)
    assert len(statements) <= 1


def test_batch_detail_matches_single_order_and_keeps_bad_debt_and_permissions(seeded_db, monkeypatch):
    orders, accounts = [], []
    for i in range(2):
        account = create_account(seeded_db, game_account=f"inventory-parity-{i}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, form_extra={"business_responsible_ids": [i + 1]})
        order.form_extra = {"business_responsible_ids": [i + 1]}
        event, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=str(100 + i * 50), occurred_on=date(2026, 10, 1), actor="pytest")
        record_audit(seeded_db, action="ORDER_UPDATE", entity_type="inventory_event_edit", entity_id=event.id, actor="pytest")
        record_audit(seeded_db, action="ORDER_UPDATE", entity_type="order", entity_id=order.order_no, actor="pytest")
        orders.append(order)
        accounts.append(account)
    inst = Installment(inst_no="EXPORT-BAD-DEBT", order_id=orders[0].id, contract_type="STOCK_SALE", periods=1,
                       bad_debt_amount=Decimal("30"), status="DEFAULTED", created_by="pytest", updated_by="pytest")
    seeded_db.add(inst)
    seeded_db.flush()
    seeded_db.add(InstallmentDisposition(installment_id=inst.id, account_id=accounts[0].id, action="RECOVER",
                                         occurred_on=date(2026, 10, 2), note="坏账", created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    expected = [execution.load_order_execution_detail(seeded_db, order.id, admin).model_dump(mode="json") for order in orders]
    actual = execution_export.load_order_execution_details_for_export(seeded_db, [order.id for order in orders], admin)
    assert [item.model_dump(mode="json") for item in actual] == expected
    # 坏账只是未收应收，不额外构造支出；当前仅有 100 的买入流水。
    assert actual[0].finance_summary.total_expense == Decimal("100")
    assert actual[1].finance_summary.total_expense == Decimal("150")
    restricted = CurrentUser.build(id=1, username="restricted", roles=["EMPLOYEE"], owner_scope="SELF")
    visible = execution.load_order_execution_detail(seeded_db, orders[0].id, restricted).model_dump(mode="json")
    fallback = []

    def reject_fallback(*args, **kwargs):
        fallback.append(True)
        raise AssertionError("不可见订单不得绕过批量权限检查")

    monkeypatch.setattr(execution_export, "load_order_execution_detail", reject_fallback)
    restricted_results = execution_export.load_order_execution_details_for_export(seeded_db, [order.id for order in orders], restricted)
    assert restricted_results[0] is not None
    assert restricted_results[0].model_dump(mode="json") == visible
    assert not fallback
    assert restricted_results[1] is None


def test_batch_detail_keeps_rebate_scope_with_cross_order_historical_reference(seeded_db):
    orders = []
    for i in range(2):
        account = create_account(seeded_db, game_account=f"inventory-rebate-scope-{i}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        orders.append(create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id))
    rebate = RebateRecord(rebate_no="LEGACY-RB-SCOPE", source_order_id=orders[0].id, rebate_type="BUY", channel="卖号返点", amount=Decimal("50"), collected_on=date(2026, 10, 1), created_by="pytest", updated_by="pytest")
    seeded_db.add(rebate)
    seeded_db.flush()
    post_event(seeded_db, orders[1].id, event_type="REBATE", rebate_type="BUY", amount="50", occurred_on=date(2026, 10, 1), actor="pytest", source_type="REBATE", source_id=rebate.rebate_no)
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    expected = execution.load_order_execution_detail(seeded_db, orders[0].id, user)
    actual = execution_export.load_order_execution_details_for_export(seeded_db, [order.id for order in orders], user)[0]
    assert expected.finance_summary.rebate_income == expected.finance_summary.total_income == Decimal("0")
    assert not expected.detail_view.finance_rows
    assert not any(row.category == "REBATE" for row in expected.detail_view.execution_rows)
    assert actual.finance_summary == expected.finance_summary
    assert actual.detail_view == expected.detail_view


def test_batch_detail_reuses_preloaded_data_for_multiple_event_cashflows(seeded_db, monkeypatch):
    orders = []
    for i in range(2):
        account = create_account(seeded_db, game_account=f"inventory-duplicate-flow-{i}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
        event, flow = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
        orders.append(order)
        if i == 0:
            seeded_db.add(Cashflow(flow_no="DUPLICATE-EVENT-FLOW", pool_id=flow.pool_id, occurred_on=flow.occurred_on,
                                   ledger_type=flow.ledger_type, accounting_attribute=flow.accounting_attribute,
                                   category=flow.category, direction=flow.direction, amount=Decimal("15"),
                                   source_type="ORDER_EVENT", source_id=event.event_no, order_id=order.id,
                                   created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    expected = [execution.load_order_execution_detail(seeded_db, order.id, user).model_dump(mode="json") for order in orders]
    original = execution.assemble_order_execution_detail
    calls = []

    def spy(db, order, account, user, **kwargs):
        calls.append((order.id, kwargs.get("preloaded") is None))
        return original(db, order, account, user, **kwargs)

    monkeypatch.setattr(execution_export, "assemble_order_execution_detail", spy)
    actual = execution_export.load_order_execution_details_for_export(seeded_db, [order.id for order in orders], user)
    assert [item.model_dump(mode="json") for item in actual] == expected
    assert actual[0].finance_summary.total_expense == Decimal("115.00")
    assert len(actual[0].orders[0].events[0].cashflows) == 2
    assert calls == [(orders[0].id, False), (orders[1].id, False)]


def test_inventory_batch_loader_splits_501_orders_without_changing_order(seeded_db, monkeypatch):
    calls = []
    monkeypatch.setattr(execution_export, "_visible_order_accounts", lambda db, ids, user: {
        item: (SimpleNamespace(id=item, account_id=item), SimpleNamespace(id=item)) for item in ids
    })
    monkeypatch.setattr(execution_export, "load_relations", lambda db, orders: SimpleNamespace(order_extra_values={}))
    def load_context(db, ids, *, include_contracts=False):
        calls.append(len(ids))
        return SimpleNamespace(events_by_order={})
    monkeypatch.setattr(execution_export, "load_event_context", load_context)
    monkeypatch.setattr(execution_export, "_account_outputs", lambda db, accounts, user, **kwargs: accounts)
    monkeypatch.setattr(execution_export, "noncash_totals_by_order", lambda db, **kwargs: {})
    monkeypatch.setattr(execution_export, "assemble_order_execution_detail", lambda db, order, account, user, **kwargs: order.id)
    user = CurrentUser.build(id=1, username="test", roles=["EMPLOYEE"])
    assert execution_export.load_order_execution_details_for_export(seeded_db, [], user) == []
    assert calls == []
    order_ids = list(range(1, 502))
    assert execution_export.load_order_execution_details_for_export(seeded_db, order_ids, user) == order_ids
    assert calls == [500, 1]


def test_inventory_export_falls_back_per_row_when_batch_prefetch_fails(seeded_client, headers, seeded_db, monkeypatch):
    account = create_account(seeded_db, game_account="inventory-export-fallback", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
    original = execution.load_event_context
    calls = 0

    def fail_once(db, order_ids, *, include_contracts=False):
        nonlocal calls
        calls += 1
        if calls == 1:
            db.execute(text("SELECT 1/0"))
        return original(db, order_ids, include_contracts=include_contracts)

    monkeypatch.setattr(execution_export, "load_event_context", fail_once)
    response = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "full"})
    assert response.status_code == 200, response.text
    assert response.headers["X-Inventory-Detail-Failures"] == "0"
    assert order.order_no in response.text


@pytest.mark.parametrize("persistent", [False, True], ids=["batch-only", "single-also-fails"])
def test_inventory_export_isolates_failed_order_and_recovers_batch_errors(seeded_client, headers, seeded_db, monkeypatch, persistent, caplog):
    orders = []
    for i in range(2):
        account = create_account(seeded_db, game_account=f"inventory-export-row-failure-{i}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
        orders.append(order)
    original = execution.assemble_order_execution_detail

    failures = []

    def fail_one(db, order, account, user, **kwargs):
        if order.id == orders[0].id and (persistent or kwargs.get("preloaded") is not None):
            failures.append(order.id)
            db.execute(text("SELECT 1/0"))
        return original(db, order, account, user, **kwargs)

    monkeypatch.setattr(execution, "assemble_order_execution_detail", fail_one)
    monkeypatch.setattr(execution_export, "assemble_order_execution_detail", fail_one)
    response = seeded_client.get("/api/stocks/inventory/ledger/export.csv", headers=headers, params={"mode": "full"})
    assert response.status_code == 200, response.text
    assert failures
    warnings = [m for m in caplog.messages if m.startswith("库存导出逐单回退")]
    assert len(warnings) == 1
    assert warnings[0].endswith(f"逐单异常 {int(persistent)}")
    assert "SELECT 1/0" not in warnings[0]
    assert response.headers["X-Inventory-Detail-Failures"] == ("1" if persistent else "0")
    rows = {row["订单号"]: row for row in csv.DictReader(io.StringIO(response.text.lstrip("\ufeff")))}
    assert rows[orders[0].order_no]["支出笔数"] == ("不可用" if persistent else "1")
    assert rows[orders[1].order_no]["支出笔数"] == "1"
    assert seeded_db.execute(text("SELECT 1")).scalar_one() == 1


def test_batch_permission_sql_failure_does_not_lose_other_rows(seeded_db, monkeypatch):
    orders = []
    for i in range(2):
        account = create_account(seeded_db, game_account=f"inventory-validation-failure-{i}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        orders.append(create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id))
    admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    original = execution.get_order

    def fail_batch(db, _order_ids, _user):
        db.execute(text("SELECT 1/0"))
    monkeypatch.setattr(execution_export, "_visible_order_accounts", fail_batch)

    def fail_one(db, order_id, user):
        if order_id == orders[1].id:
            db.execute(text("SELECT 1/0"))
        return original(db, order_id, user)

    monkeypatch.setattr(execution, "get_order", fail_one)
    results = execution_export.load_order_execution_details_for_export(seeded_db, [order.id for order in orders], admin)
    assert results[0] is not None
    assert results[1] is None
    assert seeded_db.execute(text("SELECT 1")).scalar_one() == 1


def test_inventory_list_and_exports_forward_the_same_filters(seeded_client, headers, monkeypatch):
    from app.business.inventory.inventory import inventory_ledger

    seen = []
    def spy(db, **kwargs):
        seen.append(kwargs.copy())
        return inventory_ledger(db, **kwargs)
    monkeypatch.setattr("app.business.inventory_ledger.inventory_ledger_router.query_inventory_ledger", spy)
    params = {
        "business_mode": "SELF", "inventory_type": "RECOVERY", "game_type": "game_01",
        "keyword": "example", "date_from": "2026-01-01", "date_to": "2026-12-31",
        "inventory_operator_ids": [1, 2], "age_gt_days": 30, "sort_desc": False,
    }
    for path in ("/api/stocks/inventory/ledger", "/api/stocks/inventory/ledger/export.csv", "/api/stocks/inventory/ledger/export.xlsx"):
        response = seeded_client.get(path, headers=headers, params={"mode": "full", **params})
        assert response.status_code == 200, response.text
        if path.endswith(".csv"):
            assert response.headers["content-type"].startswith("text/csv")
            assert response.headers["content-disposition"].startswith("attachment;")
            assert response.text.startswith("\ufeff订单号,业务,类型")
    assert [item["limit"] for item in seen] == [10, None, None]
    comparable = [{key: value for key, value in item.items() if key not in {"limit", "offset", "user", "include_images"}} for item in seen]
    assert comparable[0] == comparable[1] == comparable[2]
    assert comparable[0]["inventory_operator_ids"] == [1, 2]


@pytest.mark.parametrize("path", [
    "/api/orders/export.csv", "/api/orders/export.xlsx",
    "/api/stocks/inventory/ledger/export.csv", "/api/stocks/inventory/ledger/export.xlsx",
])
def test_ledger_export_requires_mode(seeded_client, headers, path):
    """四个导出入口要求 mode，库存工作簿还拒绝 visible。"""
    cases = [{}]
    if path == "/api/stocks/inventory/ledger/export.xlsx":
        cases.append({"mode": "visible"})
    for params in cases:
        response = seeded_client.get(path, headers=headers, params=params)
        assert response.status_code == 422, response.text
        assert {e["field"] for e in response.json()["details"]["errors"]} == {"mode"}
