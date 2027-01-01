"""API-01 合约列表、客户检索、合计与导出的一致性。"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest

from app.business.installments.queries.details import list_installment_details
from app.business.installments.queries.order_context import installment_order_context
from app.business.installments.dispositions.cancel import cancel_installment as inst_cancel
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.creation.create import create_order
from integration.shared.installment_service_data import TODAY, _account, _buy, _contract, _order
from integration.shared.query_counts import count_selects


def test_installments_page_limits_results_and_preserves_total(seeded_client, seeded_db, headers):
    contracts = [_contract(seeded_db, _order(seeded_db).id) for _ in range(11)]
    contracts[0].status = "CANCELLED"
    seeded_db.flush()

    with count_selects(seeded_db) as queries:
        first = seeded_client.get("/api/installments", params={"limit": 2, "offset": 0, "sort_desc": "true"}, headers=headers)
    assert first.status_code == 200, first.text
    assert first.json()["total"] == 11
    assert [item["id"] for item in first.json()["items"]] == [contracts[10].id, contracts[9].id]
    assert first.json()["items"][0]["schedules"]
    # 列表页和总笔数只执行一次合约筛选，排除后续按本页 ID 批量读取的明细。
    assert sum(n for (sql, _), n in queries.items() if "from installments join orders" in " ".join(sql.lower().split())) == 1
    second = seeded_client.get("/api/installments", params={"limit": 2, "offset": 10, "sort_desc": "true"}, headers=headers)
    assert [item["id"] for item in second.json()["items"]] == [contracts[0].id]
    ascending = seeded_client.get("/api/installments", params={"limit": 2, "sort_desc": "false", "status": "PENDING"}, headers=headers)
    assert ascending.json()["total"] == 10
    assert [item["id"] for item in ascending.json()["items"]] == [contracts[1].id, contracts[2].id]
    past_end = seeded_client.get("/api/installments", params={"offset": 10, "status": "PENDING"}, headers=headers)
    assert past_end.json()["items"] == [] and past_end.json()["total"] == 10
    empty = seeded_client.get("/api/installments", params={"inst_no": "NO-SUCH-CONTRACT"}, headers=headers)
    assert empty.json()["items"] == [] and empty.json()["total"] == 0
    exported = seeded_client.get("/api/installments/export.csv", headers=headers)
    assert exported.status_code == 200, exported.text
    assert all(contract.inst_no in exported.text for contract in contracts)


def test_installment_export_translates_custom_option_without_changing_text(seeded_client, seeded_db, headers):
    import csv
    import io
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(
        order_type_code="INVCANCEL", field_key="reason_choice", label="原因选项",
        field_type="SELECT", options=[{"value": "SELF", "label": "自定义选项"}],
        is_custom=True, is_active=True, created_by="pytest", updated_by="pytest",
    ))
    contract = _contract(seeded_db, _order(seeded_db).id)
    contract.form_extra = {"reason_choice": "SELF", "free_note": "SELF"}
    seeded_db.commit()
    created = seeded_client.post("/api/list-columns/INSTALLMENT/custom", headers=headers,
                                 json={"source_scope": "INVCANCEL", "field_key": "reason_choice", "label": "原因选项"})
    assert created.status_code == 200, created.text

    response = seeded_client.get("/api/installments/export.csv", headers=headers)
    assert response.status_code == 200, response.text
    rows = csv.DictReader(io.StringIO(response.text.lstrip("\ufeff")))
    row = next(item for item in rows if item["合约号"] == contract.inst_no)
    assert row["操作扩展字段"] == "reason_choice：自定义选项；free_note：SELF"


def test_installment_export_reuses_detail_queries_and_preserves_schedule_content(seeded_client, seeded_db, headers):
    import csv
    import io
    from sqlalchemy import event

    account = _account(seeded_db, "export-installment-account")
    account.pending_order_type = "TH"
    order = _order(seeded_db, account_id=account.id)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="200")
    statements = []
    connection = seeded_db.connection()
    def observe(_conn, _cursor, statement, _parameters, _context, _many):
        statements.append(" ".join(statement.lower().split()))
    event.listen(connection, "before_cursor_execute", observe)
    try:
        response = seeded_client.get("/api/installments/export.csv", headers=headers)
    finally:
        event.remove(connection, "before_cursor_execute", observe)
    assert response.status_code == 200, response.text
    rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
    row = next(item for item in rows if contract.inst_no in item.values())
    assert row["订单"] == order.order_no
    assert row["业务模式"] == "分销"
    assert row["业务类型"] == "提号"
    assert "export-installment-account" in row["产品"]
    assert Decimal(row["总应收"]) == Decimal("200.00")
    assert "期次：0" not in row["期次明细"]
    assert "期次：1" in row["期次明细"]
    assert "应收金额：200.00" in row["期次明细"]
    assert "available_actions" not in row["期次明细"]
    assert sum("from installment_schedules" in sql for sql in statements) == 1
    assert sum("from installment_dispositions" in sql for sql in statements) == 1


def test_installment_order_context_reads_only_display_fields(seeded_db):
    from sqlalchemy import event
    from app.customers.counterparty.counterparties import create_counterparty
    from app.customers.profiles.customer_ops.writes import create_customer

    account = _account(seeded_db, "installment-context-account")
    account.pending_order_type = "TH"
    account.bound_phone = "13800000000"
    customer = create_customer(seeded_db, display_name="分期客户", phone="13900000000", actor="pytest")
    counterparty = create_counterparty(seeded_db, display_name="分期同行", type="PEER", phone="13700000000", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest", account_id=account.id,
                         customer_roles=[(customer.id, "BUYER")], counterparty_roles=[(counterparty.id, "PEER")])
    order.form_extra = {"sell_bound_phone": "13900000001", "sell_bound_phone_owner": "卖号绑定人"}
    peer_order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest",
                              counterparty_roles=[(counterparty.id, "PEER")])
    peer_order.account_snapshot = {"game_account": "历史快照账号", "game_type": "游戏类型", "bound_phone": "13600000000", "bound_phone_owner": "客户"}
    cleared_order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
    cleared_order.account_snapshot = {"bound_phone": "13500000000", "bound_phone_owner": "原绑定人"}
    cleared_order.form_extra = {"sell_bound_phone": "", "sell_bound_phone_owner": None}
    seeded_db.flush()
    statements = []

    def record_sql(_conn, _cursor, statement, _params, _context, _many):
        statements.append(" ".join(statement.lower().split()))

    connection = seeded_db.connection()
    event.listen(connection, "after_cursor_execute", record_sql)
    try:
        contexts = installment_order_context(seeded_db, [order, peer_order, cleared_order])
    finally:
        event.remove(connection, "after_cursor_execute", record_sql)
    context = contexts[order.id]
    assert contexts[peer_order.id]["party_name"] is None
    assert contexts[peer_order.id]["account_game_account"] == "历史快照账号"
    assert contexts[peer_order.id]["bound_phone"] == "13600000000"
    assert contexts[peer_order.id]["bound_phone_owner"] == "客户"
    assert context["account_game_account"] == "installment-context-account"
    assert context["bound_phone"] == "13900000001"
    assert context["bound_phone_owner"] == "卖号绑定人"
    assert contexts[cleared_order.id]["bound_phone"] == ""
    assert contexts[cleared_order.id]["bound_phone_owner"] is None
    assert context["party_name"] == "分期客户"
    assert len(statements) == 2
    assert all("stocks.game_password" not in sql and "stocks.account_images" not in sql for sql in statements)
    assert all("customers.phone" not in sql and "counterparties.phone" not in sql for sql in statements)


def test_installment_export_details_support_large_id_sets(seeded_db):
    schedules, dispositions = list_installment_details(seeded_db, list(range(1, 65537)))
    assert schedules == {}
    assert dispositions == {}


def test_bulk_operation_operators_support_large_id_sets(seeded_db):
    from app.shared.operation_operators import list_operation_operators_bulk

    result = list_operation_operators_bulk(seeded_db, entity_type="installment", entity_ids=list(range(1, 65537)))
    assert len(result) == 65536
    assert result["65536"] == []


def test_installment_order_context_supports_large_id_sets(seeded_db):
    from types import SimpleNamespace

    orders = [SimpleNamespace(id=i, account_id=None, order_no=f"O{i}", order_type="HS",
                              trade_date=date(2026, 1, 1), account_snapshot={}, form_extra={})
              for i in range(1, 65537)]
    result = installment_order_context(seeded_db, orders)
    assert len(result) == 65536
    assert result[65536]["order_no"] == "O65536"


def test_repayment_customer_comes_from_borrower_or_buyer(seeded_db):
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.business.orders.creation.create_roles.roles import add_customer_role
    seller, buyer, borrower = [create_customer(seeded_db, display_name=name, actor="pytest")
                               for name in ("原卖家", "售出买家", "分期客户")]
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest",
                         customer_roles=[(seller.id, "SELLER"), (buyer.id, "BUYER")])
    assert installment_order_context(seeded_db, [order])[order.id]["party_name"] == "售出买家"
    assert installment_order_context(seeded_db, [order])[order.id]["party_customers"] == [{"id": buyer.id, "name": "售出买家"}]
    add_customer_role(seeded_db, order.id, borrower.id, "INSTALLMENT_CUSTOMER", actor="pytest")
    assert installment_order_context(seeded_db, [order])[order.id]["party_name"] == "分期客户"
    assert installment_order_context(seeded_db, [order])[order.id]["party_customers"] == [{"id": borrower.id, "name": "分期客户"}]


def test_business_search_matches_party_names_and_numbers_on_all_three_lists(seeded_db, seeded_client, headers):
    from app.customers.counterparty.counterparties import create_counterparty
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.domain.parties import OrderCounterpartyRole, OrderCustomerRole

    customer = create_customer(seeded_db, display_name="业务搜索客户", actor="pytest")
    partner = create_counterparty(seeded_db, display_name="业务搜索合作方", type="PEER", actor="pytest")
    stock = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "共享搜索库存").id)
    _buy(seeded_db, stock.id)
    financed = _order(seeded_db)
    contract = _contract(seeded_db, financed.id)
    for order in (stock, financed):
        seeded_db.add(OrderCustomerRole(order_id=order.id, customer_id=customer.id, role="BUYER", team_id=order.team_id))
        seeded_db.add(OrderCounterpartyRole(order_id=order.id, counterparty_id=partner.id, role="PEER", team_id=order.team_id))
    seeded_db.commit()

    for term in (customer.display_name, customer.customer_no, partner.display_name, partner.counterparty_no):
        for path in ("/api/orders", "/api/stocks/inventory/ledger", "/api/installments"):
            response = seeded_client.get(path, params={"keyword": term}, headers=headers)
            assert response.status_code == 200, response.text
            rows = response.json()["items"]
            if path == "/api/installments":
                assert {row["id"] for row in rows} == {contract.id}
            elif path == "/api/orders":
                assert {row["id"] for row in rows} == {stock.id, financed.id}
            else:
                assert {row["order"]["id"] for row in rows} == {stock.id}


@pytest.mark.parametrize("kind", ["PICKUP_SALE", "CONSIGNMENT_SALE"])
def test_historical_contract_notification_search_and_partial_payment(seeded_db, seeded_client, headers, kind):
    from uuid import uuid4

    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="100")
    # 历史合约直接还原存量类型，不开放新建入口。
    contract.contract_type = kind
    if kind == "CONSIGNMENT_SALE":
        order.order_type = "DG"
    seeded_db.commit()
    params = {"keyword": contract.inst_no}
    listing = seeded_client.get("/api/installments", params=params, headers=headers)
    row, = listing.json()["items"]
    assert row["id"] == contract.id and row["contract_type"] == kind
    paid = seeded_client.post(f"/api/installments/{contract.id}/payments",
                              headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"amount": "20", "paid_on": TODAY.isoformat(), "pool_id": 2})
    assert paid.status_code == 200, paid.text
    updated, = seeded_client.get("/api/installments", params=params, headers=headers).json()["items"]
    assert Decimal(updated["remaining_receivable"]) == Decimal("80")


def test_extended_first_due_date_matches_legacy_schedule_in_list_and_export(seeded_db, seeded_client, headers):
    import csv
    import io
    from app.business.installments.repayments.extend import extend_schedule

    db = seeded_db
    item = _contract(db, _order(db).id, down_payment="0", periods=2, per_period="50", first_due_on=TODAY)
    later = TODAY + timedelta(days=45)
    extend_schedule(db, item.id, period_no=1, new_due_on=later, actor="pytest", reason="延期")
    db.refresh(item)
    assert item.first_due_on == later
    item.first_due_on = TODAY  # 模拟历史合约仅更新期次
    db.commit()
    params = {"order_id": item.order_id}
    row, = seeded_client.get("/api/installments", headers=headers, params=params).json()["items"]
    assert row["first_due_on"] == later.isoformat()
    response = seeded_client.get("/api/installments/export.csv", headers=headers, params=params)
    exported, = csv.DictReader(io.StringIO(response.content.decode("utf-8-sig")))
    assert exported["首期到期日"] == later.isoformat()
    _, schedule = inst_pay(db, item.id, amount="30", paid_on=TODAY, pool_id=1, actor="pytest")
    assert schedule.period_no == 2


def test_installment_notice_exact_contract_filter_preserves_manual_search(seeded_db, seeded_client, headers):
    import csv
    import io

    db = seeded_db
    order = _order(db, order_type="HS", account_id=_account(db, "notice-replacement").id)
    _buy(db, order.id, "70")
    first = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="100")
    inst_cancel(db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消", refund_amount=Decimal("0"), refund_pool_id=None)
    _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="120")
    db.commit()
    url = "/api/installments"
    assert seeded_client.get(url, params={"keyword": first.inst_no}, headers=headers).json()["total"] == 2
    params = {"inst_no": first.inst_no}
    row, = seeded_client.get(url, params=params, headers=headers).json()["items"]
    assert row["id"] == first.id
    totals = seeded_client.get(url + "/totals", params=params, headers=headers).json()
    assert totals["total_count"] == 1 and Decimal(totals["total_remaining"]) == 0
    assert all(x["count"] == 0 for x in totals["reminders"].values())
    exported = seeded_client.get(url + "/export.csv", params=params, headers=headers).content.decode("utf-8-sig")
    assert len(list(csv.DictReader(io.StringIO(exported)))) == 1


def test_pending_recovery_status_across_contract_order_and_customer(seeded_db, seeded_client, headers):
    """追偿收齐时各入口统一显示待确认结清，原违约状态保留至经办人确认。"""
    from uuid import uuid4
    from app.customers.profiles.customer_detail import get_customer_detail

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "recovery-status").id)
    _buy(db, order.id, "70")
    db.commit()
    day = (date.today() - timedelta(days=3)).isoformat()

    def post(path, **data):
        result = client.post("/api/installments/" + path, json=data, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert result.status_code in (200, 201), result.text
        return result.json()

    contract = post("stock-sale", order_id=order.id, principal="100", periods=1, per_period="100",
                    first_due_on=day, paid_on=day, customer_input={"display_name": "追偿状态", "role": "BUYER"})
    path = f"{contract['id']}/"
    buyer = contract["order"]["party_customers"][0]["id"]
    post(path + "default", reason="未付款")

    def check(status, displayed):
        listing, = client.get("/api/installments", headers=headers).json()["items"]
        ledger, = client.get("/api/orders", headers=headers).json()["items"]
        detail, = get_customer_detail(db, buyer)["installments"]
        assert listing["status"] == ledger["installment_status"] == detail["status"] == status
        assert listing["display_status"] == ledger["installment_display_status"] == detail["display_status"] == displayed

    post(path + "payments", paid_on=day, pool_id=1, amount="40")
    check("DEFAULTED", "DEFAULTED")
    post(path + "payments", paid_on=day, pool_id=1, amount="60")
    check("DEFAULTED", "RECOVERY_PENDING")
    post(path + "settle-early", paid_on=day, confirm_recovery=True)
    check("SETTLED", "SETTLED")


@pytest.mark.parametrize("action", ["extend", "waive"])
def test_adjustment_reuses_locked_plan(seeded_client, seeded_db, headers, action):
    """延期、减免的版本校验与对账只读取一次锁定的还款计划。"""
    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0")
    snapshot = seeded_client.get("/api/installments", params={"order_id": item.order_id}, headers=headers).json()["items"][0]
    fields = ({"amount": "10", "waived_on": TODAY.isoformat()} if action == "waive"
              else {"new_due_on": (TODAY + timedelta(days=2)).isoformat()})
    with count_selects(seeded_db) as queries:
        response = seeded_client.post(
            f"/api/installments/{item.id}/schedules/1/{action}",
            headers={**headers, "Idempotency-Key": "adjust-once"},
            json={**fields, "reason": "协商调整", "expected_revision": snapshot["revision"]},
        )
    assert response.status_code == 200, response.text
    reads = [sql for (sql, _), n in queries.items() if "from installment_schedules " in " ".join(sql.lower().split())
             for _ in range(n)]
    assert len(reads) == 1 and "FOR UPDATE" in reads[0]


def test_installment_details_reuse_receipts_and_legacy_periods(seeded_db, seeded_client, headers):
    """列表复用已加载的期次和收款流水，保留历史期号与最近有效收款账户。"""
    from app.shared.operation_operators import upsert_operation_operators

    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0")
    _, period = inst_pay(seeded_db, item.id, pool_id=2, amount="20", paid_on=TODAY, period_no=1, actor="pytest")
    upsert_operation_operators(seeded_db, entity_type="installment", entity_id=item.inst_no,
                               operation_key=f"PAY:{period.id}", actor="pytest", operator_user_ids=[1])
    seeded_db.flush()
    with count_selects(seeded_db) as queries:
        response = seeded_client.get("/api/installments", params={"order_id": item.order_id}, headers=headers)
    assert response.status_code == 200, response.text
    row, = response.json()["items"]
    assert row["last_payment_pool_id"] == 2
    assert [op["period_no"] for op in row["operation_operators"] if op["historical_summary"]] == [1]
    reads = [" ".join(sql.lower().split()) for (sql, _), count in queries.items() for _ in range(count)]
    assert [sum(f"from {table} " in sql for sql in reads) for table in ("installment_schedules", "cashflow")] == [1, 1]


def test_list_shares_cancelled_audits_and_actor_names(seeded_db, seeded_client, headers):
    """取消合约只读一次动作审计，创建人和历史登记人共用一次姓名查询。"""
    from app.shared.audit import record_audit

    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0")
    item.status = "CANCELLED"
    for action, phone in (("INSTALLMENT_OVERDUE", None), ("INSTALLMENT_CANCEL", "13800000001")):
        record_audit(seeded_db, entity_type="installment", entity_id=item.inst_no, actor="seeduser1",
                     action=action, after={"bound_phone": phone, "bound_phone_owner": "历史机主"})
    seeded_db.flush()
    with count_selects(seeded_db) as queries:
        result = seeded_client.get("/api/installments", params={"order_id": item.order_id}, headers=headers)
    assert result.status_code == 200, result.text
    row, = result.json()["items"]
    assert row["order"]["bound_phone"] == "13800000001" and row["order"]["bound_phone_owner"] == "历史机主"
    assert row["next_payment"] is None
    assert any(op["audit_actor"] for op in row["operation_operators"] if op["historical_action"])
    reads = [" ".join(sql.lower().split()) for (sql, _), n in queries.items() for _ in range(n)]
    assert (sum("audit_logs.entity_id in" in sql or "join audit_logs on" in sql for sql in reads),
            sum("union all" in sql and "users.display_name" in sql for sql in reads)) == (1, 1)


def test_export_detail_labels_visibility_and_work_per_download(seeded_client, seeded_db, headers, monkeypatch):
    """两种格式共用期次字典和关联订单范围，每次下载只读一次列字典。"""
    import csv
    import io
    from unittest.mock import Mock
    from openpyxl import load_workbook
    from app.business.installments.routers import responses
    from app.domain.trade_models.installment import InstallmentDisposition
    from app.settings.lists.services import labels
    from app.shared import scope

    account = _account(seeded_db, "export-related", business_mode="DISTRIBUTION", inventory_type="PICKUP")
    order = _order(seeded_db, account_id=account.id, owner_id=1)
    related = _order(seeded_db, owner_id=2)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="200",
                         first_due_on=date.today() + timedelta(days=30))
    seeded_db.add(InstallmentDisposition(installment_id=contract.id, account_id=account.id, action="RECOVER",
                                         occurred_on=TODAY, related_order_id=related.id, note="回收备注",
                                         created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    lookups = Mock(wraps=labels.get_value_labels)
    monkeypatch.setattr(labels, "get_value_labels", lookups)
    original = labels.option_labels_by_code

    def options(db, codes):
        result = original(db, codes)
        if "SCHEDULE_STATUS" in codes:
            result.setdefault("SCHEDULE_STATUS", {})["PENDING"] = "本期待收"
        return result

    monkeypatch.setattr(labels, "option_labels_by_code", options)
    unused = []
    for obj, name in [(responses, "installment_revision"), (responses.actions, "available_schedule_actions"),
                      (responses.actions, "available_installment_actions")]:
        spy = Mock(wraps=getattr(obj, name))
        monkeypatch.setattr(obj, name, spy)
        unused.append(spy)
    for visible in (True, False):
        if not visible:
            monkeypatch.setattr(scope, "owner_scope_ids", lambda session, user: [1])
        for fmt in ("csv", "xlsx"):
            lookups.reset_mock()
            response = seeded_client.get("/api/installments/export." + fmt, headers=headers)
            assert response.status_code == 200
            if fmt == "csv":
                row = next(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
                assert "状态：本期待收" in row["期次明细"] and "本期未收：200.00" in row["期次明细"]
                assert "_id" not in row["处置记录"] and "_" not in row["期次明细"]
                assert "动作：回收" in row["处置记录"]
                assert (related.order_no in row["处置记录"]) == visible
            else:
                book = load_workbook(io.BytesIO(response.content))
                columns, *periods = book["期次明细"].values
                period = next(row for row in periods if row[columns.index("期次")] == 1)
                assert period[columns.index("状态")] == "本期待收" and period[columns.index("本期未收")] == 200
                columns, record = list(book["处置记录"].values)
                assert record[columns.index("关联订单号")] == (related.order_no if visible else None)
            lookups.assert_called_once()
            for spy in unused:
                spy.assert_not_called()
