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
import re
import pytest
from io import BytesIO
from openpyxl import load_workbook
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.domain.trade_models.installment import InstallmentSchedule
from app.domain.trade_models.order import Order
from app.business.orders.creation.create import create_order
from app.business.installments.creation import create as inst_create

TODAY = date(2026, 10, 12)


def _contract(seeded_db, *, principal="1200.00", down_payment="200.00", periods=2, per_period="500.00"):
    order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="TH",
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


@pytest.mark.parametrize(
    "paid, bad_debt, waived, total, remaining",
    [
        pytest.param("0", "0", "0", "1200.00", "1200.00", id="unpaid"),
        pytest.param("200", "0", "0", "1200.00", "1000.00", id="down-payment"),
        pytest.param("300", "100", "0", "1200.00", "800.00", id="bad-debt"),
        pytest.param("900", "0", "500", "700.00", "0.00", id="waiver-floor"),
    ],
)
def test_receivable_list_and_totals(seeded_client, seeded_db, headers, paid, bad_debt, waived, total, remaining):
    contract = _contract(seeded_db)
    contract.paid_amount = Decimal(paid)
    contract.bad_debt_amount = Decimal(bad_debt)
    contract.waived_amount = Decimal(waived)
    seeded_db.commit()

    params = {"order_id": contract.order_id}
    listing = seeded_client.get("/api/installments", headers=headers, params=params)
    summary = seeded_client.get("/api/installments/totals", headers=headers, params=params)
    assert listing.status_code == 200, listing.text
    assert summary.status_code == 200, summary.text
    row, = listing.json()["items"]
    assert row["id"] == contract.id
    assert "extra_values" not in row
    assert row["total_receivable"] == total
    assert row["remaining_receivable"] == remaining
    assert Decimal(row["paid_amount"]) == Decimal(paid)
    totals = summary.json()
    assert totals["total_count"] == 1
    assert Decimal(totals["total_receivable"]) == Decimal(total)
    assert Decimal(totals["total_paid"]) == Decimal(paid)
    assert Decimal(totals["total_remaining"]) == Decimal(remaining)


def _assert_invalid_field(response, field: str) -> None:
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["code"] == "VALIDATION_ERROR", body
    assert [error["field"] for error in body["details"]["errors"]] == [field], body


def test_installment_creation_rejects_removed_extra_values(seeded_client, seeded_db, headers):
    """分期建档和售出接口拒绝未声明字段，返回 422 并仅指出对应的非法字段。"""
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
    payload = {"order_id": order.id, "contract_type": "PICKUP_SALE", "principal": "100",
               "periods": 1, "per_period": "100", "first_due_on": TODAY.isoformat()}
    invalid = seeded_client.post("/api/installments", headers=headers, json={**payload, "extra_values": {}})
    _assert_invalid_field(invalid, "extra_values")
    ignored_form = seeded_client.post("/api/installments", headers=headers,
                                     json={**payload, "form_extra": {"receipt": "凭据"}})
    _assert_invalid_field(ignored_form, "form_extra")
    stock_sale = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
                                   json={**payload, "contract_type": "STOCK_SALE", "paid_on": TODAY.isoformat(), "extra_values": {}})
    _assert_invalid_field(stock_sale, "extra_values")


@pytest.mark.parametrize(
    "down_payment, per_period, expected_amounts",
    [
        pytest.param("200.00", "500.00", [200, 500, 500], id="down-payment-first"),
        pytest.param("0.00", "600.00", [600, 600], id="no-down-payment"),
    ],
)
def test_export_rows_include_remaining_receivable(
    seeded_client, seeded_db, headers, down_payment, per_period, expected_amounts,
):
    """CSV 和 Excel 将首付或无首付时的首笔余款列为第 1 期，保留剩余应收与逾期状态。"""
    contract = _contract(seeded_db, down_payment=down_payment, per_period=per_period)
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
    expected_periods = list(range(1, len(expected_amounts) + 1))
    assert [int(n) for n in re.findall(r"期次：(\d+)", row["期次明细"])] == expected_periods
    assert [Decimal(n) for n in re.findall(r"应收金额：([\d.]+)", row["期次明细"])] == expected_amounts
    workbook_response = seeded_client.get("/api/installments/export.xlsx", headers=headers)
    assert workbook_response.status_code == 200
    workbook = load_workbook(BytesIO(workbook_response.content), data_only=True)
    assert workbook.sheetnames == ["分期合约", "期次明细", "处置记录", "补充明细"]
    supplement = list(workbook["补充明细"].values)
    assert any(row[0] == contract.inst_no and row[2] == "备注来源" and row[3] == "人工录入" for row in supplement[1:])
    assert any(row[0] == contract.inst_no and row[2] == "核验次数" and row[3] == 0 for row in supplement[1:])
    columns, *terms = workbook["期次明细"].values
    assert [term[columns.index("期次")] for term in terms] == expected_periods
    assert [term[columns.index("应收金额")] for term in terms] == expected_amounts
    first_balance = terms[1 if Decimal(down_payment) else 0]
    assert first_balance[columns.index("状态")] == "逾期"
    assert all(term[columns.index("合约号")] == contract.inst_no for term in terms)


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
    for extra_filters, expected in (
        ({"sort_desc": "true"}, [second.inst_no, matching.inst_no]),
        ({"sort_desc": "false"}, [matching.inst_no, second.inst_no]),
        ({"keyword": matching.inst_no.lower()}, [matching.inst_no]),
        ({"keyword": seeded_db.get(Order, second.order_id).order_no}, [second.inst_no]),
    ):
        params = {**filters, **extra_filters}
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
    """分期列表、合计和导出拒绝越界订单编号，返回 422 并准确指出 order_id。"""
    response = seeded_client.get(path, headers=headers, params={"order_id": order_id})
    _assert_invalid_field(response, "order_id")
