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
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

D = date(2026, 11, 1)


def _snapshot(game_account: str, game_type: str = "王者荣耀") -> dict[str, str]:
    return {"game_account": game_account, "game_type": game_type}


def _create(session, game_account: str, order_type: str = "HS", **kwargs):
    return create_order(
        session,
        order_type=order_type,
        form_extra={"business_responsible_ids": [1]},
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


def test_missing_game_type_cannot_bypass_duplicate_guard(seeded_db):
    """缺少游戏类型时也不能绕过同账号未售库存判重。"""
    _create(seeded_db, "dup-missing-game-type")

    with pytest.raises(Validation) as excinfo:
        create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="HS",
            trade_date=D,
            actor="pytest",
            account_snapshot={"game_account": "dup-missing-game-type"},
        )

    assert excinfo.value.code == ErrorCode.INVENTORY_ACCOUNT_IN_STOCK


def test_different_game_type_is_not_a_duplicate(seeded_db):
    """判重按「游戏账号 + 游戏类型」双键，不同游戏类型不算重复。"""
    _create(seeded_db, "dup-cross-game")

    other = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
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
            from app.domain.users import User
            session.add(User(id=1, username="pytest", display_name="测试", password_hash="test", role="ADMIN"))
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
    create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=D, actor="pytest", account_snapshot={"game_account": "legacy-stock"})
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

    create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=D, actor="pytest",
                 account_snapshot={"game_account": "import-blank-game"})
    row = {"action": "inventory", "order_no": "HS0001", "errors": []}
    validate_inventory_duplicates(seeded_db, [row], [
        {"游戏账号/产品": "import-blank-game", "游戏/产品类型": "王者荣耀"},
    ], lambda name, _channel: (name, None))
    assert row["action"] == "error"
    assert row["errors"]


def test_repurchase_requires_boolean_confirmation(seeded_client, seeded_db, headers):
    """历史账号复购必须显式提交布尔确认，文本和数字不能代替确认。"""
    from uuid import uuid4

    game_account = "confirmed-repurchase"
    _sell(seeded_db, _create(seeded_db, game_account))
    seeded_db.commit()
    payload = {"form_extra": {"business_responsible_ids": [1]}, "order_type": "HS", "trade_date": D.isoformat(), "account_snapshot": _snapshot(game_account)}
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    for value in ("yes", "true", 1):
        response = seeded_client.post("/api/orders", json={**payload, "confirm_repurchase": value}, headers=auth)
        assert response.status_code == 422, response.text
    blocked = seeded_client.post("/api/orders", json=payload, headers=auth)
    assert blocked.json()["code"] == ErrorCode.REPURCHASE_CONFIRM_REQUIRED
    # seeded_client 共用会话，手动模拟 get_db 在未确认请求失败后的事务回滚。
    seeded_db.rollback()
    saved = seeded_client.post("/api/orders", json={**payload, "confirm_repurchase": True}, headers=auth)
    assert saved.status_code == 201, saved.text
    replay = seeded_client.post("/api/orders", json={**payload, "confirm_repurchase": True}, headers=auth)
    assert replay.status_code == 201 and replay.json()["id"] == saved.json()["id"]
