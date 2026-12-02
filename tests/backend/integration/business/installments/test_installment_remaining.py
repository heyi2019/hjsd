"""INSTALLMENT-01 分期合约「剩余应收」口径（INST）。

背景：前端原先自己算 `total_receivable - paid_amount - bad_debt_amount`，先收款后减免
时会出现负的「剩余」。现由后端下发 `remaining_receivable`，本文件锁住：

1. 未收款时剩余等于总应收；
2. 部分收款 + 坏账时按差额算；
3. 已收 + 坏账超过总应收（减免把应收降到已收之下）时取 0，不返回负数；
4. 列表接口确实下发该字段，前端不再自行相减。
"""
from __future__ import annotations

from uuid import uuid4

import csv
import pytest
import importlib
from io import BytesIO
from openpyxl import load_workbook
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.business.orders.creation.create import create_order
from app.business.installments.creation import create as inst_create

TODAY = date(2026, 10, 12)


@pytest.mark.parametrize(("paid", "bad_debt", "status", "expected"), [
    ("300", "100", "ACTIVE", "800.00"),
    ("1100", "200", "ACTIVE", "0.00"),
    ("0", "0", "CANCELLED", "0.00"),
])
def test_shared_remaining_receivable(seeded_db, paid, bad_debt, status, expected):
    from app.shared.installment_amounts import remaining_receivable

    contract = _contract(seeded_db)
    contract.paid_amount = Decimal(paid)
    contract.bad_debt_amount = Decimal(bad_debt)
    contract.status = status
    assert remaining_receivable(contract) == Decimal(expected)


def test_installment_models_follow_business_responsibilities():
    for module, name in (("creation.create_schema", "StockSaleIn"),
                         ("operation_schema", "PaymentIn"),
                         ("output_schema", "InstallmentOut")):
        model = getattr(importlib.import_module(f"app.business.installments.{module}"), name)
        assert model.__module__ == f"app.business.installments.{module}"
    assert importlib.util.find_spec("app.business.installments.schemas") is None


def _contract(seeded_db, *, principal="1200.00", down_payment="200.00", periods=2, per_period="500.00"):
    order = create_order(
        seeded_db,
        order_type="TH",
        trade_date=TODAY,
        actor="pytest",
    )
    return inst_create.create_installment(
        seeded_db,
        order_id=order.id,
        contract_type="PICKUP_SALE",
        principal=Decimal(principal),
        down_payment=Decimal(down_payment),
        periods=periods,
        per_period=Decimal(per_period),
        first_due_on=TODAY,
        actor="pytest",
    )


def _output(seeded_db, contract: Installment):
    from app.business.installments.output_schema import InstallmentOut

    seeded_db.refresh(contract)
    order = seeded_db.get(Order, contract.order_id)
    assert order is not None
    return InstallmentOut.model_validate(
        {
            **contract.__dict__,
            "order": {
                "id": order.id,
                "order_no": order.order_no,
                "order_type": order.order_type,
                "trade_date": order.trade_date,
            },
        }
    )


def test_remaining_equals_total_when_nothing_paid(seeded_db):
    out = _output(seeded_db, _contract(seeded_db))

    assert out.total_receivable == Decimal("1200.00")
    assert out.remaining_receivable == Decimal("1200.00")


def test_remaining_subtracts_paid_and_bad_debt(seeded_db):
    contract = _contract(seeded_db)
    contract.paid_amount = Decimal("300.00")
    contract.bad_debt_amount = Decimal("100.00")
    seeded_db.commit()

    out = _output(seeded_db, contract)

    assert out.remaining_receivable == Decimal("800.00")


def test_remaining_never_negative_after_waiver(seeded_db):
    # 先收 900，再减免 500：总应收 1200 − 500 = 700 < 已收 900 → 剩余按 0 计。
    contract = _contract(seeded_db)
    contract.paid_amount = Decimal("900.00")
    contract.waived_amount = Decimal("500.00")
    seeded_db.commit()

    out = _output(seeded_db, contract)

    assert out.total_receivable == Decimal("700.00")
    assert out.remaining_receivable == Decimal("0.00")


def test_list_endpoint_ships_remaining_receivable(seeded_client, seeded_db, headers):
    contract = _contract(seeded_db)
    contract.paid_amount = Decimal("200.00")
    seeded_db.commit()

    response = seeded_client.get("/api/installments", headers=headers)
    assert response.status_code == 200, response.text

    items = [item for item in response.json()["items"] if item["id"] == contract.id]
    assert items, "列表应包含刚创建的合约"
    assert items[0]["remaining_receivable"] == "1000.00"
    # 与总应收同源：总额由后端算，剩余不得比总额大。
    assert Decimal(items[0]["remaining_receivable"]) <= Decimal(
        items[0]["total_receivable"]
    )
    assert "extra_values" not in items[0]


def test_installment_creation_rejects_removed_extra_values(seeded_client, seeded_db, headers):
    order = create_order(seeded_db, order_type="TH", trade_date=TODAY, actor="pytest")
    payload = {"order_id": order.id, "contract_type": "PICKUP_SALE", "principal": "100",
               "periods": 1, "per_period": "100", "first_due_on": TODAY.isoformat()}
    invalid = seeded_client.post("/api/installments", headers=headers, json={**payload, "extra_values": {}})
    assert invalid.status_code == 422, invalid.text
    ignored_form = seeded_client.post("/api/installments", headers=headers,
                                     json={**payload, "form_extra": {"receipt": "凭据"}})
    assert ignored_form.status_code == 422, ignored_form.text
    stock_sale = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
                                   json={**payload, "contract_type": "STOCK_SALE", "paid_on": TODAY.isoformat(), "extra_values": {}})
    assert stock_sale.status_code == 422, stock_sale.text
    saved = seeded_client.post("/api/installments", headers=headers, json=payload)
    assert saved.status_code == 201, saved.text
    assert "extra_values" not in saved.json()


def test_export_rows_include_remaining_receivable(seeded_client, seeded_db, headers):
    """导出走同一份 schema：剩余字段不能只在页面有、导出没有。"""
    contract = _contract(seeded_db)
    period = seeded_db.scalar(select(InstallmentSchedule).where(InstallmentSchedule.installment_id == contract.id,
                                                                  InstallmentSchedule.period_no == 1))
    period.due_on = date.today() - timedelta(days=1)
    contract.form_extra = {"备注来源": "人工录入", "核验次数": 0}
    seeded_db.commit()

    response = seeded_client.get("/api/installments/export.csv", headers=headers)
    assert response.status_code == 200, response.text
    rows = list(csv.reader(response.text.splitlines()))
    header = rows[0]
    # 列表列注册表里「剩余」列 key 是 remaining，导出必须真的填上值（不是空列）。
    assert "剩余" in header
    assert "合约扩展字段" not in header
    index = header.index("剩余")
    contract_rows = [row for row in rows[1:] if contract.inst_no in row]
    assert contract_rows, "导出应包含刚创建的合约"
    assert contract_rows[0][index] == "1200.00"
    row = dict(zip(header, contract_rows[0]))
    order = seeded_db.get(Order, contract.order_id)
    assert row["订单"] == order.order_no
    assert row["业务类型"] == "提号"
    assert Decimal(row["总应收"]) == Decimal("1200.00")
    assert Decimal(row["坏账"]) == Decimal("0.00")
    assert "还款客户" in header
    assert row["状态"] == "逾期"
    assert "人工录入" in row["操作扩展字段"]
    assert not row["操作扩展字段"].startswith("{")
    assert not row["期次明细"].startswith("[")
    workbook_response = seeded_client.get("/api/installments/export.xlsx", headers=headers)
    assert workbook_response.status_code == 200
    workbook = load_workbook(BytesIO(workbook_response.content), data_only=True)
    assert workbook.sheetnames == ["分期合约", "期次明细", "处置记录", "补充明细"]
    supplement = list(workbook["补充明细"].values)
    assert any(row[0] == contract.inst_no and row[2] == "备注来源" and row[3] == "人工录入" for row in supplement[1:])
    assert any(row[0] == contract.inst_no and row[2] == "核验次数" and row[3] == 0 for row in supplement[1:])
    rows = list(workbook["期次明细"].values)
    assert "合约号" in rows[0] and "期次" in rows[0] and len(rows) == 4
    assert [row[1] for row in rows[1:]] == [0, 1, 2]
    assert Decimal(str(rows[2][3])) == Decimal("500.00")
    assert rows[2][rows[0].index("状态")] == "逾期"
    assert all(row[0] == contract.inst_no for row in rows[1:])

    stored = seeded_db.scalar(select(Installment).where(Installment.id == contract.id))
    assert stored is not None


def test_installment_export_uses_same_status_type_and_date_filters_as_list(seeded_client, seeded_db, headers):
    matching = _contract(seeded_db)
    wrong_date = _contract(seeded_db)
    wrong_type = _contract(seeded_db)
    wrong_status = _contract(seeded_db)
    for contract in (matching, wrong_date, wrong_status):
        contract.contract_type = "STOCK_SALE"
        contract.status = "OVERDUE"
    wrong_type.status = "OVERDUE"
    wrong_status.status = "SETTLED"
    seeded_db.get(Order, wrong_date.order_id).trade_date = date(2026, 9, 1)
    seeded_db.flush()
    filters = {"status": "OVERDUE", "contract_type": "STOCK_SALE", "trade_date_from": "2026-10-01", "trade_date_to": "2026-10-31"}
    listing = seeded_client.get("/api/installments", params=filters, headers=headers)
    exported = seeded_client.get("/api/installments/export.csv", params=filters, headers=headers)
    assert listing.status_code == exported.status_code == 200
    assert [item["id"] for item in listing.json()["items"]] == [matching.id]
    assert matching.inst_no in exported.text
    assert all(item.inst_no not in exported.text for item in (wrong_date, wrong_type, wrong_status))
    second = _contract(seeded_db)
    second.contract_type = "STOCK_SALE"
    second.status = "OVERDUE"
    seeded_db.get(Order, second.order_id).trade_date = date(2026, 10, 20)
    seeded_db.flush()
    for descending, expected in (("true", [second.inst_no, matching.inst_no]), ("false", [matching.inst_no, second.inst_no])):
        params = {**filters, "sort_desc": descending}
        csv_response = seeded_client.get("/api/installments/export.csv", params=params, headers=headers)
        csv_rows = list(csv.DictReader(csv_response.text.lstrip("\ufeff").splitlines()))
        assert [row["合约号"] for row in csv_rows] == expected
        workbook_response = seeded_client.get("/api/installments/export.xlsx", params=params, headers=headers)
        workbook = load_workbook(BytesIO(workbook_response.content), data_only=True)
        rows = list(workbook["分期合约"].values)
        index = rows[0].index("合约号")
        assert [row[index] for row in rows[1:]] == expected


def test_workbench_installment_cards_match_visible_contract_type(seeded_client, seeded_db, headers):
    visible = _contract(seeded_db)
    other_type = _contract(seeded_db)
    visible.contract_type = "STOCK_SALE"
    visible.status = "OVERDUE"
    other_type.status = "OVERDUE"
    seeded_db.flush()
    dashboard = seeded_client.get("/api/workbench/summary", headers=headers)
    totals = seeded_client.get("/api/installments/totals", params={"contract_type": "STOCK_SALE"}, headers=headers)
    assert dashboard.status_code == totals.status_code == 200
    assert dashboard.json()["installments"] == {"total_count": totals.json()["total_count"], "overdue_count": totals.json()["overdue_count"]} == {"total_count": 1, "overdue_count": 1}


@pytest.mark.parametrize("path", ["/api/installments", "/api/installments/totals", "/api/installments/export.csv", "/api/installments/export.xlsx"])
@pytest.mark.parametrize("order_id", [0, -1, 2147483648])
def test_installment_order_filter_rejects_invalid_database_id(seeded_client, headers, path, order_id):
    response = seeded_client.get(path, headers=headers, params={"order_id": order_id})
    assert response.status_code == 422
