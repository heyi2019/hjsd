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


def test_allocate_increments_within_sequence(db):
    ensure_sequence(db, SequenceKey.ORDER_HS, "HS", 4)
    ensure_sequence(db, SequenceKey.ORDER_TH, "TH", 4)
    db.commit()

    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS0001"
    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS0002"
    assert allocate_number(db, SequenceKey.ORDER_TH) == "TH0001"
    db.commit()


def test_business_sequences_are_independent(db):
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


def test_number_is_not_reused_after_rollback(db):
    """事务失败允许产生号段空洞，但绝不可复用已发出的编号。"""
    ensure_sequence(db, SequenceKey.ORDER_HS, "HS", 4)
    db.commit()
    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS0001"
    db.rollback()

    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS0001"  # 空洞：HS0001 未被回收


def test_sequence_automatically_expands_beyond_padding(seeded_db, seeded_client, headers):
    db = seeded_db
    sequence = ensure_sequence(db, SequenceKey.CUSTOMER, "CUS", 4)
    sequence.current_value = 9999
    db.commit()
    assert _preview(seeded_client, headers, SequenceKey.CUSTOMER) == "CUS10000"
    assert allocate_number(db, SequenceKey.CUSTOMER) == "CUS10000"


def test_notification_number_cap_applies_to_single_and_batch_allocations(seeded_db, seeded_client, headers):
    db = seeded_db
    sequence = ensure_sequence(db, SequenceKey.NOTIFICATION, "NTF", 4)
    sequence.current_value = 9998
    db.commit()
    with pytest.raises(Validation, match="通知编号已用尽"):
        numbering.allocate_numbers(db, SequenceKey.NOTIFICATION, 2)
    db.refresh(sequence)
    assert sequence.current_value == 9998
    assert allocate_number(db, SequenceKey.NOTIFICATION) == "NTF9999"
    assert _preview(seeded_client, headers, SequenceKey.NOTIFICATION) == "已用尽"
    with pytest.raises(Validation, match="通知编号已用尽"):
        allocate_number(db, SequenceKey.NOTIFICATION)
    with pytest.raises(Validation, match="通知编号已用尽"):
        numbering.allocate_numbers(db, SequenceKey.NOTIFICATION, 1)
    ensure_sequence(db, SequenceKey.ORDER_HS, "HS", 4)
    assert allocate_number(db, SequenceKey.ORDER_HS) == "HS0001"


def test_sequence_api_reports_notification_capacity(seeded_db, seeded_client, headers):
    sequence = seeded_db.scalar(select(DocumentSequence).where(DocumentSequence.sequence_key == SequenceKey.NOTIFICATION.value))
    sequence.current_value = 9900
    seeded_db.flush()
    response = seeded_client.get("/api/sequences", headers=headers)
    assert response.status_code == 200, response.text
    row = next(item for item in response.json() if item["sequence_key"] == "NOTIFICATION")
    assert row["remaining"] == 99
    assert row["near_exhaustion"] is True


def test_five_digit_sequence_allocates_past_9999(db):
    """5 位序列（ZC/SR/KU_）分配层能越过 9999 直到 99999（预览层不再提前误报满）。"""
    ensure_sequence(db, SequenceKey.CASHFLOW_OUT, "ZC", 5)
    db.commit()
    sequence = ensure_sequence(db, SequenceKey.CASHFLOW_OUT, "ZC", 5)
    sequence.current_value = 9999  # DB CHECK 上限 999999，合法
    db.commit()

    assert allocate_number(db, SequenceKey.CASHFLOW_OUT) == "ZC10000"
    db.commit()


def test_five_digit_sequence_expands_past_99999(seeded_db, seeded_client, headers):
    db = seeded_db
    sequence = ensure_sequence(db, SequenceKey.CASHFLOW_IN, "SR", 5)
    sequence.current_value = 99999
    db.commit()
    assert _preview(seeded_client, headers, SequenceKey.CASHFLOW_IN) == "SR100000"
    assert allocate_number(db, SequenceKey.CASHFLOW_IN) == "SR100000"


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
        Base.metadata.create_all(bind=engine, tables=[DocumentSequence.__table__])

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

def test_ensure_sequence_idempotent_single_row(seeded_db):
    first = numbering.ensure_sequence(seeded_db, "B6_SEQ_IDEM", "B6", padding=5)
    second = numbering.ensure_sequence(seeded_db, "B6_SEQ_IDEM", "B6", padding=5)
    assert second.id == first.id
    count = seeded_db.scalar(
        select(func.count())
        .select_from(DocumentSequence)
        .where(DocumentSequence.sequence_key == "B6_SEQ_IDEM")
    )
    assert count == 1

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

def test_allocate_number_after_ensure_sequence(seeded_db):
    numbering.ensure_sequence(seeded_db, "B6_SEQ_ALLOC", "BA", padding=4)
    assert numbering.allocate_number(seeded_db, "B6_SEQ_ALLOC") == "BA0001"
    assert numbering.allocate_number(seeded_db, "B6_SEQ_ALLOC") == "BA0002"


def test_ensure_sequence_raises_when_row_missing_after_insert(db, monkeypatch):
    """防御分支：ON CONFLICT 落行后回读仍为 None（约束/方言异常）时明确报错。"""
    monkeypatch.setattr(db, "scalar", lambda *a, **k: None)
    with pytest.raises(Validation, match="初始化失败"):
        ensure_sequence(db, SequenceKey.ORDER_HS, "HS", 4)
