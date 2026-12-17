"""INVENTORY-01 建单判重：同一游戏账号 + 游戏类型不得重复进入库存。

判重口径由后端统一承担（原前端 CreateBusinessModal 的弹窗判重已删除）：
未售出直接拒绝，已售出需显式 ``confirm_repurchase`` 确认，``VOID`` 不参与。
"""
from __future__ import annotations

from datetime import date

import pytest

pytestmark = pytest.mark.db

from app.core.errors import ErrorCode, Validation
from app.domain.trade_models.account import Account
from app.business.shared.cancellation.cancellation_model import cancel_order
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

D = date(2026, 11, 1)


def _snapshot(game_account: str, game_type: str = "王者荣耀") -> dict[str, str]:
    return {"game_account": game_account, "game_type": game_type}


def _create(session, game_account: str, order_type: str = "HS", **kwargs):
    return create_order(
        session,
        order_type=order_type,
        trade_date=D,
        actor="pytest",
        account_snapshot=_snapshot(game_account),
        **kwargs,
    )


def _sell(session, order) -> None:
    """售出前必须先有采购入库记录，否则事件规则会拦下。"""
    post_event(
        session, order.id, pool_id=1, event_type="BUY", amount="100",
        occurred_on=D, actor="pytest",
    )
    post_event(
        session, order.id, pool_id=1, event_type="SELL", amount="150",
        occurred_on=D, actor="pytest",
    )


def test_unsold_duplicate_is_rejected(seeded_db):
    """已有未售出账号时直接拒绝，避免同一账号重复入库。"""
    _create(seeded_db, "dup-unsold")

    with pytest.raises(Validation) as excinfo:
        _create(seeded_db, "dup-unsold")

    assert excinfo.value.code == ErrorCode.INVENTORY_ACCOUNT_IN_STOCK
    assert excinfo.value.details["game_account"] == "dup-unsold"
    assert excinfo.value.details["account_ids"]


def test_missing_game_type_cannot_bypass_duplicate_guard(seeded_db):
    """缺少游戏类型时也不能绕过同账号未售库存判重。"""
    _create(seeded_db, "dup-missing-game-type")

    with pytest.raises(Validation) as excinfo:
        create_order(
            seeded_db,
            order_type="HS",
            trade_date=D,
            actor="pytest",
            account_snapshot={"game_account": "dup-missing-game-type"},
        )

    assert excinfo.value.code == ErrorCode.INVENTORY_ACCOUNT_IN_STOCK


def test_sold_duplicate_requires_confirmation(seeded_db):
    """仅有已售出记录时要求确认复购回流，不直接拒绝。"""
    order = _create(seeded_db, "dup-sold")
    _sell(seeded_db, order)

    with pytest.raises(Validation) as excinfo:
        _create(seeded_db, "dup-sold")

    assert excinfo.value.code == ErrorCode.REPURCHASE_CONFIRM_REQUIRED
    assert excinfo.value.details["stock_nos"]


def test_confirmed_repurchase_is_allowed(seeded_db):
    """显式确认后放行，形成新的库存账号。"""
    order = _create(seeded_db, "dup-repurchase")
    _sell(seeded_db, order)

    rebought = _create(seeded_db, "dup-repurchase", confirm_repurchase=True)

    assert rebought.id != order.id
    assert rebought.account_id != order.account_id


def test_voided_account_does_not_block(seeded_db):
    """已取消（VOID）的账号不参与判重，同账号可立即重新建单。"""
    order = _create(seeded_db, "dup-voided")
    cancel_order(seeded_db, order.id, actor="pytest", reason="客户撤单")

    reborn = _create(seeded_db, "dup-voided")

    assert reborn.account_id != order.account_id


def test_different_game_type_is_not_a_duplicate(seeded_db):
    """判重按「游戏账号 + 游戏类型」双键，不同游戏类型不算重复。"""
    _create(seeded_db, "dup-cross-game")

    other = create_order(
        seeded_db,
        order_type="HS",
        trade_date=D,
        actor="pytest",
        account_snapshot=_snapshot("dup-cross-game", game_type="和平精英"),
    )

    assert seeded_db.get(Account, other.account_id).game_type == "和平精英"


def test_ten_concurrent_orders_for_same_account_create_one_inventory(v1_engine):
    """并发判重必须在库存提交后重新检查，不能产生多个未售库存。"""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from uuid import uuid4

    from sqlalchemy import create_engine, func, select
    from sqlalchemy.orm import sessionmaker
    from app.domain.base import Base
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.seeds import seed_foundation

    name = f"heijin_order_duplicate_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    engine = None
    try:
        with admin.connect() as connection:
            connection.exec_driver_sql(f'CREATE DATABASE "{name}"')
        engine = create_engine(v1_engine.url.set(database=name), pool_size=10)
        Base.metadata.create_all(engine)
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.commit()
        barrier = Barrier(10, timeout=30)

        def worker(index):
            with factory() as session:
                barrier.wait()
                try:
                    _create(session, "concurrent-shared")
                    session.commit()
                    return "success"
                except Validation as exc:
                    session.rollback()
                    return exc.code

        with ThreadPoolExecutor(max_workers=10) as executor:
            results = list(executor.map(worker, range(10)))
        assert results.count("success") == 1
        assert results.count(ErrorCode.INVENTORY_ACCOUNT_IN_STOCK) == 9
        with factory() as session:
            assert session.scalar(select(func.count()).select_from(Account).where(Account.game_account == "concurrent-shared")) == 1
            assert session.scalar(select(func.count()).select_from(Order)) == 1
    finally:
        if engine is not None:
            engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        admin.dispose()


def test_unsold_account_without_game_blocks_later_typed_order(seeded_db):
    create_order(seeded_db, order_type="HS", trade_date=D, actor="pytest", account_snapshot={"game_account": "legacy-stock"})
    with pytest.raises(Validation) as blocked:
        _create(seeded_db, "legacy-stock", confirm_repurchase=True)
    assert blocked.value.code == ErrorCode.INVENTORY_ACCOUNT_IN_STOCK


def test_inventory_edit_and_return_recheck_active_identity(seeded_db):
    from app.business.inventory.profile import update_account_profile
    from app.business.shared.cancellation.cancellation_model import apply_installment_cancellation_account_effect

    sold = _create(seeded_db, "dup-return")
    _sell(seeded_db, sold)
    _create(seeded_db, "dup-return", confirm_repurchase=True)
    other = _create(seeded_db, "edit-other")
    with pytest.raises(Validation) as edit:
        update_account_profile(seeded_db, other.account_id, actor="pytest", game_account="dup-return")
    assert edit.value.code == ErrorCode.INVENTORY_ACCOUNT_IN_STOCK
    with pytest.raises(Validation) as returned:
        apply_installment_cancellation_account_effect(seeded_db, sold, actor="pytest")
    assert returned.value.code == ErrorCode.INVENTORY_ACCOUNT_IN_STOCK


def test_import_typed_stock_detects_untyped_existing_inventory(seeded_db):
    from app.business.orders.importing.preview.inventory import validate_inventory_duplicates

    create_order(seeded_db, order_type="HS", trade_date=D, actor="pytest",
                 account_snapshot={"game_account": "import-blank-game"})
    row = {"action": "inventory", "order_no": "HS0001", "errors": []}
    validate_inventory_duplicates(seeded_db, [row], [
        {"游戏账号/产品": "import-blank-game", "游戏/产品类型": "王者荣耀"},
    ], lambda name, _channel: (name, None))
    assert row["action"] == "error"
    assert row["errors"]
