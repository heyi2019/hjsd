"""MASTER-01 T20 / 选项词典（option_sets）API：只读查询 + 管理端点 + 死枚举防改。"""
from __future__ import annotations

import re
import pytest
pytestmark = pytest.mark.db

from _repo import REPO_ROOT
from app.settings.field_definitions.catalog_seed import seed_catalog
from app.domain.options import OptionSet
from sqlalchemy import event, select
from app.domain.trade_models.form_config import OrderFormField

OPTION_SETS = "/api/option-sets"


def test_description_can_be_cleared_and_changes_are_audited(seeded_client, seeded_db, headers):
    from app.domain.foundation import AuditLog

    url = f"{OPTION_SETS}/DESC_TEST"
    created = seeded_client.post(OPTION_SETS, json={"code": "DESC_TEST", "label": "字典", "description": "原说明"}, headers=headers)
    assert created.status_code == 201, created.text
    renamed = seeded_client.put(url, json={"label": "新名称"}, headers=headers)
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["description"] == "原说明"
    cleared = seeded_client.put(url, json={"description": None}, headers=headers)
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["description"] is None
    audits = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "option_set", AuditLog.entity_id == "DESC_TEST").order_by(AuditLog.id)).all()
    assert audits[0].after_json["description"] == "原说明"
    assert audits[-1].before_json["description"] == "原说明"
    assert audits[-1].after_json["description"] is None


def test_option_set_writes_record_authenticated_actor(seeded_client, seeded_db, headers):
    from app.domain.foundation import AuditLog

    code = "AUDIT_ACTOR_TEST"
    url = f"{OPTION_SETS}/{code}"
    created = seeded_client.post(OPTION_SETS, json={"code": code, "label": "审计测试", "editable": True}, headers=headers)
    assert created.status_code == 201, created.text
    added = seeded_client.post(f"{url}/items", json={"label": "测试选项"}, headers=headers)
    assert added.status_code == 201, added.text
    updated = seeded_client.put(url, json={"options": [], "expected_options": added.json()["options"]}, headers=headers)
    assert updated.status_code == 200, updated.text
    deleted = seeded_client.delete(url, headers=headers)
    assert deleted.status_code == 204, deleted.text
    audits = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "option_set", AuditLog.entity_id == code).order_by(AuditLog.id)).all()
    assert [audit.action for audit in audits] == ["OPTION_SET_CREATE", "OPTION_SET_UPDATE", "OPTION_SET_UPDATE", "OPTION_SET_DELETE"]
    assert all(audit.actor == "admin" for audit in audits)


def _put_options(client, url, *, json, headers):
    current = client.get(url, headers=headers)
    assert current.status_code == 200, current.text
    return client.put(url, json={**json, "expected_options": current.json()["options"] or []}, headers=headers)


@pytest.mark.parametrize("action", ["create", "update", "add_item", "delete"])
def test_option_set_writes_participate_in_caller_transaction(db, action):
    from types import SimpleNamespace
    from app.domain.foundation import AuditLog
    from app.settings.options.router import create_option_set, update_option_set, create_option_item, delete_option_set
    from app.settings.options.schemas import OptionSetCreate, OptionSetUpdate, OptionItemCreate

    code = f"TRANSACTION_{action.upper()}"
    actor = SimpleNamespace(username="admin")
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
    from types import SimpleNamespace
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
                create_option_set(OptionSetCreate(code=code, label="并发字典"), session, SimpleNamespace(username="admin"))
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
    from app.shared.game_references import GAME_REFERENCE_ARCHIVE, archive_game_references
    from app.shared.option_archive import OPTION_ITEM_ARCHIVE, archive_option_items

    name = f"archive_race_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    engine = None
    try:
        with admin.connect() as conn:
            conn.exec_driver_sql(f'CREATE DATABASE "{name}"')
        engine = create_engine(v1_engine.url.set(database=name), pool_size=2)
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


def test_business_dictionary_shared_overrides_and_stale_write(client, headers, viewer_headers, db):
    url = "/api/business-dictionary"
    initial = client.get(url, headers=viewer_headers)
    assert initial.status_code == 200
    assert initial.json()["overrides"] == {}
    revision = initial.json()["revision"]
    denied = client.put(url, headers=viewer_headers, json={"overrides": {"mode.self": "说明"}, "expected_revision": revision})
    assert denied.status_code == 403
    saved = client.put(url, headers=headers, json={"overrides": {"mode.self": "新说明"}, "expected_revision": revision})
    assert saved.status_code == 200, saved.text
    assert saved.json()["overrides"] == {"mode.self": "新说明"}
    assert saved.json()["revision"] != revision
    assert client.get(url, headers=viewer_headers).json() == saved.json()
    stale = client.put(url, headers=headers, json={"overrides": {}, "expected_revision": revision})
    assert stale.status_code == 409
    assert client.get(url, headers=headers).json() == saved.json()
    assert client.put("/api/option-sets/BUSINESS_DICTIONARY_TEXT", headers=headers, json={"options": []}).status_code == 422
    assert client.delete("/api/option-sets/BUSINESS_DICTIONARY_TEXT", headers=headers).status_code == 422


def test_business_dictionary_rejects_invalid_overrides(client, headers):
    url = "/api/business-dictionary"
    revision = client.get(url, headers=headers).json()["revision"]
    for invalid in ({"": "内容"}, {"mode.self": "   "}, {"mode.self": "x" * 2001}, {"mode.self": "说\x00明"}, {str(i): "内容" for i in range(257)}):
        response = client.put(url, headers=headers, json={"overrides": invalid, "expected_revision": revision})
        assert response.status_code == 422, response.text


def test_business_dictionary_write_does_not_commit_inside_request(db):
    """调用方回滚时，配置和审计应随请求事务一同撤销。"""
    from types import SimpleNamespace
    from app.domain.foundation import AuditLog
    from app.settings.options.dictionary_router import get_business_dictionary, update_business_dictionary
    from app.settings.options.schemas import BusinessDictionaryUpdate

    actor = SimpleNamespace(username="admin")
    revision = get_business_dictionary(db, actor).revision
    commits = []
    def after_commit(_session):
        commits.append(True)
    event.listen(db, "after_commit", after_commit)
    try:
        result = update_business_dictionary(BusinessDictionaryUpdate(overrides={"mode.self": "事务测试"}, expected_revision=revision), db, actor)
        assert result.overrides == {"mode.self": "事务测试"}
        assert commits == []
        db.rollback()
        assert db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_DICTIONARY_TEXT")) is None
        assert db.scalar(select(AuditLog).where(AuditLog.entity_id == "BUSINESS_DICTIONARY_TEXT")) is None
    finally:
        event.remove(db, "after_commit", after_commit)


def test_business_dictionary_first_concurrent_save_rejects_stale_revision(v1_engine):
    """首次并发创建只能有一个版本成功，失败请求不产生审计。"""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from sqlalchemy import delete
    from sqlalchemy.orm import Session
    from app.core.errors import Conflict
    from app.domain.foundation import AuditLog
    from app.settings.options.business_dictionary import get_business_dictionary, update_business_dictionary

    attempted = Event()
    def second_save(revision):
        with Session(v1_engine) as session:
            def before_execute(_conn, _cursor, statement, _params, _context, _many):
                if "insert into option_sets" in statement.lower():
                    attempted.set()
            event.listen(session.connection(), "before_cursor_execute", before_execute)
            try:
                update_business_dictionary(session, overrides={"mode.self": "第二次"}, expected_revision=revision, actor="second")
                session.commit()
                return "saved"
            except Conflict:
                session.rollback()
                return "conflict"

    try:
        with Session(v1_engine) as first, ThreadPoolExecutor(max_workers=1) as executor:
            revision = get_business_dictionary(first)["revision"]
            update_business_dictionary(first, overrides={"mode.self": "第一次"}, expected_revision=revision, actor="first")
            future = executor.submit(second_save, revision)
            assert attempted.wait(10)
            assert not future.done()
            first.commit()
            assert future.result(timeout=10) == "conflict"
        with Session(v1_engine) as session:
            assert get_business_dictionary(session)["overrides"] == {"mode.self": "第一次"}
            audits = session.scalars(select(AuditLog).where(AuditLog.entity_id == "BUSINESS_DICTIONARY_TEXT")).all()
            assert len(audits) == 1 and audits[0].actor == "first"
    finally:
        with v1_engine.begin() as connection:
            connection.execute(delete(AuditLog).where(AuditLog.entity_id == "BUSINESS_DICTIONARY_TEXT"))
            connection.execute(delete(OptionSet).where(OptionSet.code == "BUSINESS_DICTIONARY_TEXT"))


def test_business_dictionary_rejects_stale_cached_row(v1_engine):
    from sqlalchemy import delete
    from sqlalchemy.orm import Session
    from app.core.errors import Conflict
    from app.domain.foundation import AuditLog
    from app.settings.options.business_dictionary import get_business_dictionary, update_business_dictionary

    code = "BUSINESS_DICTIONARY_TEXT"
    try:
        with Session(v1_engine) as session:
            session.add(OptionSet(code=code, label="业务字典说明", group="SYSTEM", editable=False, options=[]))
            session.commit()
        with Session(v1_engine, autoflush=False) as stale:
            cached = stale.scalar(select(OptionSet).where(OptionSet.code == code))
            revision = get_business_dictionary(stale)["revision"]
            with Session(v1_engine) as other:
                update_business_dictionary(other, overrides={"mode.self": "新内容"}, expected_revision=revision, actor="other")
                other.commit()
            assert cached.options == []
            with pytest.raises(Conflict):
                update_business_dictionary(stale, overrides={"mode.self": "旧内容"}, expected_revision=revision, actor="stale")
            stale.rollback()
        with Session(v1_engine) as session:
            assert get_business_dictionary(session)["overrides"] == {"mode.self": "新内容"}
    finally:
        with v1_engine.begin() as connection:
            connection.execute(delete(AuditLog).where(AuditLog.entity_id == code))
            connection.execute(delete(OptionSet).where(OptionSet.code == code))


@pytest.mark.parametrize("action", ["add", "delete"])
def test_custom_dictionary_write_preserves_concurrent_bindings(v1_engine, action):
    from uuid import uuid4
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from app.domain.foundation import AuditLog
    from app.domain.options import CUSTOM_DICTIONARY_REGISTRY
    from app.settings.options.custom_dictionaries import create_custom_dictionary, delete_custom_dictionary

    name = f"custom_registry_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    engine = None
    try:
        with admin.connect() as connection:
            connection.exec_driver_sql(f'CREATE DATABASE "{name}"')
        engine = create_engine(v1_engine.url.set(database=name))
        OptionSet.__table__.create(engine)
        AuditLog.__table__.create(engine)
        OrderFormField.__table__.create(engine)
        with Session(engine) as session:
            session.add(OptionSet(code=CUSTOM_DICTIONARY_REGISTRY, label="关联", group="SYSTEM", editable=False,
                                  options=[{"value": "1", "label": "一"}, {"value": "2", "label": "二"}]))
            session.add(OrderFormField(id=4, order_type_code="CUSTOMER", field_key="test_field",
                                       label="测试字段", field_type="SELECT", is_custom=True))
            session.commit()
        with Session(engine, autoflush=False) as stale:
            cached = stale.scalar(select(OptionSet).where(OptionSet.code == CUSTOM_DICTIONARY_REGISTRY))
            with Session(engine) as other:
                row = other.scalar(select(OptionSet).where(OptionSet.code == CUSTOM_DICTIONARY_REGISTRY))
                row.options = [*row.options, {"value": "3", "label": "三"}]
                other.commit()
            assert len(cached.options) == 2
            if action == "add":
                create_custom_dictionary(stale, field_id=4, label="四", actor="pytest")
            else:
                delete_custom_dictionary(stale, field_id=1, actor="pytest")
            stale.commit()
            assert {item["value"] for item in cached.options} == ({"1", "2", "3", "4"} if action == "add" else {"2", "3"})
    finally:
        if engine is not None:
            engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE IF EXISTS "{name}"')
        admin.dispose()


@pytest.mark.parametrize("action", ["update", "add", "delete"])
def test_option_set_write_uses_current_locked_values(v1_engine, action):
    from types import SimpleNamespace
    from uuid import uuid4
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from app.domain.foundation import AuditLog
    from app.settings.options.router import create_option_item, delete_option_set, update_option_set
    from app.settings.options.schemas import OptionItemCreate, OptionSetUpdate
    from app.shared.option_archive import OPTION_ITEM_ARCHIVE

    name = f"option_stale_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    engine = None
    code = "STALE_TEST"
    try:
        with admin.connect() as connection:
            connection.exec_driver_sql(f'CREATE DATABASE "{name}"')
        engine = create_engine(v1_engine.url.set(database=name))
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
            actor = SimpleNamespace(username="admin")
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


def test_custom_dictionary_uses_existing_field_options_and_preserves_them(client, headers, db):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

    field = create_order_form_field(
        db, order_type_code="CUSTOMER", field_key="preference", label="客户偏好", field_type="SELECT",
        options=[{"value": "", "label": "原选项"}], note="保留备注", actor="pytest",
    )
    db.commit()
    catalog = client.get("/api/custom-dictionaries", headers=headers).json()
    assert any(item["field_id"] == field.id for item in catalog["available_fields"])

    response = client.post("/api/custom-dictionaries", json={"label": "偏好字典", "field_id": field.id}, headers=headers)
    assert response.status_code == 201, response.text
    assert response.json()["field_id"] == field.id
    catalog = client.get("/api/custom-dictionaries", headers=headers).json()
    assert any(item["field_id"] == field.id and item["label"] == "偏好字典" for item in catalog["items"])
    assert all(item["field_id"] != field.id for item in catalog["available_fields"])
    registry = "/api/option-sets/CUSTOM_FIELD_DICTIONARIES"
    assert client.put(registry, json={"options": []}, headers=headers).status_code == 422
    assert client.post(f"{registry}/items", json={"label": "绕过关联"}, headers=headers).status_code == 422
    assert client.delete(registry, headers=headers).status_code == 422
    duplicate = client.post("/api/custom-dictionaries", json={"label": "另一字典", "field_id": field.id}, headers=headers)
    assert duplicate.status_code == 422

    original = [{"value": "preference_01", "label": "原选项"}]
    assert field.options == original
    changed = client.patch(f"/api/order-form-fields/{field.id}", json={"options": [*original, {"label": "新选项"}], "expected_options": original}, headers=headers)
    assert changed.status_code == 200, changed.text
    assert changed.json()["options"] == [*original, {"value": "preference_02", "label": "新选项"}]
    assert changed.json()["note"] == "保留备注"
    stale = client.patch(f"/api/order-form-fields/{field.id}", json={"options": [*original, {"label": "后写入"}], "expected_options": original}, headers=headers)
    assert stale.status_code == 409
    assert client.delete(f"/api/order-form-fields/{field.id}", headers=headers).status_code == 422
    assert client.delete(f"/api/custom-dictionaries/{field.id}", headers=headers).status_code == 204
    fields = client.get("/api/order-form-fields?order_type_code=CUSTOMER", headers=headers).json()
    assert next(item for item in fields if item["id"] == field.id)["options"] == changed.json()["options"]


def test_custom_dictionary_rejects_nul_label(client, headers, db):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

    field = create_order_form_field(db, order_type_code="CUSTOMER", field_key="nul_test", label="测试字段",
                                    field_type="SELECT", options=[{"value": "", "label": "选项"}], actor="pytest")
    db.commit()
    response = client.post("/api/custom-dictionaries", json={"label": "名称\x00异常", "field_id": field.id}, headers=headers)
    assert response.status_code == 422, response.text
    assert all(item["field_id"] != field.id for item in client.get("/api/custom-dictionaries", headers=headers).json()["items"])


def test_custom_dictionary_requires_eligible_field_and_permissions(client, headers, viewer_headers, db):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

    catalog = client.get("/api/custom-dictionaries", headers=headers).json()
    assert catalog["available_fields"] == []
    missing = client.post("/api/custom-dictionaries", json={"label": "客户偏好"}, headers=headers)
    assert missing.status_code == 422
    denied = client.post("/api/custom-dictionaries", json={"label": "客户偏好", "field_id": 1}, headers=viewer_headers)
    assert denied.status_code == 403
    text_field = create_order_form_field(db, order_type_code="CUSTOMER", field_key="note_extra", label="备注",
                                         field_type="TEXT", actor="pytest")
    db.commit()
    invalid = client.post("/api/custom-dictionaries", json={"label": "客户偏好", "field_id": text_field.id}, headers=headers)
    assert invalid.status_code == 422


def test_dictionary_item_codes_increase_and_are_not_reused_after_deletion(client, headers):
    created = client.post(OPTION_SETS, json={"code": "TEST_SOURCE", "label": "来源"}, headers=headers)
    assert created.status_code == 201
    url = f"{OPTION_SETS}/TEST_SOURCE"
    first = client.post(f"{url}/items", json={"label": "微博"}, headers=headers)
    assert first.status_code == 201, first.text
    assert first.json()["options"] == [{"value": "test_source_01", "label": "微博"}]

    assert _put_options(client, url, json={"options": []}, headers=headers).status_code == 200
    second = client.post(f"{url}/items", json={"label": "闲鱼"}, headers=headers)
    assert second.status_code == 201, second.text
    assert second.json()["options"] == [{"value": "test_source_02", "label": "闲鱼"}]


def test_recreated_dictionary_does_not_reuse_archived_initial_code(client, headers):
    code = "RECYCLE_SOURCE"
    url = f"{OPTION_SETS}/{code}"
    initial = client.post(OPTION_SETS, json={"code": code, "label": "来源", "options": [{"value": "recycle_source_01", "label": "旧来源"}]}, headers=headers)
    assert initial.status_code == 201, initial.text
    assert client.delete(url, headers=headers).status_code == 204
    reused = client.post(OPTION_SETS, json={"code": code, "label": "来源", "options": [{"value": "recycle_source_01", "label": "其他来源"}]}, headers=headers)
    assert reused.status_code == 422, reused.text
    recreated = client.post(OPTION_SETS, json={"code": code, "label": "来源"}, headers=headers)
    assert recreated.status_code == 201, recreated.text
    added = client.post(f"{url}/items", json={"label": "新来源"}, headers=headers)
    assert added.status_code == 201, added.text
    assert added.json()["options"][0]["value"] == "recycle_source_02"


def test_archived_option_with_colon_keeps_historical_label(seeded_db):
    from app.shared.option_archive import archive_option_items
    from app.shared.option_snapshots import option_label_maps

    archive_option_items(seeded_db, "CUSTOMER_SOURCE", [{"value": "source:partner", "label": "旧来源"}], actor="pytest")
    seeded_db.flush()
    labels = option_label_maps(seeded_db, {"CUSTOMER_SOURCE"})
    assert labels[("CUSTOMER_SOURCE", "source:partner")] == "旧来源"


def test_removed_dictionary_item_keeps_its_historical_label(client, headers, db):
    from app.settings.lists.services.labels import option_labels_by_code
    assert client.post(OPTION_SETS, json={"code": "TEST_ARCHIVE", "label": "来源"}, headers=headers).status_code == 201
    url = f"{OPTION_SETS}/TEST_ARCHIVE"
    assert client.post(f"{url}/items", json={"label": "微博"}, headers=headers).status_code == 201
    assert _put_options(client, url, json={"options": []}, headers=headers).status_code == 200
    assert option_labels_by_code(db, ["TEST_ARCHIVE"])["TEST_ARCHIVE"]["test_archive_01"] == "微博"


def test_boolean_dictionary_labels_use_yes_no_values(client, headers):
    assert client.post(OPTION_SETS, json={"code": "TEST_YES_NO", "label": "是否"}, headers=headers).status_code == 201
    url = f"{OPTION_SETS}/TEST_YES_NO/items"
    assert client.post(url, json={"label": "是"}, headers=headers).json()["options"] == [{"value": "Y", "label": "是"}]
    assert client.post(url, json={"label": "否"}, headers=headers).json()["options"][-1] == {"value": "N", "label": "否"}
    assert client.post(url, json={"label": "有"}, headers=headers).status_code == 422


def test_special_option_keeps_its_business_meaning_when_label_changes(client, headers):
    assert client.post(OPTION_SETS, json={"code": "INTERMEDIARY_TYPE", "label": "中介类型"}, headers=headers).status_code == 201
    url = f"{OPTION_SETS}/INTERMEDIARY_TYPE"
    created = client.post(f"{url}/items", json={"label": "包赔"}, headers=headers)
    assert created.status_code == 201, created.text
    option = created.json()["options"][0]
    assert option["value"] == "intermediary_type_01"
    assert option["behavior"] == "COMPENSATION"
    option["label"] = "保障交易"
    saved = _put_options(client, url, json={"options": [option]}, headers=headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["options"][0]["behavior"] == "COMPENSATION"
    changed_code = {**option, "value": "intermediary_type_99"}
    assert _put_options(client, url, json={"options": [changed_code]}, headers=headers).status_code == 422
    missing_behavior = {"value": option["value"], "label": option["label"]}
    assert _put_options(client, url, json={"options": [missing_behavior]}, headers=headers).status_code == 422


def test_seeded_customer_and_yes_no_options_use_codes(seeded_db):
    seed_catalog(seeded_db, actor="pytest")
    fields = list(seeded_db.scalars(select(OrderFormField).where(
        OrderFormField.order_type_code.in_(["CUSTOMER", "HS"]),
        OrderFormField.field_key.in_(["credit_level", "recovery_record", "has_secondary", "wallet_realname"]),
    )))
    by_key = {field.field_key: field.options for field in fields}
    assert by_key["credit_level"][0] == {"value": "credit_level_01", "label": "优质"}
    assert by_key["recovery_record"][0] == {"value": "N", "label": "无"}
    assert by_key["has_secondary"] == [{"value": "Y", "label": "有"}, {"value": "N", "label": "无"}]
    assert by_key["wallet_realname"] == [{"value": "N", "label": "未注销"}, {"value": "Y", "label": "已注销"}]


def test_example_dictionary_seed_has_codes_and_special_behavior(seeded_db):
    from scripts.test_example_seed import seed_example_catalog
    seed_catalog(seeded_db, actor="pytest")
    seed_example_catalog(seeded_db)
    source = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "CUSTOMER_SOURCE"))
    platform = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "INTERMEDIARY_PLATFORM"))
    intermediary = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "INTERMEDIARY_TYPE"))
    assert source.options[0] == {"value": "customer_source_01", "label": "自营"}
    assert source.options[-1] == {"value": "customer_source_06", "label": "其他", "behavior": "OTHER"}
    assert platform.options[-1]["behavior"] == "OTHER"
    assert intermediary.options[1] == {"value": "intermediary_type_02", "label": "包赔", "behavior": "COMPENSATION"}


def test_duplicate_option_code_returns_business_error(client, headers):
    payload = {"code": "CUSTOM_DUPLICATE", "label": "重复测试"}
    assert client.post(OPTION_SETS, json=payload, headers=headers).status_code == 201
    duplicate = client.post(OPTION_SETS, json=payload, headers=headers)
    assert duplicate.status_code == 422
    assert duplicate.json()["code"] == "DUPLICATE_CODE"


def test_builtin_enum_stays_locked_even_if_legacy_editable_flag_was_changed(seeded_client, seeded_db, headers):
    seed_catalog(seeded_db, actor="pytest")
    row = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "INVENTORY_STATUS"))
    original = [dict(item) for item in row.options]
    row.editable = True
    seeded_db.commit()
    url = f"{OPTION_SETS}/INVENTORY_STATUS"
    assert seeded_client.get(url, headers=headers).json()["editable"] is False
    assert seeded_client.put(url, json={"editable": True}, headers=headers).status_code == 422
    assert _put_options(seeded_client, url, json={"options": [{"value": "FAKE", "label": "错误"}]}, headers=headers).status_code == 422
    assert seeded_client.delete(url, headers=headers).status_code == 422
    assert seeded_client.get(url, headers=headers).json()["options"] == original
    renamed = [dict(item) for item in original]
    renamed[0]["label"] = "已更新的显示名"
    saved = _put_options(seeded_client, url, json={"options": renamed}, headers=headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["editable"] is False
    assert saved.json()["options"] == renamed


def test_builtin_editable_dictionaries_are_not_deletable(seeded_client, seeded_db, headers):
    seed_catalog(seeded_db, actor="pytest")
    assert seeded_client.delete(f"{OPTION_SETS}/INTERMEDIARY_PLATFORM", headers=headers).status_code == 422
    assert seeded_client.delete(f"{OPTION_SETS}/BUSINESS_OVERVIEW_REMINDERS", headers=headers).status_code == 422


def test_allocation_types_are_fixed_even_though_old_seed_marks_them_editable(seeded_client, seeded_db, headers):
    seed_catalog(seeded_db, actor="pytest")
    url = f"{OPTION_SETS}/ALLOCATION_TYPE"
    result = seeded_client.get(url, headers=headers)
    assert result.json()["editable"] is False
    assert _put_options(seeded_client, url, json={"options": [{"value": "OTHER", "label": "其他"}]}, headers=headers).status_code == 422


def test_accounting_dictionary_uses_current_15_values_without_rewriting_legacy_on_read(seeded_client, seeded_db, headers):
    from app.domain.enums import AccountingAttribute
    from app.settings.field_definitions.value_labels import CASHFLOW_VALUE_LABELS
    seed_catalog(seeded_db, actor="pytest")
    row = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "FUND_FLOW_ACCOUNTING_ATTRIBUTE"))
    legacy = [{"value": "ADDITIONAL_INCOME", "label": "旧附加收入"}]
    row.options = legacy
    seeded_db.commit()
    url = f"{OPTION_SETS}/FUND_FLOW_ACCOUNTING_ATTRIBUTE"
    data = seeded_client.get(url, headers=headers).json()
    assert {item["value"] for item in data["options"]} == set(AccountingAttribute.values())
    assert {item["value"]: item["label"] for item in data["options"]} == CASHFLOW_VALUE_LABELS["accounting_attribute"]
    seeded_db.refresh(row)
    assert row.options == legacy
    changed = [dict(item) for item in data["options"]]
    changed[0]["label"] = "不一致的名称"
    assert _put_options(seeded_client, url, json={"options": changed}, headers=headers).status_code == 422


def test_accounting_dictionary_labels_follow_frontend_authoritative_labels():
    from app.settings.field_definitions.catalog_seed import accounting_attribute_options
    source = (REPO_ROOT / "frontend/src/shared/lib/labels.ts").read_text(encoding="utf-8")
    match = re.search(r"export const ACCOUNTING_ATTRIBUTE_LABEL[^=]*=\s*\{(.*?)\};", source, re.S)
    assert match is not None
    labels = dict(re.findall(r'^\s*(\w+):\s*"([^"]+)"', match.group(1), re.M))
    assert {item["value"]: item["label"] for item in accounting_attribute_options()} == labels


def test_missing_builtin_enum_cannot_be_recreated_with_arbitrary_values(client, headers):
    response = client.post(OPTION_SETS, json={"code": "ORDER_STATUS", "label": "订单状态", "options": [{"value": "FAKE", "label": "错误"}]}, headers=headers)
    assert response.status_code == 422


def test_seed_catalog_batches_lookups_and_preserves_existing_configuration(seeded_db):
    seed_catalog(seeded_db, actor="pytest")
    dictionary = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "CUSTOMER_SOURCE"))
    field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "LEAD", OrderFormField.field_key == "target"))
    source_field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "HS", OrderFormField.field_key == "customer_source"))
    dictionary.label = "管理员名称"
    dictionary.options = [{"value": "user_source", "label": "自定义来源"}]
    source_field.options = [{"value": "user_source", "label": "自定义来源"}]
    field.label = "管理员目标名称"
    seeded_db.flush()
    queries = []
    def capture(_conn, _cursor, statement, _parameters, _context, _many):
        sql = statement.lower()
        if sql.lstrip().startswith("select") and ("from option_sets" in sql or "from order_form_fields" in sql):
            queries.append(sql)
    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", capture)
    try:
        seed_catalog(seeded_db, actor="pytest")
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert len(queries) <= 6, f"配置种子查询次数过多: {len(queries)}"
    assert dictionary.label == "管理员名称" and field.label == "管理员目标名称"
    assert dictionary.options == [{"value": "user_source", "label": "自定义来源"}]
    assert source_field.options == [{"value": "user_source", "label": "自定义来源"}]


def test_business_reminder_rejects_invalid_inventory_aging_days(client, headers):
    url = f"{OPTION_SETS}/BUSINESS_OVERVIEW_REMINDERS"
    options = [{"value": "inventory_aging_days", "label": "365"}]
    invalid = [{"value": "inventory_aging_days", "label": "366"}]
    assert client.post(OPTION_SETS, json={"code": "BUSINESS_OVERVIEW_REMINDERS", "label": "业务提醒", "options": invalid}, headers=headers).status_code == 422
    response = client.post(OPTION_SETS, json={"code": "BUSINESS_OVERVIEW_REMINDERS", "label": "业务提醒", "options": options}, headers=headers)
    assert response.status_code == 201, response.text

    for value in ("0", "366", "1e2", "1.0", "+14", " 14 ", "1\n", "１４", "9" * 5000):
        response = _put_options(client, url, json={"options": [{"value": "inventory_aging_days", "label": value}]}, headers=headers)
        assert response.status_code == 422, value
        assert client.get(url, headers=headers).json()["options"] == options

    response = _put_options(client, url, json={"options": [{"value": "inventory_aging_days", "label": "1"}]}, headers=headers)
    assert response.status_code == 200, response.text
    response = _put_options(client, url, json={"options": [{"value": "inventory_aging_days", "label": "0" * 5000 + "1"}]}, headers=headers)
    assert response.status_code == 200, response.text


def test_business_reminder_configuration_rejects_invalid_switches(client, headers):
    url = f"{OPTION_SETS}/BUSINESS_OVERVIEW_REMINDERS"
    valid = [
        {"value": "inventory_aging_days", "label": "7"},
        {"value": "profit_notifications_enabled", "label": "1"},
        {"value": "overdue_installments_enabled", "label": "0"},
    ]
    invalid = [dict(item) for item in valid]
    invalid[1]["label"] = "false"
    payload = {"code": "BUSINESS_OVERVIEW_REMINDERS", "label": "业务提醒", "options": invalid}
    assert client.post(OPTION_SETS, json=payload, headers=headers).status_code == 422
    payload["options"] = valid
    created = client.post(OPTION_SETS, json=payload, headers=headers)
    assert created.status_code == 201, created.text

    for index in (1, 2):
        for bad in ("false", "true", "2", " "):
            invalid = [dict(item) for item in valid]
            invalid[index]["label"] = bad
            response = _put_options(client, url, json={"options": invalid}, headers=headers)
            assert response.status_code == 422, response.text
            assert client.get(url, headers=headers).json()["options"] == valid

    valid[1]["label"] = "0"
    valid[2]["label"] = "1"
    saved = _put_options(client, url, json={"options": valid}, headers=headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["options"] == valid


def test_list_empty_initially(client, headers):
    body = client.get(OPTION_SETS, headers=headers).json()
    assert body["items"] == []


def test_seeded_order_event_dictionary_excludes_retired_cost(seeded_client, seeded_db, headers):
    seed_catalog(seeded_db, actor="pytest")
    seeded_db.commit()
    body = seeded_client.get(OPTION_SETS, headers=headers).json()
    event_types = next(item for item in body["items"] if item["code"] == "ORDER_EVENT_TYPE")
    assert [item["value"] for item in event_types["options"]] == [
        "BUY",
        "SELL",
        "DELIVER",
        "CANCEL",
        "OPERATE",
        "REBATE",
    ]
    period = next(item for item in body["items"] if item["code"] == "BUSINESS_PERIOD")
    assert period["options"] == [{"value": "start_day", "label": "16"}]
    for bad in ("0", "32", "abc", "1.5"):
        response = _put_options(seeded_client, f"{OPTION_SETS}/BUSINESS_PERIOD", json={"options": [{"value": "start_day", "label": bad}]}, headers=headers)
        assert response.status_code == 422
    response = _put_options(seeded_client, f"{OPTION_SETS}/BUSINESS_PERIOD", json={"options": [{"value": "start_day", "label": "10"}]}, headers=headers)
    assert response.status_code == 200
    assert seeded_client.delete(f"{OPTION_SETS}/BUSINESS_PERIOD", headers=headers).status_code == 422


def test_read_requires_login(client):
    """2026-10-27 鉴权缺口回归守卫：读端点此前误用裸函数默认值，匿名可读（200）。"""
    assert client.get(OPTION_SETS).status_code == 401


def test_create_and_list_editable_set(client, headers):
    created = client.post(
        OPTION_SETS,
        json={
            "code": "GAME_TAG",
            "label": "游戏标签",
            "group": "INVENTORY",
            "editable": True,
            "options": [
                {"value": "HOT", "label": "热门"},
                {"value": "NEW", "label": "新游"},
            ],
            "description": "可自由增删的标签字典",
        },
        headers=headers,
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["code"] == "GAME_TAG"
    assert body["editable"] is True
    assert [o["value"] for o in body["options"]] == ["HOT", "NEW"]

    listed = client.get(OPTION_SETS, headers=headers).json()
    codes = {item["code"] for item in listed["items"]}
    assert "GAME_TAG" in codes


def test_filter_by_group_and_editable(client, headers):
    client.post(OPTION_SETS, json={"code": "A1", "label": "A1", "group": "G1", "editable": True}, headers=headers)
    client.post(OPTION_SETS, json={"code": "B1", "label": "B1", "group": "G2", "editable": False}, headers=headers)

    only_editable = client.get(f"{OPTION_SETS}?editable=true", headers=headers).json()
    assert {i["code"] for i in only_editable["items"]} == {"A1"}

    only_g2 = client.get(f"{OPTION_SETS}?group=G2", headers=headers).json()
    assert {i["code"] for i in only_g2["items"]} == {"B1"}


@pytest.mark.parametrize("archive_kind", ["option", "game"])
def test_history_archives_cannot_be_edited_via_option_api(seeded_db, seeded_client, headers, archive_kind):
    from app.shared.game_references import GAME_REFERENCE_ARCHIVE, archive_game_references
    from app.shared.option_archive import OPTION_ITEM_ARCHIVE, archive_option_items

    if archive_kind == "option":
        code = OPTION_ITEM_ARCHIVE
        archive_option_items(seeded_db, "TEST", [{"value": "old", "label": "原名称"}], actor="pytest")
    else:
        code = GAME_REFERENCE_ARCHIVE
        archive_game_references(seeded_db, [{"value": "game_old", "label": "原名称"}], actor="pytest")
    seeded_db.flush()
    url = f"{OPTION_SETS}/{code}"
    original = seeded_client.get(url, headers=headers).json()
    changed = [{**item, "label": "篡改名称"} for item in original["options"]]
    response = seeded_client.put(url, json={"options": changed, "expected_options": original["options"]}, headers=headers)
    assert response.status_code == 422, response.text
    assert seeded_client.put(url, json={"label": "篡改归档"}, headers=headers).status_code == 422
    assert seeded_client.get(url, headers=headers).json()["options"] == original["options"]


@pytest.mark.parametrize("options", [
    [{"value": "A", "label": "一"}, {"value": "A", "label": "二"}],
    [{"value": "A", "label": "一"}, {"value": "B", "label": "一"}],
    [{"value": "", "label": "一"}],
    [{"value": " A ", "label": "一"}],
    [{"value": "A", "label": "   "}],
])
def test_option_set_rejects_ambiguous_options(client, headers, options):
    bad = client.post(OPTION_SETS, json={"code": "INVALID_OPTIONS", "label": "测试", "options": options}, headers=headers)
    assert bad.status_code == 422, bad.text
    created = client.post(OPTION_SETS, json={"code": "VALID_OPTIONS", "label": "测试"}, headers=headers)
    assert created.status_code == 201, created.text
    updated = client.put(f"{OPTION_SETS}/VALID_OPTIONS", json={"options": options, "expected_options": []}, headers=headers)
    assert updated.status_code == 422, updated.text
    assert client.get(f"{OPTION_SETS}/VALID_OPTIONS", headers=headers).json()["options"] == []


@pytest.mark.parametrize("code", [" CUSTOMER_SOURCE ", "", "A" * 65, "SOURCE:CHANNEL"])
def test_option_set_code_rejects_invalid_values(client, headers, code):
    response = client.post(OPTION_SETS, json={"code": code, "label": "测试"}, headers=headers)
    assert response.status_code == 422, response.text


@pytest.mark.parametrize(("field", "value"), [
    ("label", "x" * 129), ("group", "x" * 65), ("label", "   "), ("group", "   "),
])
def test_option_set_rejects_invalid_metadata(client, headers, field, value):
    created = client.post(OPTION_SETS, json={"code": "META_TEST", "label": "原名称"}, headers=headers)
    assert created.status_code == 201, created.text
    bad_create = client.post(OPTION_SETS, json={"code": "META_INVALID", "label": "有效", field: value}, headers=headers)
    assert bad_create.status_code == 422, bad_create.text
    bad_update = client.put(f"{OPTION_SETS}/META_TEST", json={field: value}, headers=headers)
    assert bad_update.status_code == 422, bad_update.text
    assert client.get(f"{OPTION_SETS}/META_TEST", headers=headers).json()["label"] == "原名称"


@pytest.mark.parametrize("payload", [
    {"code": "BAD\x00CODE", "label": "测试"},
    {"code": "BAD_LABEL", "label": "名\x00称"},
    {"code": "BAD_GROUP", "label": "测试", "group": "组\x00别"},
    {"code": "BAD_DESC", "label": "测试", "description": "说\x00明"},
    {"code": "BAD_VALUE", "label": "测试", "options": [{"value": "A\x00B", "label": "名称"}]},
    {"code": "BAD_ITEM", "label": "测试", "options": [{"value": "A", "label": "名\x00称"}]},
])
def test_option_set_rejects_nul_characters(client, headers, payload):
    response = client.post(OPTION_SETS, json=payload, headers=headers)
    assert response.status_code == 422, response.text


def test_option_set_updates_reject_nul_characters(client, headers):
    created = client.post(OPTION_SETS, json={"code": "NUL_TEST", "label": "测试"}, headers=headers)
    assert created.status_code == 201, created.text
    url = f"{OPTION_SETS}/NUL_TEST"
    for payload in ({"label": "名\x00称"}, {"group": "组\x00别"}, {"description": "说\x00明"},
                    {"options": [{"value": "A", "label": "名\x00称"}], "expected_options": []}):
        response = client.put(url, json=payload, headers=headers)
        assert response.status_code == 422, response.text
    assert client.post(f"{url}/items", json={"label": "名\x00称"}, headers=headers).status_code == 422
    assert client.get(url, headers=headers).json()["options"] == []


def test_editable_option_cannot_change_code_via_bulk_update(client, headers):
    code = "IMMUTABLE_TEST"
    created = client.post(OPTION_SETS, json={"code": code, "label": "测试", "options": [{"value": "old", "label": "旧名称"}]}, headers=headers)
    assert created.status_code == 201, created.text
    original = created.json()["options"]
    response = client.put(f"{OPTION_SETS}/{code}", json={"options": [{"value": "replacement", "label": "旧名称"}], "expected_options": original}, headers=headers)
    assert response.status_code == 422, response.text
    assert client.get(f"{OPTION_SETS}/{code}", headers=headers).json()["options"] == original


def test_option_update_rejects_stale_options(client, headers):
    code = "STALE_OPTIONS"
    created = client.post(OPTION_SETS, json={"code": code, "label": "并发字典", "options": [{"value": "A", "label": "旧项"}]}, headers=headers)
    assert created.status_code == 201, created.text
    previous = created.json()["options"]
    missing = client.put(f"{OPTION_SETS}/{code}", json={"options": []}, headers=headers)
    assert missing.status_code == 422
    added = client.post(f"{OPTION_SETS}/{code}/items", json={"label": "新项"}, headers=headers)
    assert added.status_code == 201, added.text
    stale = client.put(f"{OPTION_SETS}/{code}", json={"options": [], "expected_options": previous}, headers=headers)
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"
    assert client.get(f"{OPTION_SETS}/{code}", headers=headers).json()["options"] == added.json()["options"]


def test_update_options_on_editable_set(client, headers):
    client.post(
        OPTION_SETS,
        json={"code": "GAME_TAG", "label": "游戏标签", "editable": True, "options": [{"value": "HOT", "label": "热门"}]},
        headers=headers,
    )
    added = client.post(f"{OPTION_SETS}/GAME_TAG/items", json={"label": "经典"}, headers=headers)
    assert added.status_code == 201, added.text
    new_value = added.json()["options"][1]["value"]
    updated = _put_options(
        client, f"{OPTION_SETS}/GAME_TAG",
        json={"options": [{"value": "HOT", "label": "热门游戏"}, {"value": new_value, "label": "经典"}]},
        headers=headers,
    )
    assert updated.status_code == 200, updated.text
    assert [o["value"] for o in updated.json()["options"]] == ["HOT", new_value]



def test_dead_enum_rejects_option_change(client, headers):
    client.post(
        OPTION_SETS,
        json={"code": "CUSTOM_FIXED", "label": "库存状态", "editable": False, "options": [{"value": "IN_STOCK", "label": "在库"}]},
        headers=headers,
    )
    bad = _put_options(
        client, f"{OPTION_SETS}/CUSTOM_FIXED",
        json={"options": [{"value": "X", "label": "越权值"}]},
        headers=headers,
    )
    assert bad.status_code == 422, bad.text
    assert bad.json()["code"] in ("VALIDATION_ERROR",)


def test_dead_enum_allows_label_only_change(client, headers):
    """2026-10-26 裁决：死枚举的值集合锁死，但展示文案可在设置页维护。

    不放开的话 47 项词典里只有 2 项纯字典能改文案，「改文案 → 全站表格同步」形同虚设。
    """
    client.post(
        OPTION_SETS,
        json={
            "code": "CUSTOM_FIXED",
            "label": "库存状态",
            "editable": False,
            "options": [{"value": "IN_STOCK", "label": "在库"}, {"value": "SOLD", "label": "已售"}],
        },
        headers=headers,
    )
    ok = _put_options(
        client, f"{OPTION_SETS}/CUSTOM_FIXED",
        json={"options": [{"value": "IN_STOCK", "label": "在库中"}, {"value": "SOLD", "label": "已售出"}]},
        headers=headers,
    )
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert [o["value"] for o in body["options"]] == ["IN_STOCK", "SOLD"]
    assert [o["label"] for o in body["options"]] == ["在库中", "已售出"]


def test_dead_enum_rejects_reorder(client, headers):
    """值集合相同但顺序变化也要拒绝：顺序承载展示优先级，改动同样属语义漂移。"""
    client.post(
        OPTION_SETS,
        json={
            "code": "CUSTOM_FIXED",
            "label": "订单状态",
            "editable": False,
            "options": [{"value": "ACTIVE", "label": "进行中"}, {"value": "DONE", "label": "已完成"}],
        },
        headers=headers,
    )
    bad = _put_options(
        client, f"{OPTION_SETS}/CUSTOM_FIXED",
        json={"options": [{"value": "DONE", "label": "已完成"}, {"value": "ACTIVE", "label": "进行中"}]},
        headers=headers,
    )
    assert bad.status_code == 422, bad.text


def test_dead_enum_rejects_blank_label(client, headers):
    client.post(
        OPTION_SETS,
        json={
            "code": "CUSTOM_FIXED",
            "label": "需求状态",
            "editable": False,
            "options": [{"value": "OPEN", "label": "未结算"}],
        },
        headers=headers,
    )
    bad = _put_options(
        client, f"{OPTION_SETS}/CUSTOM_FIXED",
        json={"options": [{"value": "OPEN", "label": "   "}]},
        headers=headers,
    )
    assert bad.status_code == 422, bad.text


def test_get_missing_returns_404(client, headers):
    assert client.get(f"{OPTION_SETS}/NOPE", headers=headers).status_code == 404


def test_delete_set(client, headers):
    client.post(OPTION_SETS, json={"code": "TMP", "label": "临时"}, headers=headers)
    deleted = client.delete(f"{OPTION_SETS}/TMP", headers=headers)
    assert deleted.status_code == 204
    assert client.get(f"{OPTION_SETS}/TMP", headers=headers).status_code == 404


def test_viewer_cannot_create(client, viewer_headers):
    resp = client.post(OPTION_SETS, json={"code": "X", "label": "X"}, headers=viewer_headers)
    assert resp.status_code == 403
