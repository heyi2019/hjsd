"""PROFIT-01 分润两种录入口径的契约测试。

口径（2026-10-26 用户裁决「不止可以填比例，也可以填金额，两个都选填」）：

- **按人模式**（items 不带 allocation_type）：每行一个姓名（user_id，空=公司归属），
  比例与金额都选填、同一行只能填一个。
  - 2026 年 10 月及之后的订单：公司占固定比例，未分配部分归最后一名人员。
- **按动作模式**（items 都带 allocation_type）：入库、售出、运营和公司四项。
"""


from __future__ import annotations


from datetime import date


from decimal import Decimal


import pytest


from sqlalchemy import select


from app.business.inventory.account_create import create_account


from app.core.errors import Validation


from app.domain.enums import AuditAction


from app.domain.foundation import AuditLog


from app.domain.trade_models.order import Order


from app.business.orders.creation.create import create_order


from app.business.orders.event_processing.events import post_event


from app.business.profit_allocation import write as policy_allocations


from app.operations.reports.commission import commission_reconciliation


D = date(2026, 10, 17)


def _order_with_profit(seeded_db, *, buy: str = "1000", sell: str = "1500", sale_date: date = D) -> int:
    """造一单有已过账 BUY/SELL 的订单，利润 = sell - buy。"""
    account = create_account(
        seeded_db,
        game_account=f"alloc-{buy}-{sell}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type="HS",
        form_extra={"business_responsible_ids": [1]},
        trade_date=D,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal(buy),
        occurred_on=D, actor="pytest", pool_id=1,
    )
    post_event(
        seeded_db, order.id, event_type="SELL", amount=Decimal(sell),
        occurred_on=sale_date, actor="pytest", pool_id=1,
    )
    return order.id


def _latest_audit(seeded_db, entity_type: str, entity_id: str | int) -> AuditLog | None:
    return seeded_db.scalars(
        select(AuditLog)
        .where(AuditLog.entity_type == entity_type, AuditLog.entity_id == str(entity_id))
        .order_by(AuditLog.id.desc())
    ).first()


def test_person_allocation_locks_order_before_reading_profit(seeded_db):
    from sqlalchemy import event

    order_id = _order_with_profit(seeded_db)
    statements = []
    connection = seeded_db.connection()
    def capture(_connection, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)
    event.listen(connection, "before_cursor_execute", capture)
    try:
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "20"},
        ])
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    locked = [index for index, statement in enumerate(statements)
              if "FOR UPDATE" in statement.upper() and "orders" in statement.lower()]
    profit_reads = [index for index, statement in enumerate(statements)
                    if "cashflow" in statement.lower() and statement.lstrip().upper().startswith("SELECT")]
    assert locked and profit_reads and locked[0] < profit_reads[0]


def test_person_mode_allows_same_user_in_two_roles(seeded_db):
    """同一人可担任多个角色（对齐 DB 唯一约束 uq_order_profit_alloc），但同角色不可重复。"""
    order_id = _order_with_profit(seeded_db)

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"user_id": 1, "role": "SALES", "allocation_rate": "30"},
            {"user_id": 1, "role": "SERVICE", "allocation_rate": "30"},
        ],
    )

    assert [row["role"] for row in rows if row["user_id"] is not None] == ["SALES", "SERVICE"]

    with pytest.raises(Validation, match="同一角色下不可重复分润"):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[
                {"user_id": 1, "role": "SALES", "allocation_rate": "30"},
                {"user_id": 1, "role": "SALES", "allocation_rate": "30"},
            ],
        )


def test_person_mode_assigns_one_name_the_remaining_personnel_rate(seeded_db):
    """按人模式可只有一名人员，公司比例不被覆盖。"""
    order_id = _order_with_profit(seeded_db)

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}],
    )

    assert len(rows) == 2
    assert rows[1]["allocation_rate"] == "40.00"
    assert rows[0]["allocation_rate"] == "60.00"
    assert rows[0]["allocation_amount"] == "0.00"
    assert sum(Decimal(row["allocation_rate"]) for row in rows) == Decimal("100.00")
    assert all("total_rate" not in row and "total_amount" not in row for row in rows)


def test_person_amount_allocation_and_audit(seeded_db):
    """按金额分润：金额落库，比例保持 0，合计校验改为金额口径。"""
    order_id = _order_with_profit(seeded_db)

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"user_id": 1, "role": "OWNER", "allocation_amount": "120"},
            {"user_id": 2, "role": "OWNER", "allocation_amount": "180"},
        ],
    )

    assert [row["allocation_amount"] for row in rows if row["user_id"] is not None] == ["120.00", "180.00"]
    assert all(row["allocation_rate"] == "0.00" for row in rows if row["user_id"] is not None)
    assert sum(Decimal(row["allocation_amount"]) for row in rows) == Decimal("300.00")

    order = seeded_db.get(Order, order_id)
    entry = _latest_audit(seeded_db, "order", order.order_no)
    assert entry is not None
    assert entry.action == AuditAction.PROFIT_ALLOCATION_SET.value


def test_mixed_fixed_and_percentage_shares_keep_profit_base(seeded_db):
    order_id = _order_with_profit(seeded_db, buy="1000", sell="1500")
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_amount": "100"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "40"},
    ])
    report = commission_reconciliation(seeded_db)
    group = next(group for group in report["order_groups"] if group["order_id"] == order_id)
    assert group["profit_base"] == Decimal("500.00")
    small_order = _order_with_profit(seeded_db, buy="100", sell="100.05")
    policy_allocations.set_allocations(seeded_db, small_order, items=[
        {"user_id": 1, "role": "OWNER", "allocation_amount": "0.01"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "10"},
    ])
    small_group = next(group for group in commission_reconciliation(seeded_db)["order_groups"] if group["order_id"] == small_order)
    assert small_group["profit_base"] == Decimal("0.05")


def test_person_mode_amount_requires_positive_profit(seeded_db):
    """没有过账事件的订单没有利润，按金额分润应显式报错而不是记账 0。"""
    order = create_order(
        seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=D, actor="pytest"
    )

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "100"}]
        )


@pytest.mark.parametrize(
    "items",
    [
        pytest.param(
            [{'user_id': 1, 'role': 'OWNER', 'allocation_rate': '50'},
             {'user_id': 1, 'role': 'OWNER', 'allocation_rate': '50'}],
            id="person-mode-rejects-duplicate-people",
        ),
        pytest.param(
            [{'user_id': 1, 'role': 'OWNER', 'allocation_rate': '60'},
             {'user_id': 2, 'role': 'OWNER', 'allocation_rate': '30'}],
            id="person-mode-rejects-rate-above-available-personnel-share",
        ),
        pytest.param(
            [{'user_id': 1,
              'role': 'OWNER',
              'allocation_rate': '10',
              'allocation_amount': '100'}],
            id="person-mode-rejects-rate-and-amount-on-the-same-row",
        ),
    ],
)
def test_person_mode_rejects_invalid_shares(seeded_db, items):
    order_id = _order_with_profit(seeded_db)

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=items,
        )


def test_person_mode_company_row_has_no_user(seeded_db):
    """姓名可为空表示公司归属，但最多一行。"""
    order_id = _order_with_profit(seeded_db)

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"user_id": 1, "role": "OWNER", "allocation_rate": "60"},
            {"user_id": None, "role": "OWNER", "allocation_rate": "40"},
        ],
    )

    assert [row["user_id"] for row in rows] == [1, None]


def test_person_mode_allows_negative_amount_on_loss_order(seeded_db):
    """亏损单（利润 -500）人员分担剩余 -250，公司承担 -250。"""
    order_id = _order_with_profit(seeded_db, buy="1500", sell="1000")

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "-200"}],
    )

    assert [row["allocation_amount"] for row in rows if row["user_id"] is not None] == ["-250.00"]
    assert all(row["allocation_rate"] == "0.00" for row in rows if row["user_id"] is not None)

    report = commission_reconciliation(seeded_db)
    entries = [row for group in report["order_groups"] for row in group["orders"]]
    assert {row["user_id"]: row["profit_base"] for row in entries} == {1: Decimal("-250.00"), None: Decimal("-250.00")}


@pytest.mark.parametrize(
    "buy, sell, wrong_sign, excess, offsets, fixed",
    [
        pytest.param("1000", "1500", "-300", "600", ("-100", "-600"), "400", id="profit"),
        pytest.param("1500", "1000", "300", "-600", ("100", "600"), "-400", id="loss"),
    ],
)
def test_person_mode_rejects_invalid_fixed_share(seeded_db, buy, sell, wrong_sign, excess, offsets, fixed):
    order_id = _order_with_profit(seeded_db, buy=buy, sell=sell)
    for amount in (wrong_sign, excess):
        with pytest.raises(Validation):
            policy_allocations.set_allocations(
                seeded_db, order_id,
                items=[{"user_id": 1, "role": "OWNER", "allocation_amount": amount}],
            )

    # 不允许用反向金额抵消超额分配，或用比例掩盖固定金额超限。
    for offset, company_rate in zip(offsets, ("0", "100"), strict=True):
        with pytest.raises(Validation):
            policy_allocations.set_allocations(seeded_db, order_id, items=[
                {"user_id": 1, "role": "OWNER", "allocation_amount": excess},
                {"user_id": 2, "role": "OWNER", "allocation_amount": offset},
                {"user_id": None, "role": "OWNER", "allocation_rate": company_rate},
            ])
    with pytest.raises(Validation):
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"user_id": 1, "role": "OWNER", "allocation_amount": fixed},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "80"},
        ])
