"""CALC-01 分期台合计（总应收 / 已收 / 剩余）走服务端（INST）。

背景：前端原先对当前页合约 `reduce` 求和、并自己相减算剩余。现由
`GET /installments/totals` 按与 `/installments` **同一套筛选条件**聚合，本文件锁住：

1. 合计等于列表逐条之和（口径不能两套）；
2. 成交日期区间筛选在列表与合计上同时生效（前端不再本地筛）；
3. 剩余按 0 夹底，合计不会因为减免出现负数；
4. 状态筛选同样两边一致。
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest

from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.installments.creation import create as inst_create

D1 = date(2026, 9, 1)
D2 = date(2026, 10, 15)


def _contract(seeded_db, *, trade_date: date, paid: str = "0", down: str = "200.00",
              periods: int = 2, per_period: str = "500.00", contract_type: str = "PICKUP_SALE"):
    # PICKUP_SALE 仅 TH 且天然不带账号（保持其余合计用例的最简构造）。
    # STOCK_SALE 要求账号已入库：先建账号 + BUY 事件，再走 HS 订单。
    if contract_type == "STOCK_SALE":
        from app.business.inventory.account_create import create_account

        account = create_account(
            seeded_db,
            game_account=f"totals-stock-{trade_date.isoformat()}",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        )
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=trade_date, actor="pytest",
            account_id=account.id,
        )
        post_event(
            seeded_db, order.id, event_type="BUY", amount="1200.00",
            occurred_on=trade_date, actor="pytest", pool_id=1,
        )
    else:
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=trade_date, actor="pytest"
        )
    contract = inst_create.create_installment(
        seeded_db,
        order_id=order.id,
        contract_type=contract_type,
        principal=Decimal("1200.00"),
        down_payment=Decimal(down),
        periods=periods,
        per_period=Decimal(per_period),
        first_due_on=trade_date,
        actor="pytest",
    )
    if paid != "0" and contract_type != "STOCK_SALE":
        contract.paid_amount = Decimal(paid)
    seeded_db.commit()
    return contract


def _totals(seeded_client, headers, **params):
    response = seeded_client.get("/api/installments/totals", params=params, headers=headers)
    assert response.status_code == 200, response.text
    body = response.json()
    return (
        Decimal(body["total_receivable"]),
        Decimal(body["total_paid"]),
        Decimal(body["total_remaining"]),
    )


def test_list_and_totals_follow_trade_date_and_status(seeded_client, seeded_db, headers):
    early = _contract(seeded_db, trade_date=D1, paid="100.00")
    late = _contract(seeded_db, trade_date=D2, paid="300.00")

    def check(params, ids, amounts):
        listing = seeded_client.get("/api/installments", params=params, headers=headers)
        totals = seeded_client.get("/api/installments/totals", params=params, headers=headers)
        assert listing.status_code == 200, listing.text
        assert totals.status_code == 200, totals.text
        rows = listing.json()["items"]
        summary = totals.json()
        assert {row["id"] for row in rows} == ids, params
        assert summary["total_count"] == listing.json()["total"] == len(rows) == len(ids), params
        assert summary["overdue_count"] == sum(row["is_overdue"] for row in rows), params
        for field, key, expected in zip(
            ("total_receivable", "paid_amount", "remaining_receivable"),
            ("total_receivable", "total_paid", "total_remaining"),
            amounts, strict=True,
        ):
            assert sum(Decimal(row[field]) for row in rows) == Decimal(summary[key]) == expected, (params, key)

    check({}, {early.id, late.id}, (2400, 400, 2000))
    check({"trade_date_from": D2.isoformat(), "trade_date_to": D2.isoformat()}, {late.id}, (1200, 300, 900))
    check({"status": "PENDING"}, {early.id, late.id}, (2400, 400, 2000))
    from app.domain.trade_models.order import Order
    order_no = seeded_db.get(Order, late.order_id).order_no
    check({"keyword": order_no.lower()}, {late.id}, (1200, 300, 900))
    check({"keyword": early.inst_no}, {early.id}, (1200, 100, 1100))
    check({"keyword": "%"}, set(), (0, 0, 0))
    check({"order_id": early.order_id}, {early.id}, (1200, 100, 1100))
    check({"status": "SETTLED"}, set(), (0, 0, 0))


def test_totals_match_list_for_bad_debt_waiver_and_cancelled(seeded_client, seeded_db, headers):
    active = _contract(seeded_db, trade_date=D1, paid="300.00")
    active.bad_debt_amount = Decimal("100.00")
    active.waived_amount = Decimal("50.00")
    cancelled = _contract(seeded_db, trade_date=D2, paid="200.00")
    cancelled.status = "CANCELLED"
    seeded_db.commit()

    response = seeded_client.get("/api/installments", headers=headers)
    assert response.status_code == 200, response.text
    rows = {row["id"]: row for row in response.json()["items"]}
    assert Decimal(rows[active.id]["remaining_receivable"]) == Decimal("750.00")
    assert Decimal(rows[cancelled.id]["remaining_receivable"]) == Decimal("0.00")
    assert _totals(seeded_client, headers) == (Decimal("1150.00"), Decimal("300.00"), Decimal("750.00"))

    # 旁路数据可能已收和坏账之和超出应收，不向数据库写入异常值。
    from app.shared.orders.installment_amounts import remaining_receivable

    seeded_db.expunge(active)
    active.status = "ACTIVE"
    active.waived_amount = Decimal("0")
    active.paid_amount = Decimal("1100")
    active.bad_debt_amount = Decimal("200")
    assert remaining_receivable(active) == Decimal("0.00")
    assert remaining_receivable(cancelled) == Decimal("0.00")


def test_contract_type_filters_both_list_and_totals(seeded_client, seeded_db, headers):
    """分期面板按 contract_type 分列：列表与合计必须同受该条件约束，不能混入其它类型合同。"""
    # 两类金额刻意不同：STOCK_SALE 每期 600（合计 1400），PICKUP_SALE 每期 500（合计 1200）。
    stock = _contract(seeded_db, trade_date=D1, contract_type="STOCK_SALE", per_period="600.00")
    pickup = _contract(seeded_db, trade_date=D1, contract_type="PICKUP_SALE")

    listed = seeded_client.get(
        "/api/installments", params={"contract_type": "STOCK_SALE"}, headers=headers
    )
    assert listed.status_code == 200, listed.text
    rows = listed.json()["items"]
    assert [row["id"] for row in rows] == [stock.id]
    assert pickup.id not in [row["id"] for row in rows]

    expected_receivable = sum(Decimal(row["total_receivable"]) for row in rows)
    expected_paid = sum(Decimal(row["paid_amount"]) for row in rows)
    expected_remaining = sum(Decimal(row["remaining_receivable"]) for row in rows)
    assert _totals(seeded_client, headers, contract_type="STOCK_SALE") == (
        expected_receivable,
        expected_paid,
        expected_remaining,
    )

    # 按 PICKUP_SALE 过滤时只回另一份合约，合计随之切换，证明不是同一口袋。
    pickup_rows = seeded_client.get(
        "/api/installments", params={"contract_type": "PICKUP_SALE"}, headers=headers
    ).json()["items"]
    assert [row["id"] for row in pickup_rows] == [pickup.id]
    pickup_totals = _totals(seeded_client, headers, contract_type="PICKUP_SALE")
    assert pickup_totals == (
        Decimal(pickup_rows[0]["total_receivable"]),
        Decimal(pickup_rows[0]["paid_amount"]),
        Decimal(pickup_rows[0]["remaining_receivable"]),
    )
    assert pickup_totals != (expected_receivable, expected_paid, expected_remaining)


def test_collection_windows_count_contracts_and_only_unpaid_periods(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.installment import InstallmentSchedule

    today = date.today()
    contract = _contract(seeded_db, trade_date=today - timedelta(days=10), down="0", periods=6, per_period="200")
    periods = seeded_db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == contract.id, InstallmentSchedule.period_no > 0,
    ).order_by(InstallmentSchedule.period_no)).all()
    for period, offset in zip(periods, [-1, 0, 1, 3, 4, 5], strict=True):
        period.due_on = today + timedelta(days=offset)
    periods[1].received_amount = Decimal("50.10")
    periods[2].waived_amount = Decimal("10.20")
    seeded_db.commit()
    combined = seeded_client.get("/api/installments/totals", headers=headers).json()
    assert combined["total_count"] == combined["overdue_count"] == 1
    assert combined["total_receivable"] == "1200.00"
    for status, amount in (("OVERDUE", "200.00"), ("DUE_TODAY", "149.90"), ("DUE_SOON", "389.80")):
        params = {"status": status}
        rows = seeded_client.get("/api/installments", params=params, headers=headers).json()
        assert [row["id"] for row in rows["items"]] == [contract.id]
        result = seeded_client.get("/api/installments/totals", params=params, headers=headers).json()
        assert combined["reminders"] == result["reminders"]
        assert result["reminders"][status] == {"count": 1, "amount": amount}
    periods[1].received_amount = Decimal("200.00")
    periods[2].due_on = periods[3].due_on = today + timedelta(days=6)
    seeded_db.commit()
    for status in ("DUE_TODAY", "DUE_SOON"):
        assert seeded_client.get("/api/installments", params={"status": status}, headers=headers).json()["total"] == 0
        assert seeded_client.get("/api/installments/totals", headers=headers).json()["reminders"][status]["count"] == 0


@pytest.mark.parametrize("status", ["ACTIVE", "CLOSED", "CANCELLED"])
def test_installment_amount_parity(seeded_db, status):
    """有尾差、减免、坏账或已取消时，合计与合约金额口径一致。"""
    from app.business.installments.queries.totals import installment_totals
    from app.shared.orders.installment_amounts import remaining_receivable, total_receivable

    item = _contract(seeded_db, trade_date=D1)
    item.status = status
    item.final_period_adjustment = Decimal("-0.03")
    item.waived_amount = Decimal("10.17")
    item.paid_amount = Decimal("120.01")
    if status == "CLOSED":
        item.bad_debt_amount = Decimal("1069.79")
    seeded_db.flush()
    assert total_receivable(item) == Decimal("1189.80")
    assert remaining_receivable(item) == (Decimal("1069.79") if status == "ACTIVE" else 0)
    totals = installment_totals(seeded_db, order_id=item.order_id)
    assert totals["total_receivable"] == (0 if status == "CANCELLED" else total_receivable(item))
    assert totals["total_paid"] == (0 if status == "CANCELLED" else item.paid_amount)
    assert totals["total_remaining"] == remaining_receivable(item)
