"""ORDERIMPORT-05 订单导入资金与事件。"""
from __future__ import annotations

import json
from io import BytesIO
import pytest
from openpyxl import Workbook
from openpyxl import load_workbook
from app.business.orders.importing.parsing import parser
from app.business.orders.importing.parsing.detail_records import detail_records
from app.core.errors import Validation


@pytest.mark.parametrize(("section", "label", "source", "target"), [
    ("events", "操作明细", "发生日期", "动作时间"),
    ("cashflows", "资金明细", "发生日期", "时间"),
    ("rebates", "返点明细", "金额", "返点金额"),
])
def test_csv_detail_names_are_normalized_for_import(section, label, source, target):
    tables = {"main": parser.ImportTable(("订单号", label), (parser.ImportRow("订单台账", 2, ("DG0001", "")),))}
    records = [{"订单号": "DG0001", label: json.dumps([{source: "123"}], ensure_ascii=False)}]
    rows = detail_records(tables, records, {"DG0001": "create"}, section=section, label=label)
    assert rows == [("订单台账", 2, {"订单号": "DG0001", target: "123"})]


def test_csv_detail_rejects_conflicting_source_and_normalized_value():
    tables = {"main": parser.ImportTable(("订单号", "返点明细"), (parser.ImportRow("订单台账", 2, ("DG0001", "")),))}
    records = [{"订单号": "DG0001", "返点明细": json.dumps([{"金额": "10", "返点金额": "20"}], ensure_ascii=False)}]
    with pytest.raises(Validation, match="不一致"):
        detail_records(tables, records, {"DG0001": "create"}, section="rebates", label="返点明细")


@pytest.mark.parametrize("format_", ["xlsx", "csv"])
def test_skipped_order_details_do_not_block_another_orders_rebate(seeded_client, seeded_db, headers, format_):
    import csv
    from datetime import date
    from io import StringIO
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.domain.foundation import Pool
    from app.domain.trade_models.deposit_rebate import RebateRecord

    skipped = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    pool_code = seeded_db.scalar(select(Pool.code).where(Pool.is_default.is_(True)))
    seeded_db.commit()
    new_no = "DG0988"
    rebate = {"返点单号": f"{new_no}-RB01", "返点类型": "卖号返点", "返点金额": "12.50",
              "收到日期": "2026-10-18", "资金账户编码": pool_code}
    if format_ == "xlsx":
        book = Workbook()
        main = book.active
        main.title = "主订单信息"
        main.append(["订单号", "业务类型", "入库时间", "入库操作人"])
        for number in (skipped.order_no, new_no):
            main.append([number, "代挂", "2026-10-17", "admin"])
        events = book.create_sheet("操作明细")
        events.append(["订单号", "来源类型", "来源编号"])
        events.append([skipped.order_no, "REBATE", ""])
        rebates = book.create_sheet("返点明细")
        rebates.append(["订单号", *rebate])
        rebates.append([new_no, *rebate.values()])
        stream = BytesIO()
        book.save(stream)
        content = stream.getvalue()
    else:
        stream = StringIO()
        csv.writer(stream).writerows([
            ["订单号", "业务类型", "入库时间", "操作明细", "返点明细", "入库操作人"],
            [skipped.order_no, "代挂", "2026-10-17", "无效明细", "[]", "admin"],
            [new_no, "代挂", "2026-10-17", "[]", json.dumps([rebate], ensure_ascii=False), "admin"],
        ])
        content = stream.getvalue().encode()
    response = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["rebates", "events"]},
        files={"file": (f"订单.{format_}", content)})
    assert response.status_code == 200, response.text
    result = response.json()
    assert (result["skipped"], result["created"], result["rebates_created"]) == (1, 1, 1)
    assert seeded_db.scalars(select(RebateRecord.rebate_no)).all() == [rebate["返点单号"]]


@pytest.mark.parametrize(("section", "sheet", "date_column", "extra_columns", "extra_values"), [
    ("events", "操作明细", "动作时间", ["动作"], ["运营"]),
    ("cashflows", "资金明细", "时间", ["来源类型"], ["MANUAL"]),
    ("rebates", "返点明细", "收到日期", [], []),
])
def test_preview_rejects_time_in_date_only_financial_fields(seeded_client, headers, section, sheet, date_column, extra_columns, extra_values):
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "业务类型"])
    main.append(["DG0987", "代挂"])
    detail = book.create_sheet(sheet)
    detail.append(["订单号", date_column, *extra_columns])
    for date_value in ("", "2026-10-17 14:30:00"):
        detail.append(["DG0987", date_value, *extra_values])
    output = BytesIO()
    book.save(output)
    response = seeded_client.post("/api/order-imports/preview", headers=headers,
                                  data={"existing": "skip", "sections": section},
                                  files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 200
    errors = response.json()["detail_errors"]
    for row in (2, 3):
        assert any(item.get("row") == row and date_column in item["message"] for item in errors), (row, errors)


@pytest.mark.parametrize(("section", "sheet", "date_column", "time_column", "extra_columns", "extra_values"), [
    ("cashflows", "资金明细", "时间", "创建时间", ["来源类型"], ["MANUAL"]),
    ("rebates", "返点明细", "收到日期", "返点时间", [], []),
])
def test_preview_rejects_mismatched_or_zoned_timestamps(seeded_client, headers, section, sheet, date_column, time_column, extra_columns, extra_values):
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "业务类型"])
    main.append(["DG0987", "代挂"])
    detail = book.create_sheet(sheet)
    detail.append(["订单号", date_column, time_column, *extra_columns])
    for timestamp in ("2026-10-18 09:00:00", "2026-10-17T09:00:00+08:00"):
        detail.append(["DG0987", "2026-10-17", timestamp, *extra_values])
    output = BytesIO()
    book.save(output)
    response = seeded_client.post("/api/order-imports/preview", headers=headers,
                                  data={"existing": "skip", "sections": section},
                                  files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 200
    errors = response.json()["detail_errors"]
    for row in (2, 3):
        assert any(item.get("row") == row and time_column in item["message"] for item in errors), (row, errors)


def test_xlsx_import_preview_rejects_legacy_financial_columns(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order

    cases = [
        ("events", "操作明细", ["订单号", "事件号", "动作", "发生日期"], ["DG0987", "DG0987-EV-OPERATE-01", "运营", "2026-10-17"], "发生日期", "动作时间"),
        ("cashflows", "资金明细", ["订单号", "流水号", "来源类型", "发生日期"], ["DG0987", "SR09870", "MANUAL", "2026-10-17"], "发生日期", "时间"),
        ("rebates", "返点明细", ["订单号", "返点单号", "返点类型", "金额"], ["DG0987", "DG0987-RB01", "卖号返点", "12.50"], "金额", "返点金额"),
    ]
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型"])
    main.append(["DG0987", "2026-10-17", "代挂"])
    for _section, sheet, columns, values, _legacy, _current in cases:
        detail = book.create_sheet(sheet)
        detail.append(columns)
        detail.append(values)
    output = BytesIO()
    book.save(output)
    upload = ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    for section, sheet, _columns, _values, legacy, current in cases:
        data = {"existing": "skip", "sections": section}
        preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files={"file": upload})
        assert preview.status_code == 200, preview.text
        assert any(item["sheet"] == sheet and legacy in item["message"] and current in item["message"] for item in preview.json()["detail_errors"])
        result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files={"file": upload})
        assert result.status_code == 422, result.text
        assert seeded_db.scalar(select(Order.id).where(Order.order_no == "DG0987")) is None

def test_import_update_keeps_existing_order_date_and_cashflow_dates(seeded_client, seeded_db, headers):
    from datetime import date
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="更新导入日期账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = ("订单号,业务类型,入库操作人,入库时间,回收价\n"
               "HS0954,回收,admin,2026-07-30,100\n").encode()
    created = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert created.status_code == 200, created.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "HS0954"))
    update = "订单号,业务类型,入库时间,订单备注\nHS0954,回收,2026-07-30,修改备注\n".encode()
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "update"},
                                files={"file": ("订单.csv", update, "text/csv")})
    assert result.status_code == 200, result.text
    seeded_db.refresh(order)
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id))
    assert (order.trade_date, flow.occurred_on, order.note) == (date(2026, 7, 30), date(2026, 7, 30), "修改备注")


@pytest.mark.parametrize("value", ["", "30"])
def test_new_order_import_rejects_legacy_profit_column(seeded_client, headers, value):
    content = (
        "订单号,入库时间,业务类型,入库操作人,利润\n"
        f"DG0984,2026-10-17,代挂,admin,{value}\n"
    ).encode()
    response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    row = response.json()["rows"][0]
    assert row["action"] == "error"
    assert any("利润" in error for error in row["errors"])


def test_consignment_profit_column_rejects_non_consignment_rows(seeded_client, seeded_db, headers):
    from sqlalchemy import func, select
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="代挂利润测试账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "订单号,业务类型,入库操作人,入库时间,回收价,提号价,代挂利润\n"
        "HS0985,回收,admin,2026-10-01,100,,30\n"
        "HS0986,回收,admin,2026-10-01,100,,0\n"
        "TH0985,提号,admin,2026-10-01,,100,30\n"
        "TH0986,提号,admin,2026-10-01,,100,0\n"
    ).encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"}, files=files)
    assert preview.status_code == 200, preview.text
    assert len(preview.json()["rows"]) == 4
    assert all(row["action"] == "error" and any("代挂利润" in error for error in row["errors"])
               for row in preview.json()["rows"])
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"}, files=files)
    assert result.status_code == 422
    assert seeded_db.scalar(select(func.count()).select_from(Order)) == 0


def test_import_generates_historical_cashflows_with_default_pool(seeded_client, seeded_db, headers):
    from datetime import date
    from decimal import Decimal
    from sqlalchemy import func, select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.settings.field_definitions.pools import create_pool
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order

    create_pool(seeded_db, name="历史导入默认账户", actor="pytest", is_default=True)
    pool = create_pool(seeded_db, name="其他账户", actor="pytest")
    seeded_db.commit()
    content = (
        "订单号,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润\n"
        "HS0985,回收,admin,2026-10-01,100,,2026-10-03,admin,150,\n"
        "TH0985,提号,admin,2026-10-02,,200,2026-10-04,admin,280,\n"
        "DG0985,代挂,admin,2026-10-03,,,2026-10-05,admin,1000,30\n"
    ).encode()
    data = {"pool_id": pool.id, "existing": "skip"}
    files = {"file": ("订单.csv", content, "text/csv")}
    missing = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"}, files=files)
    assert missing.status_code == 422 and "请选择资金账户" in missing.text
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == "HS0985")) is None
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    assert [row["action"] for row in preview.json()["rows"]] == ["create"] * 3
    assert all(row["warnings"] for row in preview.json()["rows"])
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 3
    assert response.json()["events_created"] == 5
    assert response.json()["cashflows_created"] == 5

    orders = {order.order_no: order for order in seeded_db.scalars(select(Order).where(
        Order.order_no.in_(["HS0985", "TH0985", "DG0985"]))).all()}
    assert set(orders) == {"HS0985", "TH0985", "DG0985"}
    assert all(order.account_id is None and order.status == "COMPLETED" for order in orders.values())
    profits = order_cashflow_profit_by_order(seeded_db, order_ids=[item.id for item in orders.values()])
    assert {number: profits[order.id] for number, order in orders.items()} == {
        "HS0985": Decimal("50"), "TH0985": Decimal("80"), "DG0985": Decimal("30"),
    }
    actual = {}
    attributes = {}
    for number, order in orders.items():
        flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
        assert all(flow.pool_id == pool.id for flow in flows)
        actual[number] = sorted((flow.direction, flow.amount, flow.occurred_on) for flow in flows)
        attributes[number] = {flow.accounting_attribute for flow in flows}
    assert actual == {
        "HS0985": sorted([("OUT", Decimal("100"), date(2026, 10, 1)), ("IN", Decimal("150"), date(2026, 10, 3))]),
        "TH0985": sorted([("OUT", Decimal("200"), date(2026, 10, 2)), ("IN", Decimal("280"), date(2026, 10, 4))]),
        "DG0985": [("IN", Decimal("30"), date(2026, 10, 5))],
    }
    assert attributes == {
        "HS0985": {"SELF_DIRECT_COST", "SELF_REVENUE"},
        "TH0985": {"TH_DIRECT_COST", "TH_REVENUE"},
        "DG0985": {"DG_REVENUE"},
    }
    dg_sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == orders["DG0985"].id,
                                                       OrderEvent.event_type == "SELL"))
    assert dg_sale.amount == Decimal("1000")
    dg_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == orders["DG0985"].id))
    assert dg_flow.source_type == "ORDER_EVENT" and dg_flow.source_id == dg_sale.event_no
    assert seeded_db.scalar(select(func.count()).select_from(Cashflow)) == 5
    repeated = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["skipped"] == 3 and repeated.json()["cashflows_created"] == 0
    assert seeded_db.scalar(select(func.count()).select_from(Cashflow)) == 5
    updated = seeded_client.post("/api/order-imports/execute", headers=headers,
                                 data={"existing": "update"}, files=files)
    assert updated.status_code == 422
    assert seeded_db.scalar(select(func.count()).select_from(Cashflow)) == 5


@pytest.mark.parametrize(("recorded_profit", "refund", "expected_profit", "tamper"), [
    ("30", "0", "30", None), ("30", "15", "15", None), ("0", "0", "0", None),
    ("30", "0", "30", "pool_correction"),
    ("30", "15", "10", "audited_amount"),
    ("30", "0", None, "pool_correction_unpaired"),
    ("30", "0", None, "amount"), ("30", "0", None, "missing"),
    ("30", "0", None, "relinked"), ("30", "0", None, "extra"),
    ("0", "0", None, "extra"), ("30", "0", None, "sale_amount"),
    ("30", "0", None, "event_audit"), ("30", "0", None, "batch_audit"),
    ("30", "0", None, "malformed_batch"), ("30", "0", None, "interleaved_audit"),
    ("30", "0", None, "flow_pool"), ("30", "0", None, "event_pool"), ("30", "0", None, "both_pool"),
    ("0", "0", None, "event_pool"),
])
def test_historical_consignment_profit_only_sale_can_be_returned_and_offsaled(
    seeded_client, seeded_db, headers, recorded_profit, refund, expected_profit, tamper, monkeypatch,
):
    from datetime import date
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import select
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.operations.reports.profit import order_profit_detail
    from app.settings.field_definitions.pools import create_pool

    if tamper == "interleaved_audit":
        from app.business.orders.importing.writes import historical_finance_write
        from app.shared.audit import record_audit
        original_create = historical_finance_write.create_cashflow

        def create_with_other_audit(session, **kwargs):
            record_audit(session, action="ORDER_UPDATE", entity_type="order", entity_id="DG0985", actor="pytest")
            return original_create(session, **kwargs)

        monkeypatch.setattr(historical_finance_write, "create_cashflow", create_with_other_audit)
    pool = create_pool(seeded_db, name="历史代挂退款账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = (
        "库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,库存状态,代挂利润\n"
        f"KU_00985,DG0985,分销,代挂,admin,2026-10-01,,,2026-10-03,admin,1000,已售,{recorded_profit}\n"
    ).encode()
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": pool.id, "existing": "skip"},
                                  files={"file": ("历史代挂.csv", content, "text/csv")})
    assert imported.status_code == 200, imported.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0985"))
    sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
    from app.domain.foundation import AuditLog, Pool
    batch = seeded_db.get(AuditLog, imported.json()["batch_id"])
    event_audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "order_event", AuditLog.entity_id == sale.event_no,
                                                        AuditLog.action == "EVENT_POST"))
    assert event_audit.request_id and event_audit.request_id == batch.request_id
    assert sale.id in batch.after_json["created_rows"]["order_events"]
    assert order.id in batch.after_json["created_rows"]["orders"]
    assert sale.amount == Decimal("1000")
    sale_flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert sum((flow.amount for flow in sale_flows), Decimal("0")) == Decimal(recorded_profit)
    detail = seeded_client.get(f"/api/orders/{order.id}", headers=headers).json()
    event = next(row for row in detail["events"] if row["id"] == sale.id)
    assert Decimal(event["cancellable_amount"]) == Decimal(recorded_profit)
    excessive = seeded_client.post(f"/api/orders/{order.id}/events",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"event_type": "CANCEL", "amount": "31", "occurred_on": "2026-10-04",
              "offset_event_id": sale.id, "pool_id": sale.pool_id, "reason": "超额退款", "finalize_sale_cancel": True})
    assert excessive.status_code in {400, 422}, excessive.text
    if tamper == "audited_amount":
        changed = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": sale_flows[0].flow_no, "amount": "25",
                                         "expected": {"amount": "30.00"}}],
        })
        assert changed.status_code == 200, changed.text
        seeded_db.refresh(sale)
        assert sale.amount == Decimal("1000")
        event = next(row for row in seeded_client.get(f"/api/orders/{order.id}", headers=headers).json()["events"]
                     if row["id"] == sale.id)
        assert Decimal(event["cancellable_amount"]) == Decimal("25")
        tamper = None
    if tamper in {"pool_correction", "pool_correction_unpaired"}:
        flow = sale_flows[0]
        targets = seeded_db.scalars(select(Pool).where(Pool.id != flow.pool_id, Pool.status == "ACTIVE").order_by(Pool.id)).all()
        assert len(targets) >= 2
        for target in targets[:2]:
            changed = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
                "events": [], "cashflows": [{"flow_no": flow.flow_no, "pool_id": target.id,
                                             "expected": {"pool_id": flow.pool_id}}],
            })
            assert changed.status_code == 200, changed.text
            seeded_db.refresh(sale)
            seeded_db.refresh(flow)
            assert sale.pool_id == flow.pool_id == target.id
        if tamper == "pool_correction":
            tamper = None
    cancelled = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"event_type": "CANCEL", "amount": refund, "occurred_on": "2026-10-04", "offset_event_id": sale.id,
              "pool_id": sale.pool_id, "reason": "取消售出", "finalize_sale_cancel": True})
    assert cancelled.status_code == 201, cancelled.text
    seeded_db.refresh(order)
    account = seeded_db.get(Account, order.account_id)
    seeded_db.refresh(account)
    assert (order.status, account.status, account.inventory_status) == ("ACTIVE", "WAITING", "IN_STOCK")
    if tamper == "amount":
        sale_flows[0].amount = Decimal("29")
    elif tamper in {"missing", "interleaved_audit"}:
        seeded_db.delete(sale_flows[0])
    elif tamper == "relinked":
        sale_flows[0].source_id = "DG0985-ORPHAN"
    elif tamper == "sale_amount":
        sale.amount = Decimal("1001")
    elif tamper == "event_audit":
        seeded_db.delete(event_audit)
    elif tamper == "batch_audit":
        seeded_db.delete(batch)
    elif tamper == "malformed_batch":
        batch.after_json = {"created_rows": None}
    elif tamper == "pool_correction_unpaired":
        correction = seeded_db.scalar(select(AuditLog).where(
            AuditLog.entity_type == "inventory_event_edit", AuditLog.entity_id == str(sale.id),
            AuditLog.action == "ORDER_UPDATE",
        ).order_by(AuditLog.id.desc()).limit(1))
        assert correction is not None
        seeded_db.delete(correction)
    elif tamper in {"flow_pool", "event_pool", "both_pool"}:
        other = seeded_db.scalar(select(Pool).where(Pool.id != sale.pool_id, Pool.status == "ACTIVE").order_by(Pool.id))
        if tamper != "event_pool":
            sale_flows[0].pool_id = other.id
        if tamper != "flow_pool":
            sale.pool_id = other.id
    elif tamper == "extra":
        from app.finance.cashflow.writes.create import create_cashflow
        create_cashflow(seeded_db, order_id=order.id, pool_id=sale.pool_id, occurred_on=date(2026, 10, 3),
                        actor="pytest", direction="IN", category="SELL", accounting_attribute="DG_REVENUE", amount="5",
                        source_type="ORDER_EVENT", source_id=sale.event_no)
    seeded_db.commit()
    original_flows = seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                                       .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all()
    offsale = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"})
    seeded_db.refresh(order)
    seeded_db.refresh(account)
    if tamper:
        assert offsale.status_code == 422, offsale.text
        assert (order.status, account.status, account.inventory_status) == ("ACTIVE", "WAITING", "IN_STOCK")
        assert seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                                 .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all() == original_flows
        assert order_profit_detail(seeded_db)["items"] == []
        return
    assert offsale.status_code == 200, offsale.text
    assert (order.status, account.status, account.inventory_status) == ("CANCELLED", "VOID", "OUT_OF_STOCK")
    assert seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                             .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all() == original_flows
    assert order_profit_detail(seeded_db, from_date=date(2026, 10, 1), to_date=date(2026, 10, 31))["items"] == []
    rows = order_profit_detail(seeded_db, from_date=date(2026, 11, 2), to_date=date(2026, 11, 2))["items"]
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, Decimal(expected_profit))]


@pytest.mark.parametrize("zero_first", [True, False])
def test_historical_consignment_batch_keeps_profit_evidence_per_order(seeded_client, seeded_db, headers, zero_first):
    from datetime import date
    from decimal import Decimal
    from uuid import uuid4
    from sqlalchemy import select
    from app.domain.trade_models.order import Order, OrderEvent
    from app.operations.reports.profit import order_profit_detail
    from app.settings.field_definitions.pools import create_pool

    pool = create_pool(seeded_db, name="批量历史代挂账户", actor="pytest", is_default=True)
    seeded_db.commit()
    heading = "库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,库存状态,代挂利润\n"
    zero = "KU_00985,DG0985,分销,代挂,admin,2026-10-01,,,2026-10-03,admin,1000,已售,0\n"
    paid = "KU_00986,DG0986,分销,代挂,admin,2026-10-01,,,2026-10-03,admin,1000,已售,30\n"
    content = (heading + (zero + paid if zero_first else paid + zero)).encode()
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": pool.id, "existing": "skip"},
                                  files={"file": ("批量历史代挂.csv", content, "text/csv")})
    assert imported.status_code == 200, imported.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0985"))
    sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
    cancelled = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"event_type": "CANCEL", "amount": "0", "occurred_on": "2026-10-04", "offset_event_id": sale.id,
              "pool_id": sale.pool_id, "reason": "取消售出", "finalize_sale_cancel": True})
    assert cancelled.status_code == 201, cancelled.text
    offsale = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"})
    assert offsale.status_code == 200, offsale.text
    november = order_profit_detail(seeded_db, from_date=date(2026, 11, 2), to_date=date(2026, 11, 2))["items"]
    assert [(row["order_id"], row["net_profit"]) for row in november] == [(order.id, Decimal("0"))]
    october = order_profit_detail(seeded_db, from_date=date(2026, 10, 3), to_date=date(2026, 10, 3))["items"]
    assert [(row["order_no"], row["net_profit"]) for row in october] == [("DG0986", Decimal("30"))]


def test_historical_main_amounts_cannot_be_imported_with_cashflow_details(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.pools import create_pool

    pool = create_pool(seeded_db, name="重复导入防护账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = ("订单号,业务类型,入库操作人,入库时间,回收价\n"
               "HS0966,回收,admin,2026-10-01,100\n").encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers,
                                 data={"pool_id": pool.id, "existing": "skip", "sections": ["cashflows"]},
                                 files={"file": ("订单.csv", content, "text/csv")})
    assert preview.status_code == 200, preview.text
    assert any("不能与操作、资金或返点明细同时导入" in e for e in preview.json()["rows"][0]["errors"])


@pytest.mark.parametrize(("actor", "message"), [
    ("employee", "无权登记订单资金流水"),
    ("operator", "无权使用所选资金账户"),
])
def test_historical_import_checks_posting_and_pool_permissions(seeded_client, seeded_db, actor, message):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    pool = create_pool(seeded_db, name="权限校验默认账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = ("订单号,业务类型,入库操作人,入库时间,回收价\n"
               "HS0971,回收,admin,2026-10-01,100\n").encode()
    files = {"file": ("订单.csv", content, "text/csv")}
    headers = {"X-Dev-User": actor}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"pool_id": pool.id, "existing": "skip"}, files=files)
    assert preview.status_code == 200, preview.text
    assert any(message in error for error in preview.json()["rows"][0]["errors"])
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": pool.id, "existing": "skip"}, files=files)
    assert result.status_code == 422
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == "HS0971")) is None


def test_rebate_import_is_idempotent_and_updates_the_linked_cashflow(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.domain.trade_models.deposit_rebate import RebateRecord

    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    def workbook(amount):
        book = Workbook()
        main = book.active
        main.title = "主订单信息"
        main.append(["订单号", "入库时间", "业务类型", "入库操作人"])
        main.append(["DG0988", "2026-10-17", "代挂", "admin"])
        detail = book.create_sheet("返点明细")
        detail.append(["订单号", "返点单号", "返点类型", "返点金额", "收到日期", "资金账户编码"])
        detail.append(["DG0988", "DG0988-RB01", "卖号返点", amount, "2026-10-18", pool.code])
        output = BytesIO()
        book.save(output)
        return output.getvalue()

    def submit(choice, amount):
        return seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": choice, "sections": "rebates"},
                                  files={"file": ("订单.xlsx", workbook(amount), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    first = submit("skip", "12.50")
    assert first.status_code == 200, first.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0988"))
    rebate = seeded_db.scalar(select(RebateRecord).where(RebateRecord.source_order_id == order.id))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id))
    assert order.account_id is None and rebate.rebate_no == "DG0988-RB01"
    assert str(rebate.amount) == "12.50" and str(flow.amount) == "12.50" and flow.pool_id == pool.id
    repeated = submit("skip", "12.50")
    assert repeated.status_code == 200, repeated.text
    assert len(seeded_db.scalars(select(RebateRecord).where(RebateRecord.source_order_id == order.id)).all()) == 1
    updated = submit("update", "15.75")
    assert updated.status_code == 200, updated.text
    seeded_db.refresh(rebate)
    seeded_db.refresh(flow)
    assert str(rebate.amount) == "15.75" and str(flow.amount) == "15.75"


@pytest.mark.parametrize(
    ("section", "code"),
    [("events", "OLD_POOL"), ("cashflows", "OLD_POOL"), ("rebates", "OLD_POOL"), ("rebates", "不存在")],
)
def test_import_each_financial_section_rejects_unknown_pool_code(seeded_client, seeded_db, headers, section, code):
    from sqlalchemy import select
    from app.domain.enums import AuditAction
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.shared.audit import record_audit

    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    record_audit(seeded_db, action=AuditAction.FIELD_DEFINITION_CHANGE, entity_type="pool_code_migration",
                 entity_id=pool.id, actor="pytest", before={"code": "OLD_POOL"}, after={"code": pool.code})
    seeded_db.commit()
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    if section == "events":
        main.append(["订单号", "入库时间", "业务类型", "游戏账号/产品"])
        main.append(["HS0970", "2026-10-17", "回收", "历史账号"])
        detail = book.create_sheet("操作明细")
        detail.append(["订单号", "事件号", "事件顺序", "动作", "动作时间", "金额", "金额归属", "资金账户编码", "已过账"])
        detail.append(["HS0970", "HS0970-EV-BUY-01", "1", "买入", "2026-10-17", "12.50", "PRINCIPAL", code, "是"])
        order_no = "HS0970"
    elif section == "cashflows":
        main.append(["订单号", "入库时间", "业务类型"])
        main.append(["DG0970", "2026-10-17", "代挂"])
        detail = book.create_sheet("资金明细")
        detail.append(["订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型"])
        detail.append(["DG0970", "SR09700", "OTHER", "收入", "12.50", "2026-10-18", code, "OTHER_INCOME", "MANUAL"])
        order_no = "DG0970"
    else:
        main.append(["订单号", "入库时间", "业务类型"])
        main.append(["DG0970", "2026-10-17", "代挂"])
        detail = book.create_sheet("返点明细")
        detail.append(["订单号", "返点单号", "返点类型", "返点金额", "收到日期", "资金账户编码"])
        detail.append(["DG0970", "DG0970-RB01", "卖号返点", "12.50", "2026-10-18", code])
        order_no = "DG0970"
    output = BytesIO()
    book.save(output)
    response = seeded_client.post("/api/order-imports/execute", headers=headers,
                                  data={"existing": "skip", "sections": section},
                                  files={"file": ("旧订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 422, response.text
    assert seeded_db.scalar(select(Order).where(Order.order_no == order_no)) is None
    assert seeded_db.scalars(select(Cashflow)).all() == []


def test_import_uses_current_pool_codes_not_audit_history(seeded_db):
    from sqlalchemy import select
    from app.business.orders.importing.references.reference_codes import resolve_pool_code
    from app.domain.enums import AuditAction
    from app.domain.foundation import Pool
    from app.shared.audit import record_audit

    original = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    record_audit(seeded_db, action=AuditAction.POOL_CREATE, entity_type="Pool", entity_id=original.id,
                 actor="pytest", after={"code": "OLD_POOL"})
    assert resolve_pool_code(seeded_db, "OLD_POOL") is None
    assert resolve_pool_code(seeded_db, original.code).id == original.id
    current = Pool(code="OLD_POOL", name="不同的现有账户")
    seeded_db.add(current)
    record_audit(seeded_db, action=AuditAction.FIELD_DEFINITION_CHANGE, entity_type="pool_code_migration",
                 entity_id=original.id, actor="pytest", before={"code": "OLD_POOL"}, after={"code": original.code})
    seeded_db.flush()
    assert resolve_pool_code(seeded_db, "OLD_POOL").id == current.id


def test_import_current_pool_code_still_checks_user_pool_access(seeded_db):
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.importing.writes.cashflows import import_cashflows
    from app.core.security import CurrentUser, ROLE_OPERATOR
    from app.domain.foundation import Pool
    from app.domain.trade_models.order import Order

    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    seeded_db.add(Order(order_no="DG0969", order_type="DG", trade_date=date(2026, 1, 1)))
    seeded_db.flush()
    fields = ("订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型")
    values = ("DG0969", "SR09690", "OTHER", "收入", "12.50", "2026-01-01", pool.code, "OTHER_INCOME", "MANUAL")
    tables = {"cashflows": parser.ImportTable(fields, (parser.ImportRow("资金明细", 2, values),))}
    user = CurrentUser.build(id=42, username="limited", roles=[ROLE_OPERATOR], owner_scope="SELF")
    with pytest.raises(Validation, match="资金账户不存在或无权使用"):
        import_cashflows(seeded_db, tables, [], {"DG0969": "update"}, user)


def test_import_rejects_reversal_cashflow(seeded_db):
    from datetime import date
    from app.business.orders.importing.writes.cashflows import import_cashflows
    from app.core.security import CurrentUser
    from app.domain.foundation import Pool
    from app.domain.trade_models.order import Order

    seeded_db.add(Order(order_no="DG0969", order_type="DG", trade_date=date(2026, 1, 1)))
    seeded_db.flush()
    pool = seeded_db.query(Pool).filter(Pool.is_default.is_(True)).one()
    fields = ("订单号", "流水号", "方向", "来源类型", "来源编号", "业务类别编码", "核算属性", "金额", "时间", "资金账户编码")
    values = ("DG0969", "ZC09690", "支出", "REVERSAL", "SR09690", "REVERSAL", "REVERSAL", "10", "2026-01-01", pool.code)
    tables = {"cashflows": parser.ImportTable(fields, (parser.ImportRow("资金明细", 2, values),))}
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    with pytest.raises(Validation, match="冲销已下线"):
        import_cashflows(seeded_db, tables, [], {"DG0969": "update"}, user)


def test_manual_cashflow_import_preserves_accounting_and_does_not_duplicate(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order

    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    main.append(["DG0975", "2026-10-17", "代挂", "admin"])
    flows = book.create_sheet("资金明细")
    flows.append(["订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型"])
    flows.append(["DG0975", "SR00975", "OTHER", "收入", "25.75", "2026-10-18", pool.code, "OTHER_INCOME", "MANUAL"])
    output = BytesIO()
    book.save(output)
    def submit(choice):
        return seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": choice, "sections": "cashflows"},
                                  files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    first = submit("skip")
    assert first.status_code == 200, first.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0975"))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.flow_no == "SR00975"))
    assert order.account_id is None and flow.order_id == order.id and flow.pool_id == pool.id
    assert str(flow.amount) == "25.75" and flow.accounting_attribute == "OTHER_INCOME" and flow.source_type == "MANUAL"
    repeated = submit("update")
    assert repeated.status_code == 200, repeated.text
    assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()) == 1


def test_event_derived_cashflow_cannot_be_imported_without_its_business_source(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.order import Order
    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型"])
    main.append(["DG0976", "2026-10-17", "代挂"])
    flows = book.create_sheet("资金明细")
    flows.append(["订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型", "来源编号"])
    flows.append(["DG0976", "SR00976", "SELL", "收入", "10", "2026-10-18", pool.code, "DG_REVENUE", "ORDER_EVENT", "DG0976-EV01"])
    output = BytesIO()
    book.save(output)
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip", "sections": "cashflows"},
                                  files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 422 and "来源" in response.text
    assert seeded_db.scalar(select(Order.id).where(Order.order_no == "DG0976")) is None


def test_operational_events_import_with_stable_unlisting_reference(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.business.shared.listing_state import active_listings
    from app.domain.trade_models.order import Order, OrderEvent
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    main.append(["DG0970", "2026-10-17", "代挂", "admin"])
    events = book.create_sheet("操作明细")
    events.append(["订单号", "事件号", "事件顺序", "动作", "运营动作", "动作时间", "运营详情(JSON)", "关联上架事件号", "备注", "原因"])
    events.append(["DG0970", "DG0970-EV-OPERATE-01", "1", "运营", "寄售", "2026-10-17",
                   '{"consignment_platforms":["千寻"],"listed_at":"2026-10-17T10:00:00"}', "", "上架"])
    events.append(["DG0970", "DG0970-EV-OPERATE-02", "2", "运营", "下架", "2026-10-18",
                   '{"consignment_platforms":["千寻"],"platform_unlist_scope":"PLATFORM"}', "DG0970-EV-OPERATE-01", "下架", "平台停售"])
    output = BytesIO()
    book.save(output)
    def submit(choice):
        return seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": choice, "sections": "events"},
                                  files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    first = submit("skip")
    assert first.status_code == 200, first.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0970"))
    rows = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all()
    assert len(rows) == 2 and rows[1].form_extra["consignment_event_id"] == rows[0].id
    assert not active_listings(seeded_db, order.id)
    repeated = submit("update")
    assert repeated.status_code == 200, repeated.text
    assert len(seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()) == 2
    for event in rows:
        event.form_extra = {**event.form_extra, "consignment_platform_labels": {"千寻": "千寻历史名称"}}
    seeded_db.commit()
    for mode in ("full", "readable"):
        exported = seeded_client.get("/api/orders/export.xlsx", headers=headers,
                                     params={"keyword": order.order_no, "mode": mode})
        assert exported.status_code == 200, exported.text
        sheet = list(load_workbook(BytesIO(exported.content), data_only=True)["操作明细"].values)
        actual = {row["运营动作"]: row["平台"] for row in (dict(zip(sheet[0], values)) for values in sheet[1:])}
        assert actual == {"寄售": "千寻历史名称", "下架": "千寻历史名称"}


def test_export_system_unlisting_uses_its_own_scope():
    from app.business.orders.exporting.fields import _order_event_export_rows

    rows = _order_event_export_rows("DG0001", {"form_extra": {"platform_unlist_scope": "PLATFORM"}, "events": [
        {"event_type": "OPERATE", "operation_type": "UNLIST", "form_extra": {
            "platform_unlist_scope": "SYSTEM", "consignment_platforms": ["平台甲"],
        }},
    ]})
    assert rows[0]["platform"] == "本系统"


def test_buy_sell_and_their_cashflows_import_once_as_linked_facts(seeded_client, seeded_db, headers):
    from decimal import Decimal
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.shared.orders.order_amounts import order_cashflow_profit
    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型", "游戏账号/产品", "入库操作人"])
    main.append(["HS0980", "2026-10-17", "回收", "历史回收账号", "admin"])
    events = book.create_sheet("操作明细")
    events.append(["订单号", "事件号", "事件顺序", "动作", "动作时间", "金额", "金额归属", "资金账户编码", "已过账"])
    events.append(["HS0980", "HS0980-EV-BUY-01", "1", "买入", "2026-10-17", "100", "PRINCIPAL", pool.code, "是"])
    events.append(["HS0980", "HS0980-EV-SELL-01", "2", "售出", "2026-10-18", "150", "GROSS", pool.code, "是"])
    flows = book.create_sheet("资金明细")
    flows.append(["订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型", "来源编号"])
    flows.append(["HS0980", "ZC07890", "BUY", "支出", "100", "2026-10-17", pool.code, "SELF_DIRECT_COST", "ORDER_EVENT", "HS0980-EV-BUY-01"])
    flows.append(["HS0980", "SR07890", "SELL", "收入", "150", "2026-10-18", pool.code, "SELF_REVENUE", "ORDER_EVENT", "HS0980-EV-SELL-01"])
    for row_index, value in ((2, "-1"), (2, "NaN"), (3, ""), (3, "0"), (3, "abc"), (3, "10000000000000000")):
        cell = events.cell(row_index, 6)
        previous = cell.value
        cell.value = value
        invalid = BytesIO()
        book.save(invalid)
        preview = seeded_client.post("/api/order-imports/preview", headers=headers,
            data={"existing": "skip", "sections": ["events", "cashflows"]},
            files={"file": ("订单.xlsx", invalid.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
        assert preview.status_code == 200, preview.text
        assert any(error["sheet"] == "操作明细" and "金额" in error["message"] for error in preview.json()["detail_errors"])
        assert seeded_db.scalar(select(Order.id).where(Order.order_no == "HS0980")) is None
        cell.value = previous
    output = BytesIO()
    book.save(output)
    response = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["events", "cashflows"]},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 200, response.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "HS0980"))
    event_rows = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    flow_rows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert order.account_id is None and order.status == "COMPLETED"
    assert len(event_rows) == 2 and len(flow_rows) == 2
    assert {flow.source_id for flow in flow_rows} == {event.event_no for event in event_rows}
    assert order_cashflow_profit(seeded_db, order.id) == Decimal("50.00")


def test_event_split_between_multiple_accounts_imports_without_double_counting(seeded_client, seeded_db, headers):
    from datetime import date
    from decimal import Decimal
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.finance.cashflow.writes.create import create_cashflow
    from app.shared.orders.order_amounts import order_cashflow_profit
    other_pool = Pool(code="split-import", name="分账测试", created_by="pytest", updated_by="pytest")
    seeded_db.add(other_pool)
    seeded_db.flush()
    original = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    event, first = post_event(seeded_db, original.id, pool_id=1, event_type="SELL", sale_mode="FULL", portion="GROSS",
                              amount="100", occurred_on=date(2026, 10, 18), actor="pytest")
    first.amount = Decimal("60.00")
    first.operator_user_ids = [11]
    create_cashflow(seeded_db, pool_id=other_pool.id, occurred_on=date(2026, 10, 18), direction="IN",
                    category="SELL", accounting_attribute=first.accounting_attribute, amount="40", actor="pytest",
                    order_id=original.id, source_type="ORDER_EVENT", source_id=event.event_no, operator_user_ids=[12])
    seeded_db.commit()
    export = seeded_client.get("/api/orders/export.xlsx", headers=headers, params={"mode": "full", **{"keyword": original.order_no}})
    source = load_workbook(BytesIO(export.content))
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["DG0989", "2026-10-17", "代挂", "admin"])
    for title in ("操作明细", "资金明细"):
        sheet = book.create_sheet(title)
        for index, cells in enumerate(source[title].values):
            row = [cell.replace(original.order_no, "DG0989") if isinstance(cell, str) else cell for cell in cells]
            if title == "资金明细" and index:
                row[1] = f"SR{9800 + index:05d}"
            sheet.append(row)
    flow_sheet = book["资金明细"]
    headers_row = [cell.value for cell in flow_sheet[1]]
    for changes in ({"业务类别编码": "BUY"}, {"核算属性": "OTHER_INCOME"},
                    {"方向": "支出", "流水号": "ZC09801"}):
        cells = {name: flow_sheet.cell(2, headers_row.index(name) + 1) for name in changes}
        previous = {name: cell.value for name, cell in cells.items()}
        for name, value in changes.items():
            cells[name].value = value
        invalid = BytesIO()
        book.save(invalid)
        rejected = seeded_client.post("/api/order-imports/execute", headers=headers,
            data={"existing": "skip", "sections": ["events", "cashflows"]},
            files={"file": ("订单.xlsx", invalid.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
        assert rejected.status_code == 422, rejected.text
        assert seeded_db.scalar(select(Order.id).where(Order.order_no == "DG0989")) is None
        for name, value in previous.items():
            cells[name].value = value
    output = BytesIO()
    book.save(output)
    result = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "skip", "sections": ["events", "cashflows"]},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0989"))
    imported_event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert sorted(flow.amount for flow in flows) == [Decimal("40.00"), Decimal("60.00")]
    assert len({flow.pool_id for flow in flows}) == 2
    assert all(flow.source_id == imported_event.event_no for flow in flows)
    assert {flow.amount: flow.operator_user_ids for flow in flows} == {Decimal("60.00"): [11], Decimal("40.00"): [12]}
    assert order_cashflow_profit(seeded_db, order.id) == Decimal("100.00")
    repeated = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "update", "sections": ["events", "cashflows"]},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert repeated.status_code == 200, repeated.text
    assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()) == 2


def test_cashflow_preview_reports_invalid_fields_by_row(seeded_client, headers):
    cases = [
        ({"方向": "收入", "流水号": "SR9223372036854775808"}, "流水号"),
        ({"方向": "支出", "流水号": "SR00001"}, "流水号"),
        ({"流水号": "SR00000"}, "流水号"),
        ({"来源编号": "HS0001-EV-BUY-01"}, "来源凭证"),
        ({"来源类型": "ORDER_EVENT"}, "来源凭证"),
        ({"来源类型": "REVERSAL", "来源编号": "SR00001", "登记入口": "ORDER_CASHFLOW"}, "登记入口"),
        ({"登记入口": "UNKNOWN"}, "登记入口"),
        ({"业务类别编码": "BAD-KEY"}, "业务类别"),
        ({"核算属性": "NO_SUCH_ATTRIBUTE"}, "核算属性"),
        ({"核算属性": "EXTERNAL_FUNDING"}, "核算属性"),
        *(({"金额": value}, "金额") for value in ("not-money", "-1", "0", "10000000000000000")),
    ]
    base = {
        "订单号": "DG0987", "方向": "IN", "流水号": "", "时间": "2026-10-17",
        "来源类型": "MANUAL", "来源编号": "", "登记入口": "", "业务类别编码": "OTHER",
        "核算属性": "OTHER_INCOME", "金额": "1",
    }
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "业务类型"])
    book.active.append(["DG0987", "代挂"])
    detail = book.create_sheet("资金明细")
    detail.append(list(base))
    for index, (changes, _) in enumerate(cases, start=1):
        record = {**base, "流水号": f"SR{10000 + index:05d}", **changes}
        detail.append([record[key] for key in base])
    output = BytesIO()
    book.save(output)
    response = seeded_client.post("/api/order-imports/preview", headers=headers,
        data={"existing": "skip", "sections": "cashflows"},
        files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 200, response.text
    errors = response.json()["detail_errors"]
    for row, (_, message) in enumerate(cases, start=2):
        assert any(error.get("row") == row and message in error["message"] for error in errors), (row, errors)


def test_order_event_cashflow_allows_zero_and_large_amount_with_cent_precision():
    from decimal import Decimal
    from app.business.orders.importing.parsing.cashflow_codes import parse_cashflow_values

    row = {"业务类别编码": "OTHER", "核算属性": "OTHER_INCOME", "金额": "0"}
    assert parse_cashflow_values(row, "ORDER_EVENT")[2] == Decimal("0.00")
    row["金额"] = "9999999999999999.98"
    assert parse_cashflow_values(row, "MANUAL")[2] == Decimal("9999999999999999.98")


def test_cashflow_import_reuses_reference_lookups_per_request(seeded_client, seeded_db, headers, monkeypatch):
    from sqlalchemy import select
    from app.business.orders.importing.writes import cashflows
    from app.domain.foundation import Pool

    pool_code = seeded_db.scalar(select(Pool.code).where(Pool.is_default.is_(True)))
    counts = {"pool": 0, "operator": 0}
    real_pool, real_operator = cashflows.resolve_pool_code, cashflows.resolve_operators

    def pool_lookup(*args, **kwargs):
        counts["pool"] += 1
        return real_pool(*args, **kwargs)

    def operator_lookup(*args, **kwargs):
        counts["operator"] += 1
        return real_operator(*args, **kwargs)

    monkeypatch.setattr(cashflows, "resolve_pool_code", pool_lookup)
    monkeypatch.setattr(cashflows, "resolve_operators", operator_lookup)
    for batch in (1, 2):
        order = f"DG09{80 + batch}"
        book = Workbook()
        book.active.title = "主订单信息"
        book.active.append(["订单号", "业务类型", "入库操作人"])
        book.active.append([order, "代挂", "admin"])
        sheet = book.create_sheet("资金明细")
        sheet.append(["订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型", "操作人"])
        for index in (1, 2):
            sheet.append([order, f"SR{batch}00{index:02d}", "OTHER", "收入", "1", "2026-10-17", pool_code, "OTHER_INCOME", "MANUAL", "admin"])
        output = BytesIO()
        book.save(output)
        response = seeded_client.post("/api/order-imports/execute", headers=headers,
            data={"existing": "skip", "sections": "cashflows"},
            files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
        assert response.status_code == 200, response.text
        assert response.json()["cashflows_created"] == 2
        assert counts == {"pool": batch, "operator": batch}


def test_rebate_import_locks_orders_in_one_batch(seeded_db, monkeypatch):
    from datetime import date
    from sqlalchemy import event, select
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.parsing.parser import ImportRow, ImportTable
    from app.business.orders.importing.writes import rebates
    from app.business.orders.importing.writes.rebates import import_rebates
    from app.core.security import CurrentUser
    from app.domain.foundation import Pool
    from app.domain.users import User

    pool_calls = []
    operator_calls = []
    original_operator_lookup = rebates.resolve_operators
    def track_operator(*args):
        operator_calls.append(args[1])
        return original_operator_lookup(*args)
    monkeypatch.setattr(rebates, "resolve_operators", track_operator)
    original_pool_lookup = rebates.resolve_pool_code
    def track_pool(*args):
        pool_calls.append(args[1])
        return original_pool_lookup(*args)
    monkeypatch.setattr(rebates, "resolve_pool_code", track_pool)
    orders = [create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest") for _ in range(3)]
    admin = seeded_db.scalar(select(User).where(User.username == "admin"))
    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    user = CurrentUser.build(id=admin.id, username="admin", roles=["ADMIN"], owner_scope="ALL")
    columns = ("订单号", "返点单号", "返点类型", "返点金额", "收到日期", "资金账户编码")
    rows = tuple(ImportRow("返点明细", i + 2, (order.order_no, f"{order.order_no}-RB01", "卖号返点", "1", "2026-10-17", pool.code)) for i, order in enumerate(orders))
    event_columns = ("订单号", "来源类型", "来源编号", "操作人")
    event_rows = tuple(ImportRow("操作明细", i + 2, (order.order_no, "REBATE", f"{order.order_no}-RB01", "admin")) for i, order in enumerate(orders))
    tables = {"rebates": ImportTable(columns, rows), "events": ImportTable(event_columns, event_rows)}
    lookups = []
    rebate_lookups = []
    status_lookups = []
    flow_lookups = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if "from orders where orders.order_no = " in sql:
            lookups.append(sql)
        if "from rebate_records where rebate_records.rebate_no = " in sql:
            rebate_lookups.append(sql)
        if "select rebate_records.id from rebate_records where rebate_records.id = " in sql:
            status_lookups.append(sql)
        if "join order_events" in sql and "order_events.source_id = " in sql:
            flow_lookups.append(sql)
    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", capture)
    try:
        assert import_rebates(seeded_db, tables, [], {order.order_no: "create" for order in orders}, user, include_events=True) == (3, 0)
        assert import_rebates(seeded_db, tables, [], {order.order_no: "update" for order in orders}, user, include_events=True) == (0, 3)
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert not lookups
    assert pool_calls == [pool.code, pool.code]
    assert not rebate_lookups
    assert not status_lookups
    assert not flow_lookups
    assert operator_calls == ["admin"]


def test_event_import_reuses_reference_lookups_per_request(seeded_client, seeded_db, headers, monkeypatch):
    from sqlalchemy import select
    from app.business.orders.importing.writes import events as event_import
    from app.domain.foundation import Pool

    pool_code = seeded_db.scalar(select(Pool.code).where(Pool.is_default.is_(True)))
    calls = {"pool": 0, "operator": 0}
    original_pool, original_operator = event_import.resolve_pool_code, event_import.resolve_operators
    def get_pool(*args):
        calls["pool"] += 1
        return original_pool(*args)
    def get_operator(*args):
        calls["operator"] += 1
        return original_operator(*args)
    monkeypatch.setattr(event_import, "resolve_pool_code", get_pool)
    monkeypatch.setattr(event_import, "resolve_operators", get_operator)
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["HS0981", "2026-10-17", "回收", "admin"])
    detail = book.create_sheet("操作明细")
    detail.append(["订单号", "事件号", "事件顺序", "动作", "动作时间", "金额", "金额归属", "资金账户编码", "已过账", "操作人"])
    detail.append(["HS0981", "HS0981-EV-BUY-01", "1", "买入", "2026-10-17", "100", "PRINCIPAL", pool_code, "是", "admin"])
    detail.append(["HS0981", "HS0981-EV-SELL-01", "2", "售出", "2026-10-18", "150", "GROSS", pool_code, "是", "admin"])
    output = BytesIO()
    book.save(output)
    for choice, expected in (("skip", 1), ("update", 2)):
        response = seeded_client.post("/api/order-imports/execute", headers=headers,
            data={"existing": choice, "sections": "events"},
            files={"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
        assert response.status_code == 200, response.text
        assert calls == {"pool": expected, "operator": expected}


@pytest.mark.parametrize(("income_count", "reversal_count", "valid"), [(1, 1, True), (2, 1, False), (1, 2, False), (0, 1, False)])
def test_reversed_rebate_requires_one_income_and_one_reversal(seeded_db, income_count, reversal_count, valid):
    from datetime import date
    from sqlalchemy import select
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.parsing.parser import ImportRow, ImportTable
    from app.business.orders.importing.writes.rebates import import_rebates
    from app.core.security import CurrentUser
    from app.domain.foundation import Pool
    from app.domain.users import User

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    admin = seeded_db.scalar(select(User).where(User.username == "admin"))
    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    user = CurrentUser.build(id=admin.id, username="admin", roles=["ADMIN"], owner_scope="ALL")
    number = f"{order.order_no}-RB01"
    event_no = f"{order.order_no}-EV-REBATE-01"
    rebate = ImportTable(("订单号", "返点单号", "返点类型", "返点金额", "收到日期", "资金账户编码", "返点状态"),
        (ImportRow("返点明细", 2, (order.order_no, number, "卖号返点", "1", "2026-10-17", pool.code, "REVERSED")),))
    events = ImportTable(("订单号", "事件号", "来源类型", "来源编号"),
        (ImportRow("操作明细", 2, (order.order_no, event_no, "REBATE", number)),))
    flows = [(order.order_no, "ORDER_EVENT", event_no, "SR00001")] * income_count
    flows += [(order.order_no, "REVERSAL", "SR00001", "ZC00001")] * reversal_count
    cashflows = ImportTable(("订单号", "来源类型", "来源编号", "流水号"),
        tuple(ImportRow("资金明细", i + 2, flow) for i, flow in enumerate(flows)))
    tables = {"rebates": rebate, "events": events, "cashflows": cashflows}
    if valid:
        with pytest.raises(Validation, match="冲销已下线"):
            import_rebates(seeded_db, tables, [], {order.order_no: "create"}, user, include_events=True, include_cashflows=True)
    else:
        with pytest.raises(Validation, match="缺少唯一的原收入及冲销流水"):
            import_rebates(seeded_db, tables, [], {order.order_no: "create"}, user, include_events=True, include_cashflows=True)


@pytest.mark.parametrize("section", ["cashflows", "rebates"])
def test_review_finance_date_and_note_before_import(seeded_client, seeded_db, headers, section):
    from decimal import Decimal
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.settings.field_definitions.pools import create_pool

    pool = create_pool(seeded_db, name="明细预览账户", actor="pytest", is_default=True)
    seeded_db.commit()
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["DG0975", "2026-10-17", "代挂", "admin"])
    if section == "cashflows":
        sheet = book.create_sheet("资金明细")
        sheet.append(["订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型", "备注"])
        sheet.append(["DG0975", "SR00975", "OTHER", "收入", "25.75", "日期待补", pool.code, "OTHER_INCOME", "MANUAL", "旧备注"])
        field, amount = "时间", "金额"
    else:
        sheet = book.create_sheet("返点明细")
        sheet.append(["订单号", "返点单号", "返点类型", "返点金额", "收到日期", "资金账户编码", "备注"])
        sheet.append(["DG0975", "DG0975-RB01", "卖号返点", "25.75", "日期待补", pool.code, "旧备注"])
        field, amount = "收到日期", "返点金额"
    stream = BytesIO()
    book.save(stream)

    def send(action, changes, token=""):
        data = {"existing": "skip", "editable": "true", "sections": section, "numbering_token": token,
                "edits": json.dumps({f"{section}:0": changes}) if changes else ""}
        return seeded_client.post(f"/api/order-imports/{action}", headers=headers, data=data,
                                  files={"file": ("明细.xlsx", stream.getvalue())})

    preview = send("preview", {}).json()
    assert preview["detail_errors"]
    assert preview[f"editable_{section}"][0]["values"] == {field: "日期待补", "备注": "旧备注"}
    for key in (amount, "资金账户编码", "订单号"):
        assert send("preview", {key: "123"}).status_code == 422
    changes = {field: "2026-10-18", "备注": "核对完成"}
    checked = send("preview", changes).json()
    assert not checked["detail_errors"]
    result = send("execute", changes, checked["numbering_token"])
    assert result.status_code == 200, result.text
    flow = seeded_db.scalars(select(Cashflow)).one()
    assert (flow.occurred_on.isoformat(), flow.amount, flow.pool_id) == ("2026-10-18", Decimal("25.75"), pool.id)
    if section == "rebates":
        assert seeded_db.scalars(select(RebateRecord)).one().note == "核对完成"
    else:
        assert flow.note == "核对完成"


@pytest.mark.parametrize(("section", "title", "field", "value"), [
    ("cashflows", "资金明细", "来源类型", "ORDER_EVENT"),
    ("cashflows", "资金明细", "来源类型", "REVERSAL"),
    ("rebates", "返点明细", "返点状态", "已撤销"),
])
def test_preview_keeps_linked_and_reversed_financial_records_readonly(section, title, field, value):
    from app.business.orders.importing.preview.editing import read_edited_tables

    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "业务类型"])
    book.active.append(["DG0975", "代挂"])
    sheet = book.create_sheet(title)
    sheet.append(["订单号", field, "备注"])
    sheet.append(["DG0975", value, "原凭证"])
    output = BytesIO()
    book.save(output)
    changes = json.dumps({f"{section}:0": {"备注": "变更"}})
    with pytest.raises(Validation, match="预览修改字段"):
        read_edited_tables("凭证.xlsx", output.getvalue(), changes)


def test_main_extra_cashflows_and_rebates_attach_to_orders(seeded_client, seeded_db, headers):
    from decimal import Decimal
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.domain.trade_models.order import Order, OrderEvent
    from app.settings.field_definitions.pools import create_pool
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order

    pool = create_pool(seeded_db, name="主表收支返点", actor="pytest")
    seeded_db.commit()
    content = (
        "业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润,收入,收入时间,支出,支出时间,买号返点,买号返点时间,卖号返点,卖号返点时间\n"
        "回收,admin,2026-10-01,100,,2026-10-03,admin,150,,12.50,2026-10-04 09:10:11,4.25,2026-10-05 10:11:12,3,2026-10-06 11:12:13,5,2026-10-07 12:13:14\n"
        "代挂,admin,2026-10-01,,,2026-10-03,admin,1000,30,2,2026-10-04 09:10:11,50,2026-10-05 10:11:12,0,,7,2026-10-07 12:13:14\n"
        "代挂,admin,2026-10-01,,,,,,,0,,0,,0,,0,\n"
    ).encode()
    files = {"file": ("主表.csv", content, "text/csv")}
    data = {"existing": "skip", "pool_id": pool.id}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    assert all(row["action"] == "create" for row in preview.json()["rows"]), preview.text
    data["numbering_token"] = preview.json()["numbering_token"]
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert response.status_code == 200, response.text
    assert response.json()["cashflows_created"] == 10
    assert response.json()["rebates_created"] == 3
    order_ids = [seeded_db.scalar(select(Order.id).where(Order.order_no == row["order_no"]))
                 for row in response.json()["rows"]]
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id.in_(order_ids))).all()
    manual = [flow for flow in flows if flow.source_type == "MANUAL"]
    assert len(manual) == 4
    assert all(flow.entry_source == "ORDER_CASHFLOW" and flow.pool_id == pool.id for flow in manual)
    assert {flow.accounting_attribute for flow in manual} == {"OTHER_INCOME", "OTHER_EXPENSE"}
    assert {(flow.direction, flow.occurred_on.isoformat(), flow.created_at.isoformat()) for flow in manual} == {
        ("IN", "2026-10-04", "2026-10-04T09:10:11"),
        ("OUT", "2026-10-05", "2026-10-05T10:11:12"),
    }
    rebates = seeded_db.scalars(select(RebateRecord).where(RebateRecord.source_order_id.in_(order_ids))).all()
    assert len(rebates) == 3
    assert {(rebate.rebate_type, rebate.collected_on.isoformat()) for rebate in rebates} == {
        ("BUY", "2026-10-06"), ("SELL", "2026-10-07"),
    }
    rebate_events = seeded_db.scalars(select(OrderEvent).where(
        OrderEvent.order_id.in_(order_ids), OrderEvent.event_type == "REBATE")).all()
    expected_times = {"BUY": "2026-10-06T11:12:13", "SELL": "2026-10-07T12:13:14"}
    for rebate in rebates:
        event = next(event for event in rebate_events if event.source_id == rebate.rebate_no)
        flow = next(flow for flow in flows if flow.source_id == event.event_no)
        assert event.posted_at.isoformat() == expected_times[rebate.rebate_type]
        assert flow.created_at == event.posted_at
        assert flow.occurred_on == rebate.collected_on
    profits = order_cashflow_profit_by_order(seeded_db, order_ids=order_ids)
    assert profits[order_ids[0]] == Decimal("66.25")
    assert profits[order_ids[1]] == Decimal("-11")
    assert not any(flow.order_id == order_ids[2] for flow in flows)


@pytest.mark.parametrize(("income", "expense", "buy_rebate", "sell_rebate", "date", "message"), [
    ("-1", "", "", "", "2026-10-01", "不能为负数"),
    ("", "-1", "", "", "2026-10-01", "不能为负数"),
    ("", "", "-1", "", "2026-10-01", "不能为负数"),
    ("", "", "", "-1", "2026-10-01", "不能为负数"),
    ("abc", "", "", "", "2026-10-01", "有效金额"),
    ("", "", "1", "", "2026-10-01", "买号返点只能"),
    ("1", "", "", "", "", "须填写收入时间"),
])
def test_main_extra_cashflows_reject_invalid_values(seeded_client, headers, income, expense, buy_rebate, sell_rebate, date, message):
    content = ("业务类型,入库操作人,入库时间,回收价,提号价,收入,支出,买号返点,卖号返点\n"
               f"代挂,admin,{date},,,{income},{expense},{buy_rebate},{sell_rebate}\n").encode()
    response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                  files={"file": ("收支.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    assert any(message in error for error in response.json()["rows"][0]["errors"]), response.text


@pytest.mark.parametrize("field", ["收入", "支出", "买号返点", "卖号返点"])
@pytest.mark.parametrize(("amount", "timestamp", "error"), [
    ("10", "", "须填写"),
    ("", "2026-10-04 11:22:33", "无金额时须留空"),
    ("0", "2026-10-04 11:22:33", "无金额时须留空"),
    ("10", "2026-99-01", "格式无效"),
    ("10", "2026-10-04T11:22:33+08:00", "不支持时区"),
])
def test_main_finance_time_requires_matching_amount(field, amount, timestamp, error):
    from app.business.orders.importing.parsing.ledger_finance import historical_finance

    with pytest.raises(Validation, match=error):
        historical_finance({"回收价": "100", "入库时间": "2026-10-01",
                            field: amount, field + "时间": timestamp}, "HS")


@pytest.mark.parametrize("file_type", ["csv", "xlsx"])
def test_main_date_only_finance_previews_midnight_and_posts(seeded_client, seeded_db, headers, file_type):
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool
    from datetime import date

    pool = create_pool(seeded_db, name="日期导入账户", actor="pytest")
    seeded_db.commit()
    columns = ["业务类型", "入库操作人", "入库时间", "回收价", "收入", "收入时间",
               "支出", "支出时间", "买号返点", "买号返点时间", "卖号返点", "卖号返点时间"]
    values = ["回收", "admin", "2026-10-01", "100", "10", "2026-10-04",
              "2", "2026-10-05", "3", "2026-10-06", "5", "2026-10-07"]
    if file_type == "xlsx":
        book = Workbook()
        book.active.title = "主订单信息"
        book.active.append(columns)
        book.active.append([date.fromisoformat(value) if "时间" in column else value
                            for column, value in zip(columns, values, strict=True)])
        output = BytesIO()
        book.save(output)
        content = output.getvalue()
    else:
        content = (",".join(columns) + "\n" + ",".join(values) + "\n").encode()
    files = {"file": ("日期订单." + file_type, content)}
    data = {"existing": "skip", "pool_id": pool.id, "editable": "true"}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    row = preview.json()["rows"][0]
    assert row["action"] == "create", preview.text
    for index, field in enumerate(["收入时间", "支出时间", "买号返点时间", "卖号返点时间"], 4):
        assert row["values"][field] == f"2026-10-{index:02d} 00:00"
    assert row["values"]["入库时间"] == "2026-10-01 00:00"
    data["numbering_token"] = preview.json()["numbering_token"]
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == row["order_no"]))
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category != "BUY")).all()
    assert len(flows) == 4
    assert {flow.occurred_on.day for flow in flows} == {4, 5, 6, 7}
    assert all(flow.created_at.hour == flow.created_at.minute == flow.created_at.second == 0 for flow in flows)


@pytest.mark.parametrize("profit", ["30", "0"])
@pytest.mark.parametrize("inventory", [False, True])
def test_consignment_import_sale_amount_optional(seeded_client, seeded_db, headers, profit, inventory):
    from decimal import Decimal
    from sqlalchemy import select
    from app.domain.trade_models.order import Order, OrderEvent
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.account import Account
    from app.settings.field_definitions.pools import create_pool
    from app.business.orders.querying.amount_summaries import sale_amount
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order

    pool = create_pool(seeded_db, name="代挂选填售价", actor="pytest")
    seeded_db.commit()
    heading = "业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润"
    values = f"代挂,admin,2026-10-01,,,2026-10-03,admin,,{profit}"
    if inventory:
        heading += ",库存状态"
        values += ",已售"
    content = (heading + "\n" + values + "\n").encode()
    files = {"file": ("代挂.csv", content, "text/csv")}
    data = {"existing": "skip", "pool_id": pool.id}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["rows"][0]["action"] == "create", preview.text
    data["numbering_token"] = preview.json()["numbering_token"]
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert result.status_code == 200, result.text
    number = result.json()["rows"][0]["order_no"]
    order = seeded_db.scalar(select(Order).where(Order.order_no == number))
    assert order.status == "COMPLETED"
    event = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).one()
    assert event.event_type == "SELL" and event.amount == Decimal("0")
    assert event.form_extra["historical_sale_amount_missing"] is True
    assert sale_amount("DG", [event]) is None
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert len(flows) == int(Decimal(profit) > 0)
    assert all(flow.amount == Decimal(profit) and flow.accounting_attribute == "DG_REVENUE" for flow in flows)
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id]).get(order.id, Decimal("0")) == Decimal(profit)
    if inventory:
        account = seeded_db.get(Account, order.account_id)
        assert account.status == "SOLD" and account.inventory_status == "OUT_OF_STOCK"


@pytest.mark.parametrize(("kind", "price"), [("回收", "100,"), ("提号", ",100")])
def test_stock_import_still_requires_sale_amount(seeded_client, headers, kind, price):
    content = ("业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额\n"
               f"{kind},admin,2026-10-01,{price},2026-10-03,admin,\n").encode()
    response = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "skip"},
                                  files={"file": ("缺售价.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    assert any("售出金额和售卖时间须同时填写" in error for error in response.json()["rows"][0]["errors"])


@pytest.mark.parametrize(("kind", "field"), [("HS", "提号价"), ("TH", "回收价"), ("DG", "回收价"),
                                            ("DG", "提号价")])
@pytest.mark.parametrize("amount", ["0", "10"])
def test_main_prices_only_accept_matching_order_type(kind, field, amount):
    from app.business.orders.importing.parsing.ledger_finance import historical_finance

    record = {"回收价": "100" if kind == "HS" else "", "提号价": "100" if kind == "TH" else "",
              "入库时间": "2026-10-01", field: amount}
    with pytest.raises(Validation, match=field):
        historical_finance(record, kind)


@pytest.mark.parametrize("kind", ["HS", "TH", "DG"])
@pytest.mark.parametrize("date_only", [False, True])
def test_template_all_fields_land_in_business_records(seeded_client, seeded_db, headers, kind, date_only):
    from datetime import datetime
    from decimal import Decimal
    from sqlalchemy import select
    from app.domain.foundation import GameTypeOption
    from app.domain.users import User
    from app.domain.trade_models.order import Order, OrderEvent
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.business.orders.importing.field_definitions import MAIN_FIELDS
    from app.business.orders.importing.templates.template import build_order_import_template
    from app.business.orders.querying.amount_summaries import sale_amount
    from app.settings.field_definitions.pools import create_pool
    from app.finance.overview.balances import pool_balance
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order

    admin = seeded_db.scalar(select(User).where(User.username == "admin"))
    people = [User(username=f"contract_operator_{i}", display_name=name, password_hash=admin.password_hash,
                   is_active=True) for i, name in enumerate(["入库经办", "售出经办", "收入经办", "支出经办", "买返经办", "卖返经办"])]
    game = GameTypeOption(name="导入契约游戏", is_active=True)
    seeded_db.add_all([game, *people])
    pool = create_pool(seeded_db, name="全字段契约账户", actor="pytest")
    seeded_db.commit()
    times = {label: datetime(2026, 10, day, hour, 22, 33) for label, day, hour in [
        ("入库时间", 1, 9), ("售卖时间", 3, 10), ("收入时间", 4, 11), ("支出时间", 5, 12),
        ("买号返点时间", 6, 13), ("卖号返点时间", 7, 14),
    ]}
    if date_only:
        times = {label: value.replace(hour=0, minute=0, second=0) for label, value in times.items()}
    values = {
        "业务类型": {"HS": "回收", "TH": "提号", "DG": "代挂"}[kind],
        "游戏类型": game.name, "游戏账号/产品": "000123456",
        "回收价": 100 if kind == "HS" else None, "提号价": 100 if kind == "TH" else None,
        "入库时间": times["入库时间"], "入库操作人": people[0].display_name,
        "售出金额": 150 if kind != "DG" else None, "代挂利润": 30 if kind == "DG" else None,
        "售卖时间": times["售卖时间"], "售卖操作人": people[1].display_name,
        "收入": Decimal("12.50"), "收入时间": times["收入时间"], "收入操作人": people[2].display_name,
        "支出": Decimal("4.25"), "支出时间": times["支出时间"], "支出操作人": people[3].display_name,
        "买号返点": 3 if kind != "DG" else None,
        "买号返点时间": times["买号返点时间"] if kind != "DG" else None,
        "买号返点操作人": people[4].display_name if kind != "DG" else None,
        "卖号返点": 5, "卖号返点时间": times["卖号返点时间"], "卖号返点操作人": people[5].display_name,
    }
    assert set(values) == {label for _, label in MAIN_FIELDS}
    book = load_workbook(BytesIO(build_order_import_template(set(), games=[game.name], operators=[p.display_name for p in people])))
    for cell in book.active[2]:
        if cell.value not in values:
            continue
        value = values[cell.value]
        book.active.cell(3, cell.column, value.date() if date_only and isinstance(value, datetime) else value)
    output = BytesIO()
    book.save(output)
    files = {"file": ("全字段.xlsx", output.getvalue())}
    data = {"existing": "skip", "editable": "true", "pool_id": pool.id}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    row = preview.json()["rows"][0]
    assert row["action"] == "create" and row["row"] == 3, preview.text
    for field in ("收入操作人", "支出操作人"):
        assert values[field] in preview.json()["choices"][field]
    data["numbering_token"] = preview.json()["numbering_token"]
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert result.status_code == 200, result.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == row["order_no"]))
    account = seeded_db.get(Account, order.account_id)
    assert order.order_type == kind and order.trade_date == times["入库时间"].date() and order.status == "COMPLETED"
    assert order.form_extra["business_responsible_ids"] == [people[0].id]
    assert account.game_account == "000123456" and account.game_type == game.value
    assert account.inventory_entry_at == times["入库时间"] and account.status == "SOLD" and account.inventory_status == "OUT_OF_STOCK"
    assert account.business_mode == ("SELF" if kind == "HS" else "DISTRIBUTION")
    assert account.cost_amount == Decimal("100" if kind != "DG" else "0")
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert all(flow.pool_id == pool.id for flow in flows)
    sell = next(event for event in events if event.event_type == "SELL")
    assert sell.operator_user_ids == [people[1].id] and sell.posted_at == times["售卖时间"]
    assert sale_amount(kind, events) == (Decimal("150") if kind != "DG" else None)
    for category, expected, stamp, operator in [("BUY", 100, "入库时间", people[0]), ("SELL", 150 if kind != "DG" else 30, "售卖时间", people[1])]:
        matching = [flow for flow in flows if flow.category == category]
        if category == "BUY" and kind == "DG":
            assert not matching
            continue
        assert len(matching) == 1 and matching[0].amount == Decimal(expected)
        assert matching[0].created_at == times[stamp] and matching[0].operator_user_ids == [operator.id]
    manual = [flow for flow in flows if flow.entry_source == "ORDER_CASHFLOW"]
    assert len(manual) == 2
    for direction, label, operator in [("IN", "收入", people[2]), ("OUT", "支出", people[3])]:
        flow = next(flow for flow in manual if flow.direction == direction)
        assert flow.amount == values[label] and flow.created_at == times[label + "时间"]
        assert flow.operator_user_ids == [operator.id] and flow.source_type == "MANUAL"
    rebates = seeded_db.scalars(select(RebateRecord).where(RebateRecord.source_order_id == order.id)).all()
    assert len(rebates) == (1 if kind == "DG" else 2)
    for rebate in rebates:
        label, operator = ("买号返点", people[4]) if rebate.rebate_type == "BUY" else ("卖号返点", people[5])
        event = next(event for event in events if event.source_type == "REBATE" and event.source_id == rebate.rebate_no)
        flow = next(flow for flow in flows if flow.source_id == event.event_no)
        assert rebate.amount == values[label] and rebate.collected_on == times[label + "时间"].date()
        assert rebate.operator_user_ids == event.operator_user_ids == flow.operator_user_ids == [operator.id]
        assert event.posted_at == flow.created_at == times[label + "时间"]
    expected_profit = Decimal("43.25" if kind == "DG" else "66.25")
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == expected_profit
    assert pool_balance(seeded_db, pool.id)["available"] == expected_profit
    assert result.json()["cashflows_created"] == len(flows) and result.json()["rebates_created"] == len(rebates)


def test_inventory_supplement_checks_consignment_income_without_other_receipts(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order
    from app.domain.trade_models.cashflow import Cashflow
    from app.settings.field_definitions.pools import create_pool

    pool = create_pool(seeded_db, name="代挂补库存核对", actor="pytest")
    seeded_db.commit()
    original = ("订单号,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润,收入,收入时间,卖号返点,卖号返点时间\n"
                "DG0831,代挂,admin,2026-10-01,,,2026-10-03,admin,1000,30,10,2026-10-04,5,2026-10-05\n").encode()
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip", "pool_id": pool.id},
                                  files={"file": ("历史.csv", original, "text/csv")})
    assert response.status_code == 200, response.text
    before_flows = seeded_db.scalars(select(Cashflow.id)).all()
    supplement = ("库存编号,订单号,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,代挂利润\n"
                  "KU_08310,DG0831,代挂,admin,2026-10-01,,,2026-10-03,admin,1000,30\n").encode()
    files = {"file": ("补库存.csv", supplement, "text/csv")}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "inventory"}, files=files)
    assert preview.status_code == 200 and preview.json()["rows"][0]["action"] == "inventory", preview.text
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "inventory"}, files=files)
    assert result.status_code == 200, result.text
    assert result.json()["inventories_created"] == 1 and result.json()["cashflows_created"] == 0
    assert seeded_db.scalars(select(Cashflow.id)).all() == before_flows
    assert seeded_db.scalar(select(Order).where(Order.order_no == "DG0831")).account_id is not None


def test_main_finance_service_failure_rolls_back_every_record_and_retries(seeded_client, seeded_db, headers, monkeypatch):
    from sqlalchemy import func, select
    from app.domain.foundation import AuditLog, DocumentSequence
    from app.domain.trade_models.order import Order, OrderEvent
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.business.orders.importing.writes import historical_finance_write
    from app.settings.field_definitions.pools import create_pool

    pool = create_pool(seeded_db, name="原子入库验证", actor="pytest")
    seeded_db.commit()
    models = [Order, Account, OrderEvent, Cashflow, RebateRecord, AuditLog]
    before = {model: seeded_db.scalar(select(func.count()).select_from(model)) for model in models}
    sequences = dict(seeded_db.execute(select(DocumentSequence.sequence_key, DocumentSequence.current_value)).all())
    content = ("业务类型,入库操作人,入库时间,回收价,收入,收入时间,支出,支出时间,买号返点,买号返点时间\n"
               "回收,admin,2026-10-01,100,10,2026-10-02,2,2026-10-03,3,2026-10-04\n").encode()
    files = {"file": ("回滚.xlsx.csv", content, "text/csv")}
    data = {"existing": "skip", "pool_id": pool.id}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200 and preview.json()["rows"][0]["action"] == "create", preview.text
    data["numbering_token"] = preview.json()["numbering_token"]
    original = historical_finance_write.create_rebate
    def reject_rebate(*_args, **_kwargs):
        raise Validation("返点业务服务拒绝本次凭证")
    monkeypatch.setattr(historical_finance_write, "create_rebate", reject_rebate)
    failed = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert failed.status_code == 422, failed.text
    assert {model: seeded_db.scalar(select(func.count()).select_from(model)) for model in models} == before
    assert dict(seeded_db.execute(select(DocumentSequence.sequence_key, DocumentSequence.current_value)).all()) == sequences
    monkeypatch.setattr(historical_finance_write, "create_rebate", original)
    retry = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    assert retry.status_code == 200, retry.text
    assert retry.json()["created"] == 1 and retry.json()["inventories_created"] == 1
    assert retry.json()["cashflows_created"] == 4 and retry.json()["rebates_created"] == 1


@pytest.mark.parametrize(("change", "message"), [
    ("buy_amount", "金额"), ("sell_amount", "金额"), ("buy_date", "日期"), ("sell_date", "日期"),
    ("buy_pool", "账户"), ("sell_pool", "账户"), ("split_amount", "金额"), ("split_no_origin", "账户"),
    ("split_refund", "账户"), ("excess_refund", "金额"), ("split", None), ("refund_other_pool", None),
])
def test_trade_cashflows_must_match_before_import_and_refund(seeded_client, seeded_db, headers, change, message):
    """全款买卖逐笔核日期、按事件核合计，跨账户拆分后有实际退款须先核对原交易。"""
    from decimal import Decimal
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order

    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    other = Pool(code="split-import", name="拆分收支", created_by="pytest", updated_by="pytest")
    seeded_db.add(other)
    seeded_db.commit()
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "入库时间", "业务类型", "入库操作人"])
    book.active.append(["TH0980", "2026-10-17", "提号", "admin"])
    events = book.create_sheet("操作明细")
    events.append(["订单号", "事件号", "动作", "动作时间", "金额", "金额归属", "资金账户编码", "退款关联事件号", "原因"])
    buy, sale, refund = [f"TH0980-EV-{kind}-01" for kind in ("BUY", "SELL", "CANCEL")]
    events.append(["TH0980", buy, "买入", "2026-10-17", "80", "本金", pool.code])
    events.append(["TH0980", sale, "售出", "2026-10-18", "100", "总额", pool.code])
    flows = book.create_sheet("资金明细")
    flows.append(["订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型", "来源编号"])
    flows.append(["TH0980", "ZC07890", "BUY", "支出", "80", "2026-10-17", pool.code, "TH_DIRECT_COST", "ORDER_EVENT", buy])
    flows.append(["TH0980", "SR07890", "SELL", "收入", "100", "2026-10-18", pool.code, "TH_REVENUE", "ORDER_EVENT", sale])
    if change.startswith("split"):
        flows["E3"] = "60"
        flows.append(["TH0980", "SR07891", "SELL", "收入", "39" if change == "split_amount" else "40",
                      "2026-10-18", other.code, "TH_REVENUE", "ORDER_EVENT", sale])
    if change in {"buy_amount", "sell_amount", "excess_refund"}:
        flows["E2" if change == "buy_amount" else "E3"] = "1"
    if change in {"buy_date", "sell_date"}:
        flows["F2" if change == "buy_date" else "F3"] = "2026-09-30"
    if change in {"buy_pool", "sell_pool", "split_no_origin"}:
        flows["G2" if change == "buy_pool" else "G3"] = other.code
    if change in {"split_refund", "excess_refund", "refund_other_pool"}:
        events.append(["TH0980", refund, "取消", "2026-10-19", "100", "总额", other.code, sale, "取消售出"])
        flows.append(["TH0980", "ZC07891", "CANCEL", "支出", "100", "2026-10-19", other.code, "REFUND", "ORDER_EVENT", refund])
    output = BytesIO()
    book.save(output)
    files = {"file": ("订单.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}
    data = {"existing": "skip", "sections": ["events", "cashflows"]}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data=data, files=files)
    assert preview.status_code == 200, preview.text
    result = seeded_client.post("/api/order-imports/execute", headers=headers, data=data, files=files)
    order = seeded_db.scalar(select(Order).where(Order.order_no == "TH0980"))
    if message:
        assert any(error["sheet"] == "资金明细" and error["row"] >= 2 and message in error["message"]
                   for error in preview.json()["detail_errors"]), preview.text
        assert result.status_code == 422, result.text
        assert order is None
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_id.in_([buy, sale, refund]))) is None
        return
    assert not preview.json()["detail_errors"]
    assert result.status_code == 200, result.text
    actual = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert len(actual) == 3 and {flow.pool_id for flow in actual} == {pool.id, other.id}
    assert sum(flow.amount for flow in actual if flow.direction == "IN") == Decimal("100")
    assert order.status == ("ACTIVE" if change == "refund_other_pool" else "COMPLETED")


@pytest.mark.parametrize(("price", "commission", "posting", "expected"), [
    ("", 30, ",,,,,", 30),
    ("", 0, ",,,,,", 0),
    ("1000", 0, "2,2026-10-04,,,,", 2),
    ("1000", 0, ",,3,2026-10-04,,", -3),
    ("1000", 0, ",,,,5,2026-10-04", 5),
    pytest.param("", 0, ",,,,,", None, id="missing-sale-evidence"),
    pytest.param("1000", 0, "2,2026-10-04,,,,", None, id="unrelated-manual-receipt"),
])
def test_imported_consignment_return_without_price_or_commission_can_exit(
    seeded_client, seeded_db, headers, price, commission, posting, expected,
):
    """历史代挂可缺成交价、佣金可为零。回库下架只按实际佣金核对，其他收支独立结转。"""
    from datetime import date
    from decimal import Decimal
    from uuid import uuid4

    from sqlalchemy import select

    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.operations.reports.profit import order_profit_detail
    from app.settings.field_definitions.pools import create_pool

    pool = create_pool(seeded_db, name="历史代挂下架", actor="pytest")
    seeded_db.commit()
    content = (
        "库存编号,订单号,业务模式,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售卖操作人,售出金额,库存状态,代挂利润,收入,收入时间,支出,支出时间,卖号返点,卖号返点时间\n"
        f"KU_00985,DG0985,分销,代挂,admin,2026-10-01,,,2026-10-03,admin,{price},已售,{commission},{posting}\n"
    ).encode()
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": pool.id, "existing": "skip"},
                                  files={"file": ("历史代挂.csv", content, "text/csv")})
    assert imported.status_code == 200, imported.text
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0985"))
    details = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
    sale = next(row for row in details.json()["events"] if row["event_type"] == "SELL")
    assert Decimal(sale["cancellable_amount"]) == commission
    flow_query = select(Cashflow.id, Cashflow.amount).where(Cashflow.order_id == order.id).order_by(Cashflow.id)
    original_flows = seeded_db.execute(flow_query).all()
    cancelled = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"event_type": "CANCEL", "amount": "0", "occurred_on": "2026-10-05", "offset_event_id": sale["id"],
              "reason": "退货回库", "finalize_sale_cancel": True})
    assert cancelled.status_code == 201, cancelled.text
    if expected is None:
        from app.domain.foundation import AuditLog

        batch = seeded_db.get(AuditLog, imported.json()["batch_id"])
        rows = batch.after_json["created_rows"]
        missing = "cashflow" if price else "order_events"
        batch.after_json = {**batch.after_json, "created_rows": {**rows, missing: []}}
        seeded_db.commit()
    offsale = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-11-02", "unlisted_at": "2026-11-02T12:00"})
    seeded_db.expire_all()
    account = seeded_db.get(Account, order.account_id)
    assert seeded_db.execute(flow_query).all() == original_flows
    rows = order_profit_detail(seeded_db, from_date=date(2026, 11, 2), to_date=date(2026, 11, 2))["items"]
    if expected is None:
        assert offsale.status_code == 422, offsale.text
        assert (order.status, account.status, account.inventory_status) == ("ACTIVE", "WAITING", "IN_STOCK")
        assert rows == []
        return
    assert offsale.status_code == 200, offsale.text
    assert (order.status, account.status, account.inventory_status) == ("CANCELLED", "VOID", "OUT_OF_STOCK")
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, expected)]


@pytest.mark.parametrize("action,field", [("寄售", "listed_at"), ("下架", "platform_unlisted_at")])
def test_import_listing_dates_match_business_day(seeded_client, seeded_db, headers, action, field):
    """上下架时间与业务日冲突时，完整导入预检和执行都拒绝且不落单。"""
    from sqlalchemy import select
    from app.domain.trade_models.order import Order

    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "入库时间", "业务类型"])
    main.append(["DG0970", "2026-10-17", "代挂"])
    events = book.create_sheet("操作明细")
    events.append(["订单号", "事件号", "事件顺序", "动作", "运营动作", "动作时间", "运营详情(JSON)"])
    events.append(["DG0970", "DG0970-EV-OPERATE-01", "1", "运营", action, "2026-10-17",
                   json.dumps({"consignment_platforms": ["千寻"], field: "2026-10-18T10:00"})])
    output = BytesIO()
    book.save(output)
    for path in ("preview", "execute"):
        result = seeded_client.post("/api/order-imports/" + path, headers=headers,
                                    data={"existing": "skip", "sections": "events"},
                                    files={"file": ("订单.xlsx", output.getvalue())})
        if path == "preview":
            assert result.status_code == 200
            assert any("业务日期" in error["message"] for error in result.json()["detail_errors"]), result.text
        else:
            assert result.status_code == 422 and "业务日期" in result.text
        assert seeded_db.scalar(select(Order.id).where(Order.order_no == "DG0970")) is None


@pytest.mark.parametrize(("column", "bad", "expected"), [
    ("返点单号", "DG0986-RB01", "返点单号"),
    ("返点类型", "押金", "返点类型"),
    ("返点状态", "错误", "返点状态"),
    ("返点金额", "错误", "金额"),
    ("收到日期", "2026-11-17 09:00", "收到日期须填写有效日期"),
    ("返点时间", "2026-11-18T10:00", "返点时间须与业务日期一致"),
    ("返点状态", "已撤销", "冲销已下线"),
])
def test_preview_rejects_invalid_rebate_fields_before_writing(seeded_client, headers, column, bad, expected):
    """返点预检需在落库前定位单号、类型、状态、金额和时间错误的表格行。"""
    book = Workbook()
    main = book.active
    main.title = "主订单信息"
    main.append(["订单号", "业务类型"])
    main.append(["DG0987", "代挂"])
    detail = book.create_sheet("返点明细")
    row = {"订单号": "DG0987", "返点单号": "DG0987-RB01", "返点类型": "卖号返点",
           "返点状态": "有效", "收到日期": "2026-11-17", "返点金额": "5.00"}
    row[column] = bad
    detail.append(list(row))
    detail.append(list(row.values()))
    output = BytesIO()
    book.save(output)
    response = seeded_client.post("/api/order-imports/preview", headers=headers,
                                  data={"existing": "skip", "sections": "rebates"},
                                  files={"file": ("订单.xlsx", output.getvalue())})
    assert response.status_code == 200, response.text
    errors = response.json()["detail_errors"]
    assert any(error.get("row") == 2 and expected in error["message"] for error in errors), errors
