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

def _put_options(client, url, *, json, headers):
    current = client.get(url, headers=headers)
    assert current.status_code == 200, current.text
    return client.put(url, json={**json, "expected_options": current.json()["options"] or []}, headers=headers)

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
