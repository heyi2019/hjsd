"""DEPOSIT-01 押金剩余（DEP-01）：口径与夹底由后端下发。

背景：资金页表格与移动端卡片原先各写一遍 `实收 − 已退 − 已损失`，退+损超过实收时会
显示负的「剩余」。现由 `DepositOut.remaining_amount` 统一给出，本文件锁住：
1. 未退未损时剩余等于实收；
2. 部分退还 + 部分损失按差额算；
3. 退还与损失合计超过实收时按 0 计（不出现负数）；
4. 列表接口确实下发该字段。
"""
from __future__ import annotations

from integration.shared.deposit_test_data import deposit_counterparty

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.domain.trade_models.deposit_rebate import Deposit
from app.finance.deposits.lifecycle import lose_deposit, return_deposit
from app.finance.deposits.writes import create_deposit

TODAY = date(2026, 10, 4)


def _deposit(seeded_db, amount: str = "500.00") -> Deposit:
    return create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal(amount), paid_on=TODAY, actor="pytest"
    )


def _remaining(seeded_client, headers, deposit_id: int) -> Decimal:
    response = seeded_client.get("/api/deposits/page", headers=headers)
    assert response.status_code == 200, response.text
    row = next(item for item in response.json()["items"] if item["id"] == deposit_id)
    assert row["counterparty_name"] == "押金测试合作方"
    assert row["pool_name"]
    return Decimal(row["remaining_amount"])


def test_deposit_totals_cover_all_pages(seeded_client, seeded_db, headers):
    first = _deposit(seeded_db, "300.01")
    first.paid_on = date.today()
    first.returned_amount = Decimal("100.00")
    first.lost_amount = Decimal("20.00")
    second = _deposit(seeded_db, "500.00")
    second.paid_on = first.paid_on - timedelta(days=31)
    seeded_db.commit()

    original = seeded_client.get("/api/deposits/page", params={"record_id": second.id}, headers=headers)
    assert original.status_code == 200, original.text
    assert original.json()["total"] == 1
    assert [row["id"] for row in original.json()["items"]] == [second.id]

    for offset in (0, 1, 2):
        response = seeded_client.get("/api/deposits/page", params={"limit": 1, "offset": offset}, headers=headers)
        assert response.status_code == 200, response.text
        page = response.json()
        scoped = seeded_client.get("/api/deposits/page", params={"pool_id": 1, "outstanding_only": True, "limit": 1, "offset": offset}, headers=headers).json()
        overview = seeded_client.get("/api/finance/overview", headers=headers).json()
        assert scoped["totals"]["matched_held"] == overview["deposit_held"] == "680.01"
        assert scoped["total"] == 2
        assert page["total"] == 2
        assert len(page["items"]) == (1 if offset < 2 else 0)
        aging = page["totals"].pop("aging")
        assert [(row["count"], row["held"]) for row in aging] == [(1, "180.01"), (0, "0.00"), (1, "500.00"), (0, "0.00")]
        assert page["totals"] == {"matched_held": None, "paid": "800.01", "held": "680.01", "returned": "100.00", "lost": "20.00"}

    aged = seeded_client.get("/api/deposits/page", params={"age": 2}, headers=headers).json()
    assert aged["total"] == 1
    assert aged["items"][0]["id"] == second.id
    assert aged["totals"]["matched_held"] == "500.00"


def test_remaining_never_negative():
    """退还 + 损失超过实收时剩余按 0 计。

    库里有 CHECK（`ck_deposits_released_amount_within_paid`）保证正常写路径不会出现
    这种行，这里直接构造输出模型，守住「即使历史数据/旁路写入异常也不显示负数」的兜底。
    """
    from datetime import datetime

    from app.finance.deposits.deposit_schemas import DepositOut

    row = DepositOut(
        id=1,
        pool_id=1,
        ledger_type="BUSINESS",
        paid_amount=Decimal("300.00"),
        returned_amount=Decimal("250.00"),
        lost_amount=Decimal("100.00"),
        status="PAID",
        paid_on=TODAY,
        created_at=datetime(2026, 10, 4, 9, 0),
        operator="pytest",
    )
    assert row.remaining_amount == Decimal("0.00")


def test_deposit_page_tracks_remaining_before_and_after_release_and_loss(seeded_client, seeded_db, headers):
    deposit = _deposit(seeded_db, "800.00")
    seeded_db.commit()
    assert _remaining(seeded_client, headers, deposit.id) == Decimal("800.00")

    return_deposit(seeded_db, deposit.id, amount=Decimal("300"), released_on=TODAY, actor="pytest")
    seeded_db.commit()
    assert _remaining(seeded_client, headers, deposit.id) == Decimal("500.00")
    lose_deposit(
        seeded_db, deposit.id, amount=Decimal("100"), lost_on=TODAY,
        category="OFFICE", reason="部分扣除", actor="pytest",
    )
    seeded_db.commit()

    stored = seeded_db.scalar(select(Deposit).where(Deposit.id == deposit.id))
    assert stored is not None
    assert (
        Decimal(stored.paid_amount) - Decimal(stored.returned_amount) - Decimal(stored.lost_amount)
        == Decimal("400.00")
    )
    assert _remaining(seeded_client, headers, deposit.id) == Decimal("400.00")

    def held_rows():
        response = seeded_client.get("/api/deposits/page", headers=headers, params={"outstanding_only": True, "by_amount": True})
        assert response.status_code == 200, response.text
        return {row["id"]: Decimal(row["held_as_of_today"]) for row in response.json()["items"]}

    today = date.today()
    for days, bucket in [(-1, "overdue"), (0, "today"), (1, "week"), (7, "week"), (8, None), (None, "missing")]:
        deposit.expected_release_on = today + timedelta(days=days) if days is not None else None
        seeded_db.commit()
        for due in ("overdue", "today", "week", "missing"):
            page = seeded_client.get("/api/deposits/page", headers=headers, params={
                "outstanding_only": True, "due": due, "by_due": True,
            }).json()
            assert Decimal(page["totals"]["matched_held"]) == (Decimal("400.00") if bucket == due else 0)
            assert (deposit.id in [row["id"] for row in page["items"]]) == (bucket == due)
    assert held_rows()[deposit.id] == Decimal("400.00")
    return_deposit(seeded_db, deposit.id, amount=Decimal("400"), released_on=TODAY, actor="pytest")
    seeded_db.commit()
    assert deposit.id not in held_rows()
