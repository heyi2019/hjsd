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
        owner_id=1,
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
    assert rows[0]["total_rate"] == "100.00"


def test_person_mode_rejects_rate_above_available_personnel_share(seeded_db):
    order_id = _order_with_profit(seeded_db)

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[
                {"user_id": 1, "role": "OWNER", "allocation_rate": "60"},
                {"user_id": 2, "role": "OWNER", "allocation_rate": "30"},
            ],
        )


def test_person_mode_accepts_amount_only(seeded_db):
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
    assert rows[0]["total_amount"] == "300.00"


def test_person_mode_rejects_rate_and_amount_on_the_same_row(seeded_db):
    order_id = _order_with_profit(seeded_db)

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "10", "allocation_amount": "100"}],
        )


def test_person_mode_amount_cannot_exceed_order_profit(seeded_db):
    """利润 500，填 600 必须拒绝——金额模式不能凭空超出可分利润。"""
    order_id = _order_with_profit(seeded_db, buy="1000", sell="1500")

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "600"}],
        )
    for negative_amount in ("-100", "-600"):
        with pytest.raises(Validation):
            policy_allocations.set_allocations(seeded_db, order_id, items=[
                {"user_id": 1, "role": "OWNER", "allocation_amount": "600"},
                {"user_id": 2, "role": "OWNER", "allocation_amount": negative_amount},
                {"user_id": None, "role": "OWNER", "allocation_rate": "100" if negative_amount == "-600" else "0"},
            ])
    with pytest.raises(Validation):
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"user_id": 1, "role": "OWNER", "allocation_amount": "400"},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "80"},
        ])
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
        seeded_db, order_type="HS", owner_id=1, trade_date=D, actor="pytest"
    )

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "100"}]
        )


def test_person_mode_rejects_duplicate_people(seeded_db):
    order_id = _order_with_profit(seeded_db)

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[
                {"user_id": 1, "role": "OWNER", "allocation_rate": "50"},
                {"user_id": 1, "role": "OWNER", "allocation_rate": "50"},
            ],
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


def test_person_allocation_writes_dedicated_audit_action(seeded_db):
    """分润审计单独成动作：不再混进 EXCEPTION_APPROVE（否则审计页按异常审批筛会串味）。"""
    order_id = _order_with_profit(seeded_db)

    policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}],
    )

    order = seeded_db.get(Order, order_id)
    assert order is not None
    entry = _latest_audit(seeded_db, "order", order.order_no)
    assert entry is not None
    assert entry.action == AuditAction.PROFIT_ALLOCATION_SET.value
    assert entry.action != AuditAction.EXCEPTION_APPROVE.value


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


def test_person_mode_rejects_positive_amount_on_loss_order(seeded_db):
    """亏损单填正数等于把亏损记成收益，必须拒绝。"""
    order_id = _order_with_profit(seeded_db, buy="1500", sell="1000")

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "300"}],
        )
    for positive_amount in ("100", "600"):
        with pytest.raises(Validation):
            policy_allocations.set_allocations(seeded_db, order_id, items=[
                {"user_id": 1, "role": "OWNER", "allocation_amount": "-600"},
                {"user_id": 2, "role": "OWNER", "allocation_amount": positive_amount},
                {"user_id": None, "role": "OWNER", "allocation_rate": "100" if positive_amount == "600" else "0"},
            ])
    with pytest.raises(Validation):
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"user_id": 1, "role": "OWNER", "allocation_amount": "-400"},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "80"},
        ])


def test_person_mode_rejects_over_shared_loss(seeded_db):
    """亏损 -500，合计 -600 属于超额分担，必须拒绝（按绝对值比较）。"""
    order_id = _order_with_profit(seeded_db, buy="1500", sell="1000")

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "-600"}],
        )


def test_person_mode_rejects_negative_amount_on_profit_order(seeded_db):
    """盈利单填负数同样是方向错误，必须拒绝。"""
    order_id = _order_with_profit(seeded_db, buy="1000", sell="1500")

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "-300"}],
        )
