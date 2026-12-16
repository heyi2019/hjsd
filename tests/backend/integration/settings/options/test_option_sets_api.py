"""MASTER-01 T20 / 选项词典（option_sets）API：只读查询 + 管理端点 + 死枚举防改。"""
from __future__ import annotations

import pytest
pytestmark = pytest.mark.db

from app.settings.field_definitions.catalog_seed import seed_catalog
from app.domain.options import OptionSet
from sqlalchemy import event, select
from app.domain.trade_models.form_config import OrderFormField

OPTION_SETS = "/api/option-sets"


@pytest.mark.parametrize("code", ["WORKBENCH_DAY_SCHEDULE", "WORKBENCH_DAY_IMAGE_PREDAWN", "WORKBENCH_DAY_IMAGE_MORNING",
                                  "WORKBENCH_DAY_IMAGE_NOON", "WORKBENCH_DAY_IMAGE_AFTERNOON", "WORKBENCH_DAY_IMAGE_EVENING"])
def test_workbench_day_schedule_is_private_to_its_dedicated_api(client, db, headers, code):
    """通用字典接口不得抢占、展示或修改工作台时段。"""
    url = f"{OPTION_SETS}/{code}"
    assert client.post(OPTION_SETS, headers=headers, json={"code": code, "label": "抢占"}).status_code == 422
    db.add(OptionSet(code=code, label="工作台时段", group="SYSTEM", editable=False, options=[]))
    db.flush()
    items = client.get(OPTION_SETS, headers=headers).json()["items"]
    assert all(item["code"] != code for item in items)
    assert client.get(url, headers=headers).status_code == 404
    assert client.put(url, headers=headers, json={"label": "修改"}).status_code == 422
    assert client.post(f"{url}/items", headers=headers, json={"label": "新增"}).status_code == 422
    assert client.delete(url, headers=headers).status_code == 422


def test_option_set_list_remains_usable_after_ai_finder_data_is_saved(client, headers, viewer_headers, db):
    # 尚未清理的历史库同样不可经通用字典列表泄漏，或影响普通选项反序列化。
    for code in ("AI_FINDER_GLOSSARY", "AI_FINDER_GLOSSARY_CANDIDATES"):
        db.add(OptionSet(code=code, label="历史记录", group="SYSTEM", editable=False,
                         options=[{"alias": "猴哥", "canonical": "孙悟空"}]))
    db.flush()
    assert client.post("/api/ai-finder/samples", headers=headers, json={
        "requirement": "王者要猴哥", "expected": {"game": "王者荣耀"}, "purpose": "train",
    }).status_code == 200
    assert client.post(OPTION_SETS, headers=headers, json={
        "code": "PUBLIC_TEST", "label": "普通词典", "options": [{"value": "A", "label": "选项 A"}],
    }).status_code == 201

    for params in ({}, {"group": "SYSTEM"}, {"editable": False}):
        response = client.get(OPTION_SETS, headers=viewer_headers, params=params)
        assert response.status_code == 200, response.text
        codes = {item["code"] for item in response.json()["items"]}
        assert not codes.intersection({"AI_FINDER_GLOSSARY", "AI_FINDER_GLOSSARY_CANDIDATES", "AI_FINDER_SAMPLES"})
        if not params:
            assert "PUBLIC_TEST" in codes

    samples = client.get("/api/ai-finder/samples", headers=headers).json()["items"]
    assert samples[0]["requirement"] == "王者要猴哥"


@pytest.mark.parametrize("code", ["AI_FINDER_GLOSSARY", "AI_FINDER_GLOSSARY_CANDIDATES"])
def test_ai_finder_records_are_protected_from_generic_dictionary_api(client, db, headers, code):
    original = [{"alias": "猴哥", "canonical": "孙悟空", "game": "王者荣耀", "type": "hero"}]
    db.add(OptionSet(code=code, label="AI 内部配置", group="SYSTEM", editable=False, options=original))
    db.commit()
    url = f"{OPTION_SETS}/{code}"
    assert client.get(url, headers=headers).status_code == 404
    assert client.put(url, headers=headers, json={"label": "被篡改"}).status_code == 422
    assert client.post(f"{url}/items", headers=headers, json={"label": "无关选项"}).status_code == 422
    assert client.delete(url, headers=headers).status_code == 422
    row = db.scalar(select(OptionSet).where(OptionSet.code == code).execution_options(populate_existing=True))
    assert row.label == "AI 内部配置" and row.options == original


@pytest.mark.parametrize("code", ["AI_FINDER_GLOSSARY", "AI_FINDER_GLOSSARY_CANDIDATES"])
def test_generic_dictionary_api_cannot_create_reserved_ai_finder_code(client, headers, code):
    response = client.post(OPTION_SETS, headers=headers, json={"code": code, "label": "普通词典"})
    assert response.status_code == 422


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


def test_missing_builtin_enum_cannot_be_recreated_with_arbitrary_values(client, headers):
    response = client.post(OPTION_SETS, json={"code": "ORDER_STATUS", "label": "订单状态", "options": [{"value": "FAKE", "label": "错误"}]}, headers=headers)
    assert response.status_code == 422


def test_seed_catalog_batches_lookups_and_preserves_existing_configuration(seeded_db):
    from app.domain.foundation import DocumentSequence
    from app.shared.options.option_archive import archive_option_items
    from app.shared.options.option_codes import option_sequence_key

    seed_catalog(seeded_db, actor="pytest")
    dictionary = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "CUSTOMER_SOURCE"))
    field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "LEAD", OrderFormField.field_key == "target"))
    source_field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "HS", OrderFormField.field_key == "customer_source"))
    dictionary.label = "管理员名称"
    dictionary.options = [{"value": "user_source", "label": "自定义来源"}]
    source_field.options = [{"value": "user_source", "label": "自定义来源"}]
    field.label = "管理员目标名称"
    archive_option_items(seeded_db, "CUSTOMER_SOURCE", [
        {"value": "customer_source_37", "label": "历史来源"},
    ], actor="pytest")
    # 旧库即便误将业务字典说明设为可编辑，也不能分配普通选项编码。
    seeded_db.add(OptionSet(code="BUSINESS_DICTIONARY_TEXT", label="业务字典说明", editable=True, options=[]))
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
    assert len(queries) <= 2, f"配置种子应复用已经加载的字典和表单字段: {len(queries)}"
    counters = dict(seeded_db.execute(select(DocumentSequence.sequence_key, DocumentSequence.current_value)).all())
    assert counters[option_sequence_key("option-set:CUSTOMER_SOURCE")] == 37
    assert option_sequence_key("option-set:BUSINESS_DICTIONARY_TEXT") not in counters
    assert dictionary.label == "管理员名称" and field.label == "管理员目标名称"
    assert dictionary.options == [{"value": "user_source", "label": "自定义来源"}]
    assert source_field.options == [{"value": "user_source", "label": "自定义来源"}]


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


def test_period_change_preserves_payroll_current_period_until_next_boundary(seeded_client, seeded_db, headers):
    from datetime import date, timedelta
    from app.domain.payroll import PayrollPeriodPolicy
    from app.shared.business_period import business_period
    seed_catalog(seeded_db, actor="pytest")
    seeded_db.commit()
    today = date.today()
    old_start, old_end = business_period(today, 16)
    result = _put_options(seeded_client, f"{OPTION_SETS}/BUSINESS_PERIOD",
                          json={"options": [{"value": "start_day", "label": "1"}]}, headers=headers)
    assert result.status_code == 200, result.text
    records = seeded_db.scalars(select(PayrollPeriodPolicy).order_by(PayrollPeriodPolicy.effective_from)).all()
    assert [(record.effective_from, record.start_day) for record in records] == [(date(1, 1, 1), 16), (old_end + timedelta(days=1), 1)]
    result = seeded_client.get(f"/api/payroll/periods/{old_start.isoformat()}", headers=headers)
    assert result.status_code == 200, result.text
    assert result.json()["period_end"] == old_end.isoformat()


def test_period_change_rejects_existing_future_payroll(seeded_client, seeded_db, headers):
    from datetime import date, timedelta
    from app.domain.payroll import PayrollStatement
    from app.shared.business_period import business_period
    seed_catalog(seeded_db, actor="pytest")
    seeded_db.flush()
    _, end = business_period(date.today(), 16)
    seeded_db.add(PayrollStatement(month=end + timedelta(days=1), user_id=1,
                                   created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    result = _put_options(seeded_client, f"{OPTION_SETS}/BUSINESS_PERIOD",
                          json={"options": [{"value": "start_day", "label": "1"}]}, headers=headers)
    assert result.status_code == 422


def test_repeated_start_day_changes_replace_pending_payroll_policy(seeded_client, seeded_db, headers):
    from datetime import date, timedelta
    from app.domain.payroll import PayrollPeriodPolicy
    from app.shared.business_period import business_period
    seed_catalog(seeded_db, actor="pytest")
    seeded_db.commit()
    current_start, current_end = business_period(date.today(), 16)
    for day in ("1", "20"):
        response = _put_options(seeded_client, f"{OPTION_SETS}/BUSINESS_PERIOD",
                                json={"options": [{"value": "start_day", "label": day}]}, headers=headers)
        assert response.status_code == 200, response.text
    policies = seeded_db.scalars(select(PayrollPeriodPolicy).order_by(PayrollPeriodPolicy.effective_from)
                                 .execution_options(populate_existing=True)).all()
    assert [(row.effective_from, row.start_day) for row in policies] == [
        (date(1, 1, 1), 16), (current_end + timedelta(days=1), 20)]
    current = seeded_client.get(f"/api/payroll/periods/{current_start.isoformat()}", headers=headers)
    assert current.status_code == 200 and current.json()["period_end"] == current_end.isoformat()
    restored = _put_options(seeded_client, f"{OPTION_SETS}/BUSINESS_PERIOD",
                            json={"options": [{"value": "start_day", "label": "16"}]}, headers=headers)
    assert restored.status_code == 200, restored.text
    policies = seeded_db.scalars(select(PayrollPeriodPolicy).order_by(PayrollPeriodPolicy.effective_from)
                                 .execution_options(populate_existing=True)).all()
    assert [(row.effective_from, row.start_day) for row in policies] == [(date(1, 1, 1), 16)]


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
    deleted = client.delete(f"{OPTION_SETS}/GAME_TAG", headers=headers)
    assert deleted.status_code == 204
    assert client.get(f"{OPTION_SETS}/GAME_TAG", headers=headers).status_code == 404


def test_filter_by_group_and_editable(client, headers):
    client.post(OPTION_SETS, json={"code": "A1", "label": "A1", "group": "G1", "editable": True}, headers=headers)
    client.post(OPTION_SETS, json={"code": "B1", "label": "B1", "group": "G2", "editable": False}, headers=headers)

    only_editable = client.get(f"{OPTION_SETS}?editable=true", headers=headers).json()
    assert {i["code"] for i in only_editable["items"]} == {"A1"}

    only_g2 = client.get(f"{OPTION_SETS}?group=G2", headers=headers).json()
    assert {i["code"] for i in only_g2["items"]} == {"B1"}


@pytest.mark.parametrize("archive_kind", ["option", "game"])
def test_history_archives_cannot_be_edited_via_option_api(seeded_db, seeded_client, headers, archive_kind):
    from app.shared.games.game_references import GAME_REFERENCE_ARCHIVE, archive_game_references
    from app.shared.options.option_archive import OPTION_ITEM_ARCHIVE, archive_option_items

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


@pytest.mark.parametrize(("code", "changes"), [
    pytest.param("CUSTOM_TAG", [{"is_default": True}, {}], id="unsupported-default"),
    pytest.param("CUSTOM_TAG", [{"disabled": True}, {}], id="unsupported-disable"),
    pytest.param("COUNTERPARTY_TYPE", [{"is_default": True}, {"is_default": True}], id="multiple-defaults"),
    pytest.param("COUNTERPARTY_TYPE", [{"is_default": True, "disabled": True}, {}], id="disabled-default"),
    pytest.param("WECHAT_FOLLOWUP_STATUS", [{"value": "__KEEP__"}, {}], id="reserved-status"),
])
def test_option_set_create_and_update_apply_same_item_rules(client, headers, code, changes):
    url = f"{OPTION_SETS}/{code}"
    original = [{"value": "A", "label": "甲"}, {"value": "B", "label": "乙"}]
    invalid = [{**item, **change} for item, change in zip(original, changes)]
    metadata = {"code": code, "label": "测试"}
    rejected = client.post(OPTION_SETS, json={**metadata, "options": invalid}, headers=headers)
    assert rejected.status_code == 422, rejected.text
    assert client.get(url, headers=headers).status_code == 404

    created = client.post(OPTION_SETS, json={**metadata, "options": original}, headers=headers)
    assert created.status_code == 201, created.text
    update = client.put(url, json={"options": invalid, "expected_options": original}, headers=headers)
    assert update.status_code == 422, update.text
    assert update.json()["message"] == rejected.json()["message"]
    assert client.get(url, headers=headers).json()["options"] == original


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


def test_viewer_cannot_create(client, viewer_headers):
    resp = client.post(OPTION_SETS, json={"code": "X", "label": "X"}, headers=viewer_headers)
    assert resp.status_code == 403


def test_counterparty_type_can_reorder_without_changing_values(seeded_client, seeded_db, headers):
    seed_catalog(seeded_db, actor="pytest")
    url = "/api/option-sets/COUNTERPARTY_TYPE"
    before = seeded_client.get(url, headers=headers).json()["options"]
    response = seeded_client.put(url, json={"options": list(reversed(before)), "expected_options": before}, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["options"] == list(reversed(before))
    # 已有档案使用的类型不允许删除：先建一个使用待删类型的合作方，再尝试删除。
    from app.customers.counterparty.counterparties import create_counterparty
    create_counterparty(seeded_db, display_name="类型占用测试", type=before[-1]["value"], actor="pytest")
    removed = seeded_client.put(url, json={"options": before[:-1], "expected_options": list(reversed(before))}, headers=headers)
    assert removed.status_code == 422
    assert "已有档案使用" in removed.text


def test_counterparty_type_can_be_disabled_without_changing_codes(seeded_client, seeded_db, headers):
    seed_catalog(seeded_db, actor="pytest")
    url = "/api/option-sets/COUNTERPARTY_TYPE"
    before = seeded_client.get(url, headers=headers).json()["options"]
    options = [{**before[0], "disabled": True}, *before[1:]]
    result = seeded_client.put(url, json={"options": options, "expected_options": before}, headers=headers)
    assert result.status_code == 200, result.text
    assert result.json()["options"] == options


def test_counterparty_type_default_must_be_unique_and_enabled(seeded_client, seeded_db, headers):
    seed_catalog(seeded_db, actor="pytest")
    url = "/api/option-sets/COUNTERPARTY_TYPE"
    before = seeded_client.get(url, headers=headers).json()["options"]
    options = [{**item, "is_default": index == 1} for index, item in enumerate(before)]
    result = seeded_client.put(url, json={"options": options, "expected_options": before}, headers=headers)
    assert result.status_code == 200, result.text
    invalid = [{**item, "is_default": True} for item in options]
    assert seeded_client.put(url, json={"options": invalid, "expected_options": options}, headers=headers).status_code == 422
    invalid = [{**item, "disabled": True} if item.get("is_default") else item for item in options]
    assert seeded_client.put(url, json={"options": invalid, "expected_options": options}, headers=headers).status_code == 422


def test_pool_status_uses_enabled_disabled_labels(seeded_client, seeded_db, headers):
    seed_catalog(seeded_db, actor="pytest")
    response = seeded_client.get("/api/option-sets/POOL_STATUS", headers=headers)
    assert response.status_code == 200
    assert {item["value"]: item["label"] for item in response.json()["options"]} == {"ACTIVE": "启用", "DISABLED": "停用"}
