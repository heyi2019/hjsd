"""NUMBER-01 T03 / BAS-02-04：编号分配（分业务独立递增、不可复用、自动增位）。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import create_engine
from sqlalchemy import func, select
from sqlalchemy.orm import sessionmaker

from app.shared import numbering
from app.core.errors import AppError, ErrorCode, Validation
from app.shared.numbering import allocate_flow_no, allocate_number, ensure_sequence
from app.domain.enums import SequenceKey
from app.domain.foundation import DocumentSequence

# 本文件含自建临时探针库的并发用例（create_engine + connect），不依赖 v1_engine 夹具，
# db 标记无法派生，故在模块级声明。守卫 test_db_channel.py 会核对此声明与代码是否一致。
pytestmark = pytest.mark.db


def _preview(client, headers, key):
    response = client.get("/api/sequences", headers=headers)
    assert response.status_code == 200, response.text
    return next(item["next_number"] for item in response.json() if item["sequence_key"] == key.value)


def test_business_sequences_increment_independently(db):
    """HS0001 与 TH0001 允许并存（PRD §2.1.1）。"""
    for key, prefix in (
        (SequenceKey.ORDER_HS, "HS"),
        (SequenceKey.ORDER_TH, "TH"),
        (SequenceKey.ORDER_DG, "DG"),
    ):
        ensure_sequence(db, key, prefix, 4)
    db.commit()
    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS0001"
    assert allocate_number(db, SequenceKey.ORDER_TH) == "TH0001"
    assert allocate_number(db, SequenceKey.ORDER_DG) == "DG0001"
    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS0002"
    db.commit()
    ensure_sequence(db, "B6_SEQ_ALLOC", "BA", 4)
    assert allocate_number(db, "B6_SEQ_ALLOC") == "BA0001"
    assert allocate_number(db, "B6_SEQ_ALLOC") == "BA0002"


def test_number_is_not_reused_after_rollback(db):
    """事务失败允许产生号段空洞，但绝不可复用已发出的编号。"""
    ensure_sequence(db, SequenceKey.ORDER_HS, "HS", 4)
    db.commit()
    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS0001"
    db.rollback()

    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS0001"  # 空洞：HS0001 未被回收


def test_sequence_preview_matches_allocation_across_padding_boundaries(seeded_db, seeded_client, headers):
    cases = (
        (SequenceKey.ORDER_HS, "HS", 4, 9999, "HS10000"),
        (SequenceKey.ORDER_TH, "TH", 4, 9999, "TH10000"),
        (SequenceKey.ORDER_DG, "DG", 4, 9999, "DG10000"),
        (SequenceKey.COUNTERPARTY, "CP", 4, 9999, "CP10000"),
        (SequenceKey.LEAD, "REQ", 4, 9999, "REQ10000"),
        (SequenceKey.NOTIFICATION, "NTF", 4, 9999, "NTF10000"),
        (SequenceKey.CUSTOMER, "CUS", 4, 9999, "CUS10000"),
        (SequenceKey.CASHFLOW_OUT, "ZC", 5, 99999, "ZC100000"),
        (SequenceKey.CASHFLOW_IN, "SR", 5, 99999, "SR100000"),
        (SequenceKey.STOCK_NO, "KU_", 5, 99999, "KU_100000"),
    )
    for key, prefix, padding, current, _ in cases:
        sequence = ensure_sequence(seeded_db, key, prefix, padding)
        assert sequence.padding == padding, key
        sequence.current_value = current
    seeded_db.commit()

    response = seeded_client.get("/api/sequences", headers=headers)
    assert response.status_code == 200, response.text
    previews = {row["sequence_key"]: row["next_number"] for row in response.json()}
    for key, _, _, _, expected in cases:
        assert previews[key.value] == expected, key
        assert allocate_number(seeded_db, key) == expected, key


def test_notification_number_expands_for_single_and_batch_allocations(seeded_db, seeded_client, headers):
    sequence = ensure_sequence(seeded_db, SequenceKey.NOTIFICATION, "NTF", 4)
    sequence.current_value = 9998
    seeded_db.flush()
    assert numbering.allocate_numbers(seeded_db, SequenceKey.NOTIFICATION, 3) == [
        "NTF9999", "NTF10000", "NTF10001",
    ]
    response = seeded_client.get("/api/sequences", headers=headers)
    assert response.status_code == 200, response.text
    row = next(item for item in response.json() if item["sequence_key"] == "NOTIFICATION")
    assert "remaining" not in row and "near_exhaustion" not in row
    assert row["next_number"] == "NTF10002"
    assert allocate_number(seeded_db, SequenceKey.NOTIFICATION) == row["next_number"]


def test_sequence_grows_beyond_32bit_value(db):
    sequence = ensure_sequence(db, SequenceKey.ORDER_HS, "HS", 4)
    sequence.current_value = 2_147_483_647
    db.commit()
    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS2147483648"


def test_peek_does_not_consume(seeded_db, seeded_client, headers):
    db = seeded_db
    ensure_sequence(db, SequenceKey.COUNTERPARTY, "CP", 4)
    db.commit()
    assert _preview(seeded_client, headers, SequenceKey.COUNTERPARTY) == "CP0001"
    assert _preview(seeded_client, headers, SequenceKey.COUNTERPARTY) == "CP0001"
    assert allocate_number(db, SequenceKey.COUNTERPARTY) == "CP0001"


def test_allocate_unknown_sequence_is_rejected(db):
    with pytest.raises(AppError) as exc:
        allocate_number(db, "ORDER_UNKNOWN")
    assert exc.value.code == ErrorCode.VALIDATION_ERROR


def test_allocate_flow_no_rejects_invalid_direction(db):
    """资金流水号方向必须显式 IN/OUT（2026-11-29 收紧）：非法值不得静默编成收入号。"""
    with pytest.raises(Validation, match="方向必须为 IN 或 OUT"):
        allocate_flow_no(db, "")
    with pytest.raises(Validation, match="方向必须为 IN 或 OUT"):
        allocate_flow_no(db, "SIDEWAYS")


def test_concurrent_allocation_is_unique():
    """并发取号回归（2026-10-28 压测修复）：多会话全周期（取号→提交）编号绝不重复。

    旧实现「SELECT 读值 → Python +1 → UPDATE 绝对值写」在并发下会发出重复号，
    撞 orders.order_no 唯一约束产生 500（实测 10 并发建单 37/50 失败）。

    SQLite 已整体下线，本用例改为在独立的 PostgreSQL 临时探针库上验证：多连接并发
    取号，编号唯一且不重复。零触碰 dev/test/release/生产任何既有库。
    """
    import os
    import random
    from urllib.parse import urlparse

    from app.domain.base import Base
    from app.core.settings import get_settings
    from app.domain.foundation import DocumentSequence
    from app.domain.users import Team

    base = get_settings().alembic_url
    parsed = urlparse(base)
    db_name = f"heijin_num_probe_{os.getpid()}_{random.randint(0, 9_999_999)}"
    admin = create_engine(base, isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as conn:
            conn.exec_driver_sql(f'CREATE DATABASE "{db_name}"')
    finally:
        admin.dispose()

    target = base.replace(f"/{parsed.path.lstrip('/')}", f"/{db_name}")
    engine = create_engine(target)
    try:
        # 只建编号表，隔离且轻量
        Base.metadata.create_all(bind=engine, tables=[Team.__table__, DocumentSequence.__table__])

        bootstrap = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)()
        ensure_sequence(bootstrap, SequenceKey.ORDER_HS, "HS", 4)
        bootstrap.commit()
        bootstrap.close()

        def worker(_worker_id: int) -> list[str]:
            session = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)()
            try:
                numbers = [allocate_number(session, SequenceKey.ORDER_HS) for _ in range(3)]
                session.commit()
                return numbers
            finally:
                session.close()

        with ThreadPoolExecutor(max_workers=8) as pool:
            batches = list(pool.map(worker, range(8)))
    finally:
        engine.dispose()
        admin2 = create_engine(base, isolation_level="AUTOCOMMIT")
        try:
            with admin2.connect() as conn:
                conn.exec_driver_sql(f'DROP DATABASE "{db_name}" WITH (FORCE)')
        finally:
            admin2.dispose()

    numbers = [n for batch in batches for n in batch]
    assert len(numbers) == 24
    assert len(set(numbers)) == 24, f"并发取号出现重复: {sorted(numbers)}"
    assert set(numbers) == {f"HS{i:04d}" for i in range(1, 25)}


# 编号定义幂等与冲突处理


def test_ensure_sequence_conflict_keeps_existing_config(seeded_db):
    """预置同 key 行模拟并发已落库：走 ON CONFLICT 分支，不覆盖既有配置。"""
    existing = DocumentSequence(
        sequence_key="B6_SEQ_CONFLICT", prefix="EX", padding=6, current_value=7
    )
    seeded_db.add(existing)
    seeded_db.flush()
    got = numbering.ensure_sequence(seeded_db, "B6_SEQ_CONFLICT", "ZZ", padding=4)
    assert got.id == existing.id
    assert (got.prefix, got.padding, got.current_value) == ("EX", 6, 7)
    count = seeded_db.scalar(
        select(func.count())
        .select_from(DocumentSequence)
        .where(DocumentSequence.sequence_key == "B6_SEQ_CONFLICT")
    )
    assert count == 1
    first = numbering.ensure_sequence(seeded_db, "B6_SEQ_IDEM", "B6", padding=5)
    second = numbering.ensure_sequence(seeded_db, "B6_SEQ_IDEM", "B6", padding=5)
    assert second.id == first.id
    assert seeded_db.scalar(select(func.count()).select_from(DocumentSequence).where(DocumentSequence.sequence_key == "B6_SEQ_IDEM")) == 1



def test_ensure_sequence_raises_when_row_missing_after_insert(db, monkeypatch):
    """防御分支：ON CONFLICT 落行后回读仍为 None（约束/方言异常）时明确报错。"""
    monkeypatch.setattr(db, "scalar", lambda *a, **k: None)
    with pytest.raises(Validation, match="初始化失败"):
        ensure_sequence(db, SequenceKey.ORDER_HS, "HS", 4)


def test_performance_seed_reserves_notification_number(seeded_db):
    """巡检样本必须占用通知编号，双端登录后同步提醒不与样本重号。"""
    from scripts.performance_seed import seed_notification
    from app.domain.notifications import Notification

    seed_notification(seeded_db)
    seeded_db.flush()
    number = seeded_db.scalar(select(Notification.notification_no).where(Notification.message == "隔离样本"))
    assert number
    assert allocate_number(seeded_db, SequenceKey.NOTIFICATION) != number
