"""MASTER-01 T20 / 选项词典（option_sets）API：只读查询 + 管理端点 + 死枚举防改。"""

from __future__ import annotations


import pytest

pytestmark = pytest.mark.db



from app.domain.options import OptionSet
from app.domain.users import Team

from sqlalchemy import event, select


OPTION_SETS = "/api/option-sets"

def _put_options(client, url, *, json, headers):
    current = client.get(url, headers=headers)
    assert current.status_code == 200, current.text
    return client.put(url, json={**json, "expected_options": current.json()["options"] or []}, headers=headers)

@pytest.mark.parametrize("action", ["create", "update", "add_item", "delete"])
def test_option_set_writes_participate_in_caller_transaction(db, action):
    from app.core.security import CurrentUser
    from app.domain.foundation import AuditLog
    from app.settings.options.router import create_option_set, update_option_set, create_option_item, delete_option_set
    from app.settings.options.schemas import OptionSetCreate, OptionSetUpdate, OptionItemCreate

    code = f"TRANSACTION_{action.upper()}"
    actor = CurrentUser(id=1, username="admin", permissions=frozenset({"option-set.manage"}))
    if action != "create":
        db.add(OptionSet(code=code, label="原值", group="GENERAL", editable=True, options=[]))
        db.commit()
    commits = []
    def after_commit(_session):
        commits.append(True)
    event.listen(db, "after_commit", after_commit)
    try:
        if action == "create":
            create_option_set(OptionSetCreate(code=code, label="新值"), db, actor)
        elif action == "update":
            update_option_set(code, OptionSetUpdate(label="新值"), db, actor)
        elif action == "add_item":
            create_option_item(code, OptionItemCreate(label="新项"), db, actor)
        else:
            delete_option_set(code, db, actor)
        assert commits == []
        db.rollback()
        row = db.scalar(select(OptionSet).where(OptionSet.code == code))
        if action == "create":
            assert row is None
        else:
            assert row is not None and row.label == "原值" and row.options == []
        assert db.scalar(select(AuditLog).where(AuditLog.entity_id == code)) is None
    finally:
        event.remove(db, "after_commit", after_commit)

def test_concurrent_option_set_create_reports_duplicate(v1_engine):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from app.core.security import CurrentUser
    from uuid import uuid4
    from sqlalchemy.orm import Session
    from app.core.errors import Validation
    from app.domain.foundation import AuditLog
    from app.settings.options.router import create_option_set
    from app.settings.options.schemas import OptionSetCreate

    code = f"CONCURRENT_{uuid4().hex}"
    barrier = Barrier(2, timeout=10)
    def create(_):
        with Session(v1_engine) as session:
            def synchronize(_conn, _cursor, statement, _params, _context, _many):
                if statement.lstrip().upper().startswith("INSERT INTO OPTION_SETS"):
                    barrier.wait()
            event.listen(session.connection(), "before_cursor_execute", synchronize)
            try:
                create_option_set(OptionSetCreate(code=code, label="并发字典"), session, CurrentUser(id=1, username="admin", permissions=frozenset({"option-set.manage"})))
                session.commit()
                return "created"
            except Validation as exc:
                session.rollback()
                return exc.code

    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(create, range(2)))
        assert sorted(results) == ["DUPLICATE_CODE", "created"]
        with Session(v1_engine) as session:
            assert len(session.scalars(select(OptionSet).where(OptionSet.code == code)).all()) == 1
            assert len(session.scalars(select(AuditLog).where(AuditLog.entity_id == code)).all()) == 1
    finally:
        with Session(v1_engine) as session:
            session.query(AuditLog).filter(AuditLog.entity_id == code).delete()
            session.query(OptionSet).filter(OptionSet.code == code).delete()
            session.commit()

@pytest.mark.parametrize("archive_kind", ["option", "game"])
def test_concurrent_first_archive_preserves_both_entries(v1_engine, archive_kind):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from uuid import uuid4
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from app.shared.games.game_references import GAME_REFERENCE_ARCHIVE, archive_game_references
    from app.shared.options.option_archive import OPTION_ITEM_ARCHIVE, archive_option_items

    name = f"archive_race_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    engine = None
    try:
        with admin.connect() as conn:
            conn.exec_driver_sql(f'CREATE DATABASE "{name}"')
        engine = create_engine(v1_engine.url.set(database=name), pool_size=2)
        Team.__table__.create(engine)
        OptionSet.__table__.create(engine)
        barrier = Barrier(2, timeout=10)
        def write(index):
            with Session(engine) as session:
                def synchronize(_conn, _cursor, statement, _params, _context, _many):
                    if statement.lstrip().upper().startswith("INSERT INTO OPTION_SETS"):
                        barrier.wait()
                event.listen(session.connection(), "before_cursor_execute", synchronize)
                entry = {"value": f"game_{index}", "label": f"名称{index}"}
                if archive_kind == "option":
                    archive_option_items(session, "TEST", [entry], actor="pytest")
                else:
                    archive_game_references(session, [entry], actor="pytest")
                session.commit()
        with ThreadPoolExecutor(max_workers=2) as executor:
            list(executor.map(write, range(2)))
        with Session(engine) as session:
            code = OPTION_ITEM_ARCHIVE if archive_kind == "option" else GAME_REFERENCE_ARCHIVE
            row = session.scalar(select(OptionSet).where(OptionSet.code == code))
            assert {item["label"] for item in row.options} == {"名称0", "名称1"}
        def archive(session, index):
            entry = {"value": f"game_{index}", "label": f"名称{index}"}
            if archive_kind == "option":
                archive_option_items(session, "TEST", [entry], actor="pytest")
            else:
                archive_game_references(session, [entry], actor="pytest")
        with Session(engine, autoflush=False) as stale:
            stale_row = stale.scalar(select(OptionSet).where(OptionSet.code == code))
            with Session(engine) as other:
                archive(other, 2)
                other.commit()
            archive(stale, 3)
            archive(stale, 4)
            stale.commit()
            assert {item["label"] for item in stale_row.options} == {f"名称{i}" for i in range(5)}
    finally:
        if engine is not None:
            engine.dispose()
        with admin.connect() as conn:
            conn.exec_driver_sql(f'DROP DATABASE IF EXISTS "{name}"')
        admin.dispose()

@pytest.mark.parametrize("action", ["update", "add", "delete"])
def test_option_set_write_uses_current_locked_values(v1_engine, action):
    from app.core.security import CurrentUser
    from uuid import uuid4
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from app.domain.foundation import AuditLog
    from app.settings.options.router import create_option_item, delete_option_set, update_option_set
    from app.settings.options.schemas import OptionItemCreate, OptionSetUpdate
    from app.shared.options.option_archive import OPTION_ITEM_ARCHIVE

    name = f"option_stale_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    engine = None
    code = "STALE_TEST"
    try:
        with admin.connect() as connection:
            connection.exec_driver_sql(f'CREATE DATABASE "{name}"')
        engine = create_engine(v1_engine.url.set(database=name))
        Team.__table__.create(engine)
        OptionSet.__table__.create(engine)
        AuditLog.__table__.create(engine)
        with Session(engine) as session:
            session.add(OptionSet(code=code, label="原字典", group="GENERAL", editable=True,
                                  options=[{"value": "A", "label": "旧项"}]))
            session.commit()
        with Session(engine, autoflush=False) as stale:
            cached = stale.scalar(select(OptionSet).where(OptionSet.code == code))
            with Session(engine) as other:
                row = other.scalar(select(OptionSet).where(OptionSet.code == code))
                row.options = [*row.options, {"value": "B", "label": "新项"}]
                other.commit()
            assert len(cached.options) == 1
            actor = CurrentUser(id=1, username="admin", permissions=frozenset({"option-set.manage"}))
            if action == "update":
                result = update_option_set(code, OptionSetUpdate(label="新字典"), stale, actor)
                assert {item.label for item in result.options} == {"旧项", "新项"}
            elif action == "add":
                create_option_item(code, OptionItemCreate(label="有"), stale, actor)
            else:
                delete_option_set(code, stale, actor)
            stale.commit()
        with Session(engine) as session:
            if action == "delete":
                row = session.scalar(select(OptionSet).where(OptionSet.code == OPTION_ITEM_ARCHIVE))
                assert {item["label"] for item in row.options} == {"旧项", "新项"}
            else:
                row = session.scalar(select(OptionSet).where(OptionSet.code == code))
                assert {item["label"] for item in row.options} == ({"旧项", "新项", "有"} if action == "add" else {"旧项", "新项"})
    finally:
        if engine is not None:
            engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE IF EXISTS "{name}"')
        admin.dispose()
