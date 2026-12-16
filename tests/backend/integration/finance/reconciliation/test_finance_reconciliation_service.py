"""RECON-01 日对账判重键与对账服务契约。"""

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select
from integration.shared.deposit_test_data import deposit_counterparty

from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser
from app.domain.foundation import AuditLog, Pool
from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation
from app.finance.overview.balances import pool_balance
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.deposits.lifecycle import lose_deposit, return_deposit
from app.finance.deposits.writes import create_deposit
from app.finance.reconciliation.queries import list_reconciliations
from app.finance.reconciliation.create import create_reconciliation
from app.finance.reconciliation.resolve import _get_reconciliation, resolve_reconciliation


def _restricted_user() -> CurrentUser:
    return CurrentUser(
        id=999,
        username="restricted",
        roles=(),
        permissions=frozenset(),
        pool_ids=frozenset(),
        owner_scope="SELF",
    )


def _seed_recon(seeded_db):
    """在 pool_01 账户登记两笔收入，建立 50+20=70 的余额基线。"""
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None, "种子池 pool_01 缺失"
    for amount in (Decimal("50"), Decimal("20")):
        create_cashflow(
            seeded_db,
            pool_id=pool.id,
            occurred_on=date(2026, 10, 17),
            direction="IN",
            accounting_attribute="OPERATING_EXPENSE",
            category="OTHER",
            amount=amount,
            actor="pytest",
        )
    return pool


def test_reconciliation_preview_uses_selected_date_and_does_not_create_records(seeded_client, seeded_db, headers):
    from sqlalchemy import func
    from app.domain.trade_models.cashflow import BalanceSnapshot, Reconciliation

    pool = _seed_recon(seeded_db)
    seeded_db.commit()
    response = seeded_client.get('/api/reconciliations/preview', headers=headers, params={
        'pool_id': pool.id, 'reconciled_on': '2026-10-16',
    })
    assert response.status_code == 200, response.text
    assert Decimal(response.json()['system_balance']) == Decimal('0.00')
    response = seeded_client.get('/api/reconciliations/preview', headers=headers, params={
        'pool_id': pool.id, 'reconciled_on': '2026-10-17',
    })
    assert response.status_code == 200, response.text
    assert Decimal(response.json()['system_balance']) == Decimal('70.00')
    assert seeded_db.scalar(select(func.count()).select_from(Reconciliation)) == 0
    assert seeded_db.scalar(select(func.count()).select_from(BalanceSnapshot)) == 0
    assert seeded_client.get('/api/reconciliations/preview', headers=headers, params={
        'pool_id': 2147483647, 'reconciled_on': '2026-10-17',
    }).status_code == 404


def test_create_reconciliation_rejects_duplicate(seeded_db):
    pool = _seed_recon(seeded_db)
    create_reconciliation(
        seeded_db,
        pool_id=pool.id,
        reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("70"),
        actor="pytest",
    )
    with pytest.raises(Validation, match="同一资金池在同一日期只能对账一次"):
        create_reconciliation(
            seeded_db,
            pool_id=pool.id,
            reconciled_on=date(2026, 10, 17),
            statement_balance=Decimal("70"),
            actor="pytest",
        )


def test_create_reconciliation_rejects_non_iterable_unmatched(seeded_db):
    pool = _seed_recon(seeded_db)
    with pytest.raises(Validation, match="未达流水 ID 列表格式无效"):
        create_reconciliation(
            seeded_db,
            pool_id=pool.id,
            reconciled_on=date(2026, 10, 17),
            statement_balance=Decimal("70"),
            actor="pytest",
            unmatched_flow_ids=123,
        )


def test_create_reconciliation_rejects_duplicate_flow_ids(seeded_db):
    pool = _seed_recon(seeded_db)
    with pytest.raises(Validation, match="未达流水不能重复"):
        create_reconciliation(
            seeded_db,
            pool_id=pool.id,
            reconciled_on=date(2026, 10, 17),
            statement_balance=Decimal("70"),
            actor="pytest",
            unmatched_flow_ids=[1, 1],
        )


def test_create_reconciliation_rejects_missing_flow(seeded_db):
    pool = _seed_recon(seeded_db)
    with pytest.raises(Validation, match="未达流水不存在"):
        create_reconciliation(
            seeded_db,
            pool_id=pool.id,
            reconciled_on=date(2026, 10, 17),
            statement_balance=Decimal("70"),
            actor="pytest",
            unmatched_flow_ids=[999999],
        )


def test_create_reconciliation_rejects_flow_outside_pool(seeded_db):
    pool = _seed_recon(seeded_db)
    profit = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
    flow2 = create_cashflow(
        seeded_db,
        pool_id=profit.id,
        occurred_on=date(2026, 10, 17),
        direction="IN",
        accounting_attribute="OPERATING_EXPENSE",
        category="OTHER",
        amount=Decimal("5"),
        actor="pytest",
    )
    future = create_cashflow(
        seeded_db, pool_id=pool.id, occurred_on=date(2026, 10, 18), direction="IN",
        accounting_attribute="OTHER_INCOME", category="OTHER", amount=Decimal("10"), actor="pytest",
    )
    with pytest.raises(Validation, match="未达流水必须属于当前资金账户且不晚于对账日") as error:
        create_reconciliation(
            seeded_db,
            pool_id=pool.id,
            reconciled_on=date(2026, 10, 17),
            statement_balance=Decimal("70"),
            actor="pytest",
            unmatched_flow_ids=[flow2.id, future.id],
        )
    assert error.value.details["invalid"] == [flow2.id, future.id]


def test_create_reconciliation_with_difference_and_reason(seeded_db):
    pool = _seed_recon(seeded_db)
    item = create_reconciliation(
        seeded_db,
        pool_id=pool.id,
        reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("100"),
        actor="pytest",
        reason="差异说明",
    )
    assert item.difference == Decimal("30")
    assert item.status == "OPEN"
    assert item.reason == "差异说明"


def test_create_reconciliation_survives_decimal_balances(seeded_db):
    """PostgreSQL 定点金额下，小数余额对账按分精确计算。"""
    pool = _seed_recon(seeded_db)
    # 系统余额再加一笔 0.10 → 70.10（system_balance 带角分，最贴近真实流水）
    create_cashflow(
        seeded_db,
        pool_id=pool.id,
        occurred_on=date(2026, 10, 17),
        direction="IN",
        accounting_attribute="OPERATING_EXPENSE",
        category="OTHER",
        amount=Decimal("0.10"),
        actor="pytest",
    )
    # 系统余额和账面余额均含角分。
    item = create_reconciliation(
        seeded_db,
        pool_id=pool.id,
        reconciled_on=date(2026, 10, 18),
        statement_balance=Decimal("70.30"),
        actor="pytest",
        reason="银行手续费",
    )
    assert item.system_balance == Decimal("70.10")
    assert item.difference == Decimal("0.20")

    # 负差异。
    item2 = create_reconciliation(
        seeded_db,
        pool_id=pool.id,
        reconciled_on=date(2026, 10, 19),
        statement_balance=Decimal("70.00"),
        actor="pytest",
        reason="在途利息",
    )
    assert item2.difference == Decimal("-0.10")

    # 两余额相等且含角分。
    item3 = create_reconciliation(
        seeded_db,
        pool_id=pool.id,
        reconciled_on=date(2026, 10, 20),
        statement_balance=Decimal("70.10"),
        actor="pytest",
    )
    assert item3.difference == Decimal("0")


def test_create_reconciliation_rejects_user_not_visible(seeded_db):
    pool = _seed_recon(seeded_db)
    with pytest.raises(NotFound, match="资金账户不存在"):
        create_reconciliation(
            seeded_db,
            pool_id=pool.id,
            reconciled_on=date(2026, 10, 17),
            statement_balance=Decimal("0"),
            actor="pytest",
            user=_restricted_user(),
        )


def test_get_reconciliation_rejects_unknown(seeded_db):
    with pytest.raises(NotFound):
        _get_reconciliation(seeded_db, 999999)


def test_get_reconciliation_rejects_user_not_visible(seeded_db):
    pool = _seed_recon(seeded_db)
    item = create_reconciliation(
        seeded_db,
        pool_id=pool.id,
        reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("70"),
        actor="pytest",
    )
    with pytest.raises(NotFound):
        _get_reconciliation(seeded_db, item.id, user=_restricted_user())


def test_list_reconciliations_user_filter(seeded_db):
    pool = _seed_recon(seeded_db)
    item = create_reconciliation(
        seeded_db,
        pool_id=pool.id,
        reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("70"),
        actor="pytest",
    )
    user = _restricted_user()
    # pool_id 指定但用户不可见 → 空
    assert list_reconciliations(seeded_db, pool_id=pool.id, user=user, limit=10) == ([], 0)
    # 仅传 user（非 admin，pool_ids 空）→ 空
    assert list_reconciliations(seeded_db, user=user, limit=10) == ([], 0)
    # 无 user 正常返回含 item
    assert any(r.id == item.id for r in list_reconciliations(seeded_db, pool_id=pool.id, limit=10)[0])


def test_resolve_reconciliation_requires_open_and_reason(seeded_db):
    pool = _seed_recon(seeded_db)
    item = create_reconciliation(
        seeded_db,
        pool_id=pool.id,
        reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("69"),
        reason="核销测试",
        actor="pytest",
    )
    resolved = resolve_reconciliation(seeded_db, item.id, actor="pytest", reason="已处理")
    assert resolved.status == "RESOLVED"
    # 重复核销 → 已核销
    with pytest.raises(Validation, match="该对账记录已核销"):
        resolve_reconciliation(seeded_db, item.id, actor="pytest", reason="再次")


def test_create_reconciliation_rejects_difference_without_reason(seeded_db):
    pool = _seed_recon(seeded_db)
    # system=70 而 statement=100 → difference=30（!=0），且不传 reason；
    # 删除原 153 行冗余防御后，此行为改由 _text(required=difference!=0) 兜住。
    with pytest.raises(Validation, match="存在差异时必须填写差异原因"):
        create_reconciliation(
            seeded_db,
            pool_id=pool.id,
            reconciled_on=date(2026, 10, 17),
            statement_balance=Decimal("100"),
            actor="pytest",
        )


# ----------------------------------------------------------- 按资金池和日期判重


def test_create_reconciliation_rejects_retired_account_label_and_duplicate_date(seeded_client, seeded_db, headers):
    """旧请求字段不再接受；名称快照仍来自选中的资金账户。"""
    pool = _seed_recon(seeded_db)
    payload = {"pool_id": pool.id, "reconciled_on": "2026-10-17", "statement_balance": "70"}
    invalid = seeded_client.post("/api/reconciliations", headers=headers, json={**payload, "account_label": "旧名称"})
    assert invalid.status_code == 422, invalid.text
    created = seeded_client.post("/api/reconciliations", headers=headers, json=payload)
    assert created.status_code == 201, created.text
    assert created.json()["account_label"] == pool.name
    duplicate = seeded_client.post("/api/reconciliations", headers=headers, json=payload)
    assert duplicate.status_code == 422 and "同一资金池" in duplicate.text


def test_create_reconciliation_allows_same_pool_distinct_dates(seeded_db):
    """同一资金池可以在不同日期对账。"""
    pool = _seed_recon(seeded_db)
    a = create_reconciliation(
        seeded_db, pool_id=pool.id, reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("70"), actor="pytest",
    )
    b = create_reconciliation(
        seeded_db, pool_id=pool.id, reconciled_on=date(2026, 10, 18),
        statement_balance=Decimal("70"), actor="pytest",
    )
    assert a.id != b.id


def test_reconciliation_system_balance_excludes_deposit_loss(seeded_db):
    """押金损失重分类流水不被重复扣减：对账系统余额 == 总览现金余额。"""
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    create_cashflow(
        seeded_db, pool_id=pool.id, occurred_on=date(2026, 10, 17),
        direction="IN", accounting_attribute="OTHER_INCOME", category="OTHER",
        amount=Decimal("1000"), actor="pytest",
    )
    # 押金损失重分类流水：DEPOSIT + OUT + 非 HOLD，应被 business_cashflow_filter 排除
    create_cashflow(
        seeded_db, pool_id=pool.id, occurred_on=date(2026, 10, 17),
        direction="OUT", accounting_attribute="DEPOSIT", category="DEPOSIT_LOSS",
        amount=Decimal("300"), actor="pytest",
    )
    seeded_db.flush()
    overview_balance = pool_balance(seeded_db, pool.id)["cash_balance"]

    item = create_reconciliation(
        seeded_db, pool_id=pool.id, reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("1000"), actor="pytest",
    )

    assert item.system_balance == overview_balance == Decimal("1000.00")
    assert item.difference == Decimal("0.00")


def test_reconciliation_creates_balance_snapshot(seeded_db):
    """对账自动生成当日余额快照，balance 与 system_balance 同源。"""
    pool = _seed_recon(seeded_db)  # 两笔 IN = 70
    item = create_reconciliation(
        seeded_db, pool_id=pool.id, reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("70"), actor="pytest",
    )
    snapshot = seeded_db.scalar(
        select(BalanceSnapshot).where(
            BalanceSnapshot.pool_id == pool.id,
            BalanceSnapshot.snapshot_on == date(2026, 10, 17),
        )
    )
    assert snapshot is not None
    assert snapshot.balance == Decimal("70.00")
    assert snapshot.reconciliation_id == item.id
    assert snapshot.created_by == "pytest"


def test_balance_snapshot_idempotent_same_pool_date(seeded_db):
    """同池同日重复提交被拒绝，保留首次快照。"""
    pool = _seed_recon(seeded_db)
    first = create_reconciliation(
        seeded_db, pool_id=pool.id, reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("70"), actor="pytest",
    )
    with pytest.raises(Validation, match="同一资金池"):
        create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=date(2026, 10, 17),
                              statement_balance=Decimal("70"), actor="pytest")
    snapshots = seeded_db.scalars(
        select(BalanceSnapshot).where(BalanceSnapshot.pool_id == pool.id)
    ).all()
    assert len(snapshots) == 1
    assert snapshots[0].reconciliation_id == first.id


def test_balance_snapshot_excludes_deposit_loss(seeded_db, seeded_client, headers):
    """押金占用、退回和取消可以关联，损失既不改变余额也不能作为未达流水。"""
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    day = date(2026, 10, 17)
    create_cashflow(
        seeded_db, pool_id=pool.id, occurred_on=day,
        direction="IN", accounting_attribute="OTHER_INCOME", category="OTHER",
        amount=Decimal("1000"), actor="pytest",
    )
    deposit = create_deposit(
        seeded_db, pool_id=pool.id, amount=Decimal("100"), paid_on=day, ledger_type="STUDIO", actor="pytest", counterparty_id=deposit_counterparty(seeded_db),
    )
    return_deposit(seeded_db, deposit.id, amount=Decimal("10"), released_on=day, actor="pytest")
    loss = lose_deposit(
        seeded_db, deposit.id, amount=Decimal("20"), lost_on=day, category="平台扣费", reason="损失", actor="pytest",
    )
    cancelled = create_deposit(
        seeded_db, pool_id=pool.id, amount=Decimal("40"), paid_on=day, ledger_type="STUDIO", actor="pytest", counterparty_id=deposit_counterparty(seeded_db),
    )
    from integration.shared.historical_reversal import historical_deposit_cancel
    historical_deposit_cancel(seeded_db, cancelled, cancelled_on=day, actor="pytest")
    cash_ids = seeded_db.scalars(select(Cashflow.id).where(
        Cashflow.pool_id == pool.id, Cashflow.category.in_(["DEPOSIT_HOLD", "DEPOSIT_RELEASE", "DEPOSIT_CANCEL"]),
    ).order_by(Cashflow.id)).all()
    assert len(cash_ids) == 4

    data = {"pool_id": pool.id, "reconciled_on": day.isoformat(), "statement_balance": "900", "reason": "银行未达"}
    audit_query = select(AuditLog).where(AuditLog.action == "RECONCILIATION_CREATE")
    response = seeded_client.post("/api/reconciliations", headers=headers, json={
        **data, "unmatched_flow_ids": [*cash_ids, loss.id],
    })
    assert response.status_code == 422, response.text
    assert response.json()["details"] == {"field": "unmatched_flow_ids", "invalid": [loss.id]}
    assert seeded_db.scalar(select(Reconciliation.id)) is None
    assert seeded_db.scalar(select(BalanceSnapshot.id)) is None
    assert seeded_db.scalar(audit_query) is None

    response = seeded_client.post("/api/reconciliations", headers=headers, json={**data, "unmatched_flow_ids": cash_ids})
    assert response.status_code == 201, response.text
    assert response.json()["unmatched_flow_ids"] == cash_ids
    assert Decimal(response.json()["system_balance"]) == Decimal("910.00")
    assert seeded_db.scalar(select(BalanceSnapshot.balance)) == Decimal("910.00")
    assert seeded_db.scalar(audit_query).after_json["unmatched_flow_ids"] == cash_ids


def test_balance_snapshot_scope_filters_account_and_orders_by_date(seeded_db):
    from app.finance.reconciliation.queries import list_balance_snapshots

    for pool_id, day in ((1, 15), (2, 16), (1, 17)):
        create_reconciliation(seeded_db, pool_id=pool_id, reconciled_on=date(2026, 10, day),
                              statement_balance=Decimal("0"), actor="pytest")
    user = CurrentUser(id=42, username="scoped", roles=(), permissions=frozenset(),
                       pool_ids=frozenset({1}), owner_scope="SELF")
    rows = list_balance_snapshots(seeded_db, user=user)
    assert [(row.pool_id, row.snapshot_on.day) for row in rows] == [(1, 17), (1, 15)]
    assert list_balance_snapshots(seeded_db, user=user, pool_id=2) == []
    assert list_balance_snapshots(seeded_db, user=_restricted_user()) == []
    assert len(list_balance_snapshots(seeded_db, pool_id=2)) == 1


def test_reconciliation_module_creates_snapshot(seeded_db):
    item = create_reconciliation(
        seeded_db,
        pool_id=1,
        reconciled_on=date(2026, 10, 17),
        statement_balance=Decimal("0"),
        actor="pytest",
    )

    assert item.pool_id == 1
    assert item.difference == Decimal("0.00")
    assert item.status == "RESOLVED"
