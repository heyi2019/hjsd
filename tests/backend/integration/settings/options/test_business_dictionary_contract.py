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


def test_dictionary_item_codes_increase_and_are_not_reused_after_deletion(client, headers, db):
    from app.settings.lists.services.labels import option_labels_by_code
    created = client.post(OPTION_SETS, json={"code": "TEST_SOURCE", "label": "来源"}, headers=headers)
    assert created.status_code == 201
    url = f"{OPTION_SETS}/TEST_SOURCE"
    first = client.post(f"{url}/items", json={"label": "微博"}, headers=headers)
    assert first.status_code == 201, first.text
    assert first.json()["options"] == [{"value": "test_source_01", "label": "微博"}]

    assert _put_options(client, url, json={"options": []}, headers=headers).status_code == 200
    assert option_labels_by_code(db, ["TEST_SOURCE"])["TEST_SOURCE"]["test_source_01"] == "微博"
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
    from app.shared.options.option_archive import archive_option_items
    from app.shared.options.option_snapshots import option_label_maps

    archive_option_items(seeded_db, "CUSTOMER_SOURCE", [{"value": "source:partner", "label": "旧来源"}], actor="pytest")
    seeded_db.flush()
    labels = option_label_maps(seeded_db, {"CUSTOMER_SOURCE"})
    assert labels[("CUSTOMER_SOURCE", "source:partner")] == "旧来源"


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

@pytest.mark.parametrize(("first", "second"), [("是", "有"), ("否", "无")])
def test_deleted_fixed_boolean_code_is_not_reused(client, headers, first, second):
    created = client.post(OPTION_SETS, json={"code": "TEST_BOOLEAN_ARCHIVE", "label": "测试词典"}, headers=headers)
    assert created.status_code == 201, created.text
    url = f"{OPTION_SETS}/TEST_BOOLEAN_ARCHIVE"
    added = client.post(f"{url}/items", json={"label": first}, headers=headers)
    assert added.status_code == 201, added.text
    assert _put_options(client, url, json={"options": []}, headers=headers).status_code == 200
    reused = client.post(f"{url}/items", json={"label": second}, headers=headers)
    assert reused.status_code in (400, 409, 422)
    assert "已删除" in reused.text
    assert client.get(url, headers=headers).json()["options"] == []




def test_studio_income_dictionary_creates_and_disables_configured_items(seeded_client, seeded_db, headers):
    seed_catalog(seeded_db, actor="pytest")
    url = f"{OPTION_SETS}/STUDIO_INCOME_ITEM"
    created = seeded_client.post(f"{url}/items", json={"label": "服务收入", "is_default": True}, headers=headers)
    assert created.status_code == 201, created.text
    options = created.json()["options"]
    assert options == [{"value": "studio_income_item_01", "label": "服务收入", "is_default": True}]
    changed = [{"value": options[0]["value"], "label": "服务收入", "disabled": True}]
    updated = _put_options(seeded_client, url, json={"options": changed}, headers=headers)
    assert updated.status_code == 200, updated.text
    assert updated.json()["options"][0]["disabled"] is True


@pytest.mark.parametrize("code", ["INTERMEDIARY_PLATFORM", "INTERMEDIARY_TYPE", "COMPENSATION_TYPE", "STUDIO_EXPENSE_ITEM", "CUSTOMER_SOURCE"])
def test_business_dictionary_can_configure_one_enabled_default(seeded_client, seeded_db, headers, code):
    from scripts.test_example_seed import seed_example_catalog
    seed_catalog(seeded_db, actor="pytest")
    seed_example_catalog(seeded_db)
    url = f"{OPTION_SETS}/{code}"
    original = seeded_client.get(url, headers=headers).json()["options"]
    assert original
    changed = [{**item, "is_default": index == 0} for index, item in enumerate(original)]
    result = _put_options(seeded_client, url, json={"options": changed}, headers=headers)
    assert result.status_code == 200, result.text
    added = seeded_client.post(f"{url}/items", json={"label": "新分类", "is_default": True}, headers=headers)
    assert added.status_code == 201, added.text
    assert [item["label"] for item in added.json()["options"] if item.get("is_default")] == ["新分类"]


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

def test_accounting_dictionary_uses_current_13_values_without_rewriting_legacy_on_read(seeded_client, seeded_db, headers):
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
    assert "EXTERNAL_FUNDING" not in {item["value"] for item in data["options"]}
    assert "SERVICE_REVENUE" not in {item["value"] for item in data["options"]}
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

def test_reminder_permissions_keep_profit_date_and_reject_unmanaged_options(client, headers):
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    code = "BUSINESS_OVERVIEW_REMINDERS"
    url = f"{OPTION_SETS}/{code}"
    payload = {"code": code, "label": "业务提醒"}
    date_option = {"value": "profit_start_date", "label": "2026-10-16"}
    switches = [{"value": "auto_read_inventory", "label": "1"}, {"value": "auto_read_deposit", "label": "1"}]
    manager = CurrentUser(id=1, username="settings", permissions=frozenset({"option-set.reminders"}))
    client.app.dependency_overrides[get_current_user] = lambda: manager
    for item in ({"value": "unknown", "label": "1"}, {**switches[0], "disabled": True}):
        assert client.post(OPTION_SETS, json={**payload, "options": [item]}, headers=headers).status_code == 422
    assert client.post(OPTION_SETS, json={**payload, "options": [date_option]}, headers=headers).status_code == 403
    assert client.post(OPTION_SETS, json={**payload, "options": switches}, headers=headers).status_code == 201
    assert _put_options(client, url, json={"options": [date_option]}, headers=headers).status_code == 403
    del client.app.dependency_overrides[get_current_user]
    assert _put_options(client, url, json={"options": [date_option]}, headers=headers).status_code == 200
    client.app.dependency_overrides[get_current_user] = lambda: manager
    assert _put_options(client, url, json={"options": switches}, headers=headers).status_code == 403
    assert _put_options(client, url, json={"options": [*switches, date_option]}, headers=headers).status_code == 200
    assert client.delete(url, headers=headers).status_code == 422
    assert client.get(url, headers=headers).json()["options"] == [*switches, date_option]


def test_business_reminder_rejects_invalid_inventory_aging_days(client, headers):
    url = f"{OPTION_SETS}/BUSINESS_OVERVIEW_REMINDERS"
    options = [{"value": "inventory_aging_days", "label": "365"}]
    invalid = [{"value": "inventory_aging_days", "label": "366"}]
    assert client.post(OPTION_SETS, json={"code": "BUSINESS_OVERVIEW_REMINDERS", "label": "业务提醒", "options": invalid}, headers=headers).status_code == 422
    response = client.post(OPTION_SETS, json={"code": "BUSINESS_OVERVIEW_REMINDERS", "label": "业务提醒", "options": options}, headers=headers)
    assert response.status_code == 201, response.text

    for amount in ("0", "-10", "1.234", "NaN"):
        assert _put_options(client, url, json={"options": [{"value": "inventory_cost_limit", "label": amount}]}, headers=headers).status_code == 422
    for key in ("inventory_hs_days", "inventory_th_days", "inventory_dg_days", "inventory_repeat_days"):
        assert _put_options(client, url, json={"options": [{"value": key, "label": "0"}]}, headers=headers).status_code == 422
    for value in ("0", "366", "1e2", "1.0", "+14", " 14 ", "1\n", "１４", "9" * 5000):
        response = _put_options(client, url, json={"options": [{"value": "inventory_aging_days", "label": value}]}, headers=headers)
        assert response.status_code == 422, value
        assert client.get(url, headers=headers).json()["options"] == options

    response = _put_options(client, url, json={"options": [{"value": "inventory_aging_days", "label": "1"}]}, headers=headers)
    assert response.status_code == 200, response.text
    response = _put_options(client, url, json={"options": [{"value": "inventory_aging_days", "label": "0" * 5000 + "1"}]}, headers=headers)
    assert response.status_code == 200, response.text


def test_due_and_deposit_reminder_thresholds(client, headers):
    code = "BUSINESS_OVERVIEW_REMINDERS"
    url = f"{OPTION_SETS}/{code}"
    assert client.post(OPTION_SETS, json={"code": code, "label": "业务提醒", "options": []}, headers=headers).status_code == 201
    valid = [{"value": "installment_due_days", "label": "0"}, {"value": "deposit_overdue_days", "label": "1"},
             {"value": "auto_read_inventory", "label": "1"}, {"value": "auto_read_deposit", "label": "0"},
             {"value": "inbox_title", "label": "待办消息"}, {"value": "inbox_empty", "label": "暂无待办"},
             {"value": "audit_title", "label": "操作日志"}, {"value": "audit_auto_count", "label": "1"},
             {"value": "audit_action_code", "label": "1"}, {"value": "audit_entity_code", "label": "1"},
             {"value": "auto_read_installment", "label": "1"},
             {"value": "deposit_creator_only", "label": "1"}, {"value": "deposit_latest_visible", "label": "1"}]
    assert _put_options(client, url, json={"options": valid}, headers=headers).status_code == 200
    for key, value in (("installment_due_days", "366"), ("deposit_overdue_days", "0"), ("deposit_holding_days", "-1"),
                       ("inventory_owner_only", "2"), ("auto_read_deposit", "2"), ("audit_auto_count", "2"),
                       ("inbox_title", "文" * 13), ("audit_title", "文" * 13), ("inbox_empty", "文" * 41)):
        assert _put_options(client, url, json={"options": [{"value": key, "label": value}]}, headers=headers).status_code == 422


def test_inventory_age_levels_require_valid_ascending_thresholds(client, headers):
    url = f"{OPTION_SETS}/BUSINESS_OVERVIEW_REMINDERS"
    valid = [{"value": "inventory_age_green_max", "label": "7"}, {"value": "inventory_age_yellow_max", "label": "30"}]
    created = client.post(OPTION_SETS, json={"code": "BUSINESS_OVERVIEW_REMINDERS", "label": "业务提醒", "options": []}, headers=headers)
    assert created.status_code == 201, created.text
    saved = _put_options(client, url, json={"options": valid}, headers=headers)
    assert saved.status_code == 200, saved.text
    for invalid in (
        [{"value": "inventory_age_green_max", "label": "7"}],
        [{"value": "inventory_age_green_max", "label": "30"}, {"value": "inventory_age_yellow_max", "label": "7"}],
        [{"value": "inventory_age_green_max", "label": "-1"}, {"value": "inventory_age_yellow_max", "label": "30"}],
        [{"value": "inventory_age_green_max", "label": "7"}, {"value": "inventory_age_yellow_max", "label": "1.5"}],
    ):
        assert _put_options(client, url, json={"options": invalid}, headers=headers).status_code == 422
        assert client.get(url, headers=headers).json()["options"] == valid


def test_optional_inventory_reminder_can_be_cleared_and_restored(seeded_client, seeded_db, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from app.shared.reminder_config import read_reminder_config
    from app.settings.field_definitions.catalog_seed import seed_catalog

    seed_catalog(seeded_db, actor="pytest")
    field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "SYSREMIND", OrderFormField.field_key == "inventoryAgingDays"))
    seeded_db.commit()
    url = f"{OPTION_SETS}/BUSINESS_OVERVIEW_REMINDERS"
    unset = [{"value": "inventory_aging_days", "label": "UNSET"}]
    blocked = _put_options(seeded_client, url, json={"options": unset}, headers=headers)
    assert blocked.status_code == 422, blocked.text
    field.required = False
    seeded_db.commit()
    cleared = _put_options(seeded_client, url, json={"options": unset}, headers=headers)
    assert cleared.status_code == 200, cleared.text
    seeded_db.expire_all()
    assert read_reminder_config(seeded_db)["inventory_aging_days"] is None
    restored = _put_options(seeded_client, url, json={"options": [{"value": "inventory_aging_days", "label": "14"}]}, headers=headers)
    assert restored.status_code == 200, restored.text
    seeded_db.expire_all()
    assert read_reminder_config(seeded_db)["inventory_aging_days"] == 14


def test_inventory_reminder_conditional_required_uses_default_switch_values(seeded_client, seeded_db, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from app.settings.field_definitions.catalog_seed import seed_catalog

    seed_catalog(seeded_db, actor="pytest")
    field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "SYSREMIND", OrderFormField.field_key == "inventoryAgingDays"))
    field.required = False
    field.required_when = {"field": "overdueInstallmentsEnabled", "op": "eq", "values": ["true"]}
    seeded_db.commit()
    url = f"{OPTION_SETS}/BUSINESS_OVERVIEW_REMINDERS"
    unset = [{"value": "inventory_aging_days", "label": "UNSET"}]
    assert _put_options(seeded_client, url, json={"options": unset}, headers=headers).status_code == 422
    response = _put_options(seeded_client, url, json={"options": [*unset, {"value": "overdue_installments_enabled", "label": "0"}]}, headers=headers)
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


def test_disabled_intermediary_option_allows_history_but_rejects_new_selection(seeded_db):
    from app.core.errors import Validation
    from app.shared.forms.form_field_rules import validate_form_extra
    seed_catalog(seeded_db, actor="pytest")
    row = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "INTERMEDIARY_PLATFORM"))
    row.options = [{"value": "platform_disabled", "label": "旧平台", "disabled": True}]
    seeded_db.flush()
    with pytest.raises(Validation, match="已停用"):
        validate_form_extra(seeded_db, order_type_code="HS", values={"intermediary_platform": "platform_disabled"})
    result = validate_form_extra(seeded_db, order_type_code="HS", values={"intermediary_platform": "platform_disabled"},
                                 existing={"intermediary_platform": "platform_disabled"})
    assert result["intermediary_platform"] == "platform_disabled"


def test_deleted_delivery_platform_rejects_drafts_and_preserves_existing_order(seeded_client, seeded_db, headers):
    from datetime import date
    from app.business.orders.creation.create import create_order
    from app.business.orders.editing.mutations import update_order
    from app.core.errors import Validation
    from scripts.test_example_seed import seed_example_catalog

    seed_catalog(seeded_db, actor="pytest")
    seed_example_catalog(seeded_db)
    seeded_db.commit()
    url = f"{OPTION_SETS}/INTERMEDIARY_PLATFORM"

    def add_platform():
        response = seeded_client.post(f"{url}/items", json={"label": "旧平台"}, headers=headers)
        assert response.status_code == 201, response.text
        return response.json()["options"][-1]["value"]

    def create(account, platform):
        return create_order(
            seeded_db, order_type="HS", trade_date=date(2026, 1, 1), actor="pytest",
            account_snapshot={"game_account": account, "game_type": "game_01",
                              "channel_region": "fixture-channel", "game_password": "fixture-password"},
            form_extra={"business_responsible_ids": [1], "intermediary_platform": platform},
        )

    old = add_platform()
    order = create("before-delete", old)
    seeded_db.commit()
    assert _put_options(seeded_client, url, json={"options": []}, headers=headers).status_code == 200
    update_order(seeded_db, order.id, actor="pytest", note="更新备注", form_extra={"intermediary_platform": old})
    assert order.form_extra["intermediary_platform"] == old
    assert order.option_label_snapshot["intermediary_platform"] == "旧平台"
    with pytest.raises(Validation, match="已失效"):
        create("stale-draft", old)

    new = add_platform()
    assert new != old
    current = create("after-recreate", new)
    for invalid in (old, "未知编码"):
        with pytest.raises(Validation, match="已失效"):
            update_order(seeded_db, current.id, actor="pytest", form_extra={"intermediary_platform": invalid})
    assert current.form_extra["intermediary_platform"] == new
    seeded_db.commit()
    changed = seeded_client.patch(f"/api/orders/{current.id}/execution-edit", headers=headers, json={
        "events": [], "orders": [{"order_id": current.id, "expected": {"form_extra": {"intermediary_platform": new}},
                                  "form_extra": {"intermediary_platform": old}}],
    })
    assert changed.status_code == 422 and "已失效" in changed.text


def test_customer_field_option_disabled_state_round_trips(seeded_client, seeded_db, headers):
    created = seeded_client.post("/api/order-form-fields", headers=headers, json={
        "order_type_code": "CUSTOMER", "field_key": "test_level", "label": "等级",
        "field_type": "SELECT", "options": [{"value": "", "label": "甲"}],
    })
    assert created.status_code == 201, created.text
    field = created.json()
    original = field["options"]
    disabled = [{**original[0], "disabled": True}]
    saved = seeded_client.patch(f"/api/order-form-fields/{field['id']}", headers=headers,
                               json={"options": disabled, "expected_options": original})
    assert saved.status_code == 200, saved.text
    assert saved.json()["options"] == disabled
    enabled = seeded_client.patch(f"/api/order-form-fields/{field['id']}", headers=headers,
                                 json={"options": original, "expected_options": disabled})
    assert enabled.status_code == 200, enabled.text


def test_customer_field_default_round_trips_and_rejects_invalid_defaults(seeded_client, seeded_db, headers):
    created = seeded_client.post("/api/order-form-fields", headers=headers, json={
        "order_type_code": "CUSTOMER", "field_key": "test_default", "label": "等级",
        "field_type": "SELECT", "options": [{"value": "", "label": "甲"}, {"value": "", "label": "乙"}],
    })
    assert created.status_code == 201, created.text
    field = created.json()
    original = field["options"]
    options = [{**item, "is_default": index == 1} for index, item in enumerate(original)]
    url = f"/api/order-form-fields/{field['id']}"
    saved = seeded_client.patch(url, headers=headers, json={"options": options, "expected_options": original})
    assert saved.status_code == 200, saved.text
    assert saved.json()["options"] == options
    invalid = [{**item, "is_default": True} for item in options]
    assert seeded_client.patch(url, headers=headers, json={"options": invalid, "expected_options": options}).status_code == 422
    invalid = [{**item, "disabled": True} if item["is_default"] else item for item in options]
    assert seeded_client.patch(url, headers=headers, json={"options": invalid, "expected_options": options}).status_code == 422
