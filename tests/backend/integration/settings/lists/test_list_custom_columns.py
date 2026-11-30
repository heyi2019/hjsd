"""LIST-01 列表字段「新增自定义列」（迁移 0053）：候选字段、新增/删除、显示配置联动、审计。

口径：
- 候选 = 启用中的表单自定义字段（is_custom=1 & is_active=1） + 数据中已有值的键；
- 列键统一 `extra:{field_key}`，与注册表内置列隔离；
- 显示状态复用 list_column_configs：新增的列可隐藏/排序/列宽/固定；
- 恢复默认只清显示配置行，不删自定义列定义；删除必须显式 DELETE /custom/{key}。
"""
from __future__ import annotations

from datetime import date

from sqlalchemy import event, select

from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.parties import Customer
from app.domain.trade_models.order import Order
from app.domain.trade_models.form_config import OrderFormField
from app.settings.lists.services import configs, custom_columns, labels as list_labels


def _seed_custom_field(
    db,
    *,
    field_key: str = "vip_tag",
    label: str = "VIP 标签",
    scope: str = "CUSTOMER",
    field_type: str = "SELECT",
    options=None,
    is_active: bool = True,
) -> OrderFormField:
    row = OrderFormField(
        order_type_code=scope,
        field_key=field_key,
        label=label,
        field_type=field_type,
        options=options
        if options is not None
        else [{"value": "A", "label": "甲"}, {"value": "B", "label": "乙"}],
        flow_direction=None,
        required=False,
        required_when=None,
        is_active=is_active,
        sort_order=0,
        locked=False,
        is_custom=True,
        section="EXTRA",
        created_by="tester",
        updated_by="tester",
    )
    db.add(row)
    db.flush()
    return row


def _columns(client, headers, scope: str = "LEDGER") -> list[dict]:
    response = client.get("/api/list-columns", headers=headers)
    assert response.status_code == 200, response.text
    return next(item for item in response.json() if item["code"] == scope)["columns"]


def _audit_actions(db) -> list[str]:
    return [
        row.action
        for row in db.scalars(
            select(AuditLog).where(AuditLog.entity_type == "list_column_config")
        ).all()
    ]


def test_candidate_fields_only_active_custom(seeded_client, headers, seeded_db):
    _seed_custom_field(seeded_db, field_key="vip_tag", label="VIP 标签")
    _seed_custom_field(seeded_db, field_key="disabled_tag", label="停用", is_active=False)
    _seed_custom_field(seeded_db, field_key="level", label="等级", scope="HS", field_type="TEXT", options=[])

    response = seeded_client.get("/api/list-columns/custom-fields", headers=headers)
    assert response.status_code == 200, response.text
    rows = [row for row in response.json() if not row.get("data_only")]
    assert {row["field_key"] for row in rows} == {"vip_tag", "level"}
    vip = next(row for row in rows if row["field_key"] == "vip_tag")
    assert vip["scope_label"] == "客户建档"
    assert vip["options"] == [{"value": "A", "label": "甲"}, {"value": "B", "label": "乙"}]


def test_custom_column_uses_selected_form_when_keys_overlap(seeded_client, headers, seeded_db):
    _seed_custom_field(seeded_db, field_key="shared_choice", scope="HS", label="回收选项",
                       options=[{"value": "A", "label": "回收甲"}])
    selected = _seed_custom_field(seeded_db, field_key="shared_choice", scope="TH", label="提号选项",
                                  options=[{"value": "A", "label": "提号甲"}])
    response = seeded_client.post("/api/list-columns/LEDGER/custom", headers=headers,
                                  json={"field_key": "shared_choice", "source_scope": "TH"})
    assert response.status_code == 200, response.text
    column = next(item for item in response.json()["columns"] if item["key"] == "extra:shared_choice")
    assert column["label"] == "提号选项"
    assert column["value_labels"] == {"A": "提号甲"}
    other = seeded_client.post("/api/list-columns/CUSTOMER/custom", headers=headers,
                               json={"field_key": "shared_choice", "source_scope": "HS"})
    assert other.status_code == 200, other.text

    selected.options = [{"value": "A", "label": "提号甲"}, {"value": "B", "label": "提号乙"}]
    seeded_db.flush()
    labels = list_labels.get_value_labels(seeded_db, "LEDGER")
    assert labels["extra:shared_choice"] == {"A": "提号甲", "B": "提号乙"}
    all_scopes = seeded_client.get("/api/list-columns", headers=headers).json()
    columns = {scope["code"]: next(item for item in scope["columns"] if item["key"] == "extra:shared_choice")
               for scope in all_scopes if scope["code"] in {"LEDGER", "CUSTOMER"}}
    assert columns["LEDGER"]["value_labels"]["B"] == "提号乙"
    assert columns["CUSTOMER"]["value_labels"] == {"A": "回收甲"}


def test_ambiguous_historical_column_keeps_its_snapshot(seeded_db):
    from app.domain.lists import ListCustomColumn
    _seed_custom_field(seeded_db, field_key="shared_choice", scope="HS", options=[{"value": "A", "label": "回收"}])
    _seed_custom_field(seeded_db, field_key="shared_choice", scope="TH", options=[{"value": "B", "label": "提号"}])
    seeded_db.add(ListCustomColumn(scope="LEDGER", column_key="extra:shared_choice", source_key="shared_choice",
                                   label="历史列", field_type="SELECT", value_labels={"OLD": "原值"}))
    seeded_db.flush()
    assert list_labels.get_value_labels(seeded_db, "LEDGER")["extra:shared_choice"] == {"OLD": "原值"}


def test_historical_column_can_bind_source_without_losing_settings(seeded_client, headers, viewer_headers, seeded_db):
    from app.domain.lists import ListColumnConfig, ListCustomColumn
    _seed_custom_field(seeded_db, field_key="shared_choice", scope="TH", options=[{"value": "B", "label": "提号"}, {"value": "A", "label": "提号甲"}])
    _seed_custom_field(seeded_db, field_key="shared_choice", scope="HS", options=[{"value": "C", "label": "回收"}, {"value": "A", "label": "回收甲"}])
    _seed_custom_field(seeded_db, field_key="shared_choice", scope="DG", field_type="TEXT", options=[])
    seeded_db.add(ListCustomColumn(scope="LEDGER", column_key="extra:shared_choice", source_key="shared_choice",
                                   label="历史列", field_type="SELECT", value_labels={"OLD": "原值", "A": "历史甲"}))
    seeded_db.add(ListColumnConfig(scope="LEDGER", column_key="extra:shared_choice", is_visible=False,
                                   sort_order=40, fixed="left"))
    seeded_db.flush()
    forbidden = seeded_client.put("/api/list-columns/LEDGER/custom/extra:shared_choice/source", headers=viewer_headers,
                                 json={"source_scope": "TH"})
    assert forbidden.status_code == 403
    invalid = seeded_client.put("/api/list-columns/LEDGER/custom/extra:shared_choice/source", headers=headers,
                               json={"source_scope": "DG"})
    assert invalid.status_code == 422
    assert "类型" in invalid.text
    result = seeded_client.put("/api/list-columns/LEDGER/custom/extra:shared_choice/source", headers=headers,
                               json={"source_scope": "TH"})
    assert result.status_code == 200, result.text
    column = next(item for item in result.json()["columns"] if item["key"] == "extra:shared_choice")
    assert column["source_scope"] == "TH"
    assert column["field_type"] == "SELECT"
    assert column["value_labels"] == {"OLD": "原值", "A": "提号甲", "B": "提号"}
    assert column["label"] == "历史列" and not column["is_visible"] and column["fixed"] == "left"
    changed = seeded_client.put("/api/list-columns/LEDGER/custom/extra:shared_choice/source", headers=headers,
                                json={"source_scope": "HS"})
    assert changed.status_code == 200, changed.text
    changed_column = next(item for item in changed.json()["columns"] if item["key"] == "extra:shared_choice")
    assert changed_column["value_labels"] == {"OLD": "原值", "A": "回收甲", "B": "提号", "C": "回收"}
    assert changed_column["label"] == "历史列" and not changed_column["is_visible"]
    audits = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_id == "LEDGER.extra:shared_choice").order_by(AuditLog.id)).all()
    assert audits[-1].before_json["value_labels"]["A"] == "提号甲"
    assert audits[-1].after_json["value_labels"]["A"] == "回收甲"


def test_data_only_keys_become_candidates_and_addable(seeded_client, headers, seeded_db):
    """数据里实际有值但无字段定义的键（如 qa500_note）也应能选为列。"""
    seeded_db.add_all([
        Order(
            order_no="HS9901",
            order_type="HS",
            trade_date=date(2026, 1, 1),
            form_extra={"qa500_note": "补齐轮回填", "invalid-key": "忽略"},
            created_by="tester",
            updated_by="tester",
        ),
        Order(
            order_no="HS9903",
            order_type="HS",
            trade_date=date(2026, 1, 1),
            form_extra={"qa500_note": None},
            created_by="tester",
            updated_by="tester",
        ),
        Order(
            order_no="HS9904",
            order_type="HS",
            trade_date=date(2026, 1, 1),
            form_extra=["array_only"],
            created_by="tester",
            updated_by="tester",
        ),
        Customer(
            customer_no="CUS_TEST_EXTRA",
            display_name="候选字段客户",
            form_extra={"qa500_note": "客户值", "customer_only": None},
            created_by="tester",
            updated_by="tester",
        ),
    ])
    seeded_db.flush()

    statements = []

    def capture_query(_conn, _cursor, statement, _parameters, _context, _executemany):
        statements.append(" ".join(statement.lower().split()))

    bind = seeded_db.get_bind()
    event.listen(bind, "before_cursor_execute", capture_query)
    try:
        response = seeded_client.get("/api/list-columns/custom-fields", headers=headers)
        added = seeded_client.post(
            "/api/list-columns/LEDGER/custom",
            json={"source_scope": "DATA", "field_key": "qa500_note", "label": "补齐备注"},
            headers=headers,
        )
        customer_null = seeded_client.post(
            "/api/list-columns/CUSTOMER/custom",
            json={"source_scope": "DATA", "field_key": "customer_only"},
            headers=headers,
        )
        array_only = seeded_client.post(
            "/api/list-columns/LEDGER/custom",
            json={"source_scope": "DATA", "field_key": "array_only"},
            headers=headers,
        )
    finally:
        event.remove(bind, "before_cursor_execute", capture_query)

    assert response.status_code == 200, response.text
    data_rows = [row for row in response.json() if row.get("data_only")]
    qa = next(row for row in data_rows if row["field_key"] == "qa500_note")
    assert qa["scope"] == "DATA"
    assert qa["label"] == "qa500_note"
    assert qa["field_type"] == "TEXT"
    assert qa["row_count"] == 3
    assert qa["source_label"] == "订单 / 客户"
    assert not {"array_only", "invalid-key"} & {row["field_key"] for row in data_rows}
    assert customer_null.status_code == 200, customer_null.text
    assert array_only.status_code == 422, array_only.text
    assert not any(
        statement.startswith(("select orders.form_extra", "select customers.form_extra"))
        for statement in statements
    ), "候选汇总和字段存在性检查不应将全部扩展数据读入应用"

    assert added.status_code == 200, added.text
    custom = next(c for c in added.json()["columns"] if c["key"] == "extra:qa500_note")
    assert custom["label"] == "补齐备注"
    assert custom["source_key"] == "qa500_note"
    assert custom["value_labels"] is None  # 数据键无选项快照，按原值展示

    # 未启用且数据中不存在的键仍拒绝
    unknown = seeded_client.post(
        "/api/list-columns/LEDGER/custom", json={"source_scope": "DATA", "field_key": "no_such_field"}, headers=headers
    )
    assert unknown.status_code == 422, unknown.text


def test_data_only_key_prefers_definition_label(seeded_client, headers, seeded_db):
    """数据键若在字段定义表里有同 key 记录（哪怕停用），候选名用定义的 label。"""
    _seed_custom_field(seeded_db, field_key="legacy_note", label="历史备注", is_active=False)
    seeded_db.add(
        Order(
            order_no="HS9902",
            order_type="HS",
            trade_date=date(2026, 1, 2),
            form_extra={"legacy_note": "x"},
            created_by="tester",
            updated_by="tester",
        )
    )
    seeded_db.flush()

    response = seeded_client.get("/api/list-columns/custom-fields", headers=headers)
    legacy = next(
        row for row in response.json() if row.get("data_only") and row["field_key"] == "legacy_note"
    )
    assert legacy["label"] == "历史备注"


def test_add_custom_column_appends_with_source_and_value_labels(seeded_client, headers, seeded_db):
    _seed_custom_field(seeded_db)
    response = seeded_client.post(
        "/api/list-columns/LEDGER/custom",
        json={"source_scope": "CUSTOMER", "field_key": "vip_tag"},
        headers=headers,
    )
    assert response.status_code == 200, response.text
    columns = response.json()["columns"]
    custom = next(column for column in columns if column["key"] == "extra:vip_tag")
    assert custom["custom"] is True
    assert custom["source_key"] == "vip_tag"
    assert custom["label"] == "VIP 标签"
    assert custom["value_labels"] == {"A": "甲", "B": "乙"}
    assert custom["locked"] is False
    # 未配置时排在内置列之后
    assert columns[-1]["key"] == "extra:vip_tag"
    # 其它列表不受影响
    assert all(column["key"] != "extra:vip_tag" for column in _columns(seeded_client, headers, "INVENTORY"))


def test_custom_column_resolves_new_form_options_after_column_creation(seeded_client, headers, seeded_db):
    field = _seed_custom_field(seeded_db, field_key="custom_vip", scope="DG",
                               options=[{"value": "custom_vip_01", "label": "甲"}])
    added = seeded_client.post("/api/list-columns/LEDGER/custom", json={"source_scope": "DG", "field_key": "custom_vip"}, headers=headers)
    assert added.status_code == 200, added.text
    field.options = [{"value": "custom_vip_01", "label": "甲"}, {"value": "custom_vip_02", "label": "乙"}]
    seeded_db.commit()
    column = next(item for item in _columns(seeded_client, headers) if item["key"] == "extra:custom_vip")
    assert column["value_labels"]["custom_vip_02"] == "乙"


def test_existing_0002_custom_multi_select_without_snapshot_displays_labels(seeded_db):
    import csv
    import io
    import json
    from app.business.shared.order_detail.view.assembler import build_order_outputs
    from app.business.shared.order_detail.view.extras import build_detail_extras
    from app.domain.lists import ListCustomColumn
    from app.settings.lists.export import build_list_csv

    field = _seed_custom_field(seeded_db, field_key="old_features", label="历史标签", scope="HS",
                               field_type="MULTI_SELECT", options=[{"value": "old_features_01", "label": "甲"},
                                                                  {"value": "old_features_02", "label": "乙"}])
    seeded_db.add(ListCustomColumn(scope="LEDGER", column_key="extra:old_features", label="历史标签",
                                   source_key="old_features", source_scope="HS", field_type="MULTI_SELECT",
                                   value_labels={"旧甲": "甲", "旧乙": "乙"}))
    order = Order(order_no="HS9971", order_type="HS", trade_date=date(2026, 1, 1),
                  form_extra={"old_features": ["old_features_01", "old_features_02"]})
    seeded_db.add(order)
    seeded_db.flush()
    config = configs.get_config(seeded_db, "LEDGER")
    column = next(item for item in config["columns"] if item["key"] == "extra:old_features")
    assert column["value_labels"]["old_features_01"] == "甲"
    exported, _ = build_list_csv(seeded_db, "LEDGER", [{"order_no": order.order_no, "form_extra": order.form_extra}])
    row = next(csv.DictReader(io.StringIO(exported.lstrip("\ufeff"))))
    assert json.loads(row["历史标签"]) == ["甲", "乙"]
    views = build_order_outputs([order], order_extra_values={order.id: order.form_extra},
                                cashflows_by_order={}, customers_by_order={}, counterparties_by_order={},
                                rebates_by_order={}, events_by_order={})
    assert build_detail_extras(views, {"HS": {"old_features": field}})[0].value == "甲、乙"
    assert views[0].model_dump()["extra_values"]["old_features"] == ["old_features_01", "old_features_02"]
    assert "extra_fields" not in views[0].model_dump()


def test_order_detail_does_not_display_empty_multi_select(seeded_db):
    from app.business.shared.order_detail.view.assembler import build_order_outputs
    from app.business.shared.order_detail.view.extras import build_detail_extras

    field = _seed_custom_field(seeded_db, field_key="empty_tags", label="空标签", scope="HS", field_type="MULTI_SELECT")
    order = Order(order_no="HS9972", order_type="HS", trade_date=date(2026, 1, 1), form_extra={"empty_tags": []})
    seeded_db.add(order)
    seeded_db.flush()
    views = build_order_outputs([order], order_extra_values={order.id: order.form_extra},
                                cashflows_by_order={}, customers_by_order={}, counterparties_by_order={},
                                rebates_by_order={}, events_by_order={})
    assert build_detail_extras(views, {"HS": {"empty_tags": field}}) == []


def test_order_detail_multi_select_without_labels_displays_each_original_value(seeded_db):
    from app.business.shared.order_detail.view.assembler import build_order_outputs
    from app.business.shared.order_detail.view.extras import build_detail_extras

    order = Order(order_no="HS9973", order_type="HS", trade_date=date(2026, 1, 1),
                  form_extra={"unknown_tags": ["old_a", "old_b"]})
    seeded_db.add(order)
    seeded_db.flush()
    views = build_order_outputs([order], order_extra_values={order.id: order.form_extra},
                                cashflows_by_order={}, customers_by_order={},
                                counterparties_by_order={}, rebates_by_order={}, events_by_order={})
    assert build_detail_extras(views, {})[0].value == "old_a、old_b"


def test_add_custom_column_with_custom_label(seeded_client, headers, seeded_db):
    _seed_custom_field(seeded_db)
    response = seeded_client.post(
        "/api/list-columns/CUSTOMER/custom",
        json={"source_scope": "CUSTOMER", "field_key": "vip_tag", "label": "会员等级标签"},
        headers=headers,
    )
    assert response.status_code == 200, response.text
    custom = next(c for c in response.json()["columns"] if c["key"] == "extra:vip_tag")
    assert custom["label"] == "会员等级标签"


def test_add_custom_column_rejects_duplicate_unknown_field_and_scope(seeded_client, headers, seeded_db):
    _seed_custom_field(seeded_db)
    url = "/api/list-columns/LEDGER/custom"
    assert seeded_client.post(url, json={"source_scope": "CUSTOMER", "field_key": "vip_tag"}, headers=headers).status_code == 200
    duplicate = seeded_client.post(url, json={"source_scope": "CUSTOMER", "field_key": "vip_tag"}, headers=headers)
    assert duplicate.status_code == 409, duplicate.text

    unknown = seeded_client.post(url, json={"source_scope": "DATA", "field_key": "no_such_field"}, headers=headers)
    assert unknown.status_code == 422, unknown.text

    bad_scope = seeded_client.post(
        "/api/list-columns/NOT_A_LIST/custom", json={"source_scope": "CUSTOMER", "field_key": "vip_tag"}, headers=headers
    )
    assert bad_scope.status_code == 404, bad_scope.text


def test_add_custom_column_requires_permission(seeded_client, viewer_headers, seeded_db):
    _seed_custom_field(seeded_db)
    response = seeded_client.post(
        "/api/list-columns/LEDGER/custom",
        json={"source_scope": "CUSTOMER", "field_key": "vip_tag"},
        headers=viewer_headers,
    )
    assert response.status_code == 403, response.text


def test_save_allows_custom_column_position_and_visibility(seeded_client, headers, seeded_db):
    _seed_custom_field(seeded_db)
    assert seeded_client.post(
        "/api/list-columns/LEDGER/custom", json={"source_scope": "CUSTOMER", "field_key": "vip_tag"}, headers=headers
    ).status_code == 200
    columns = _columns(seeded_client, headers)
    # 把自定义列提到第一位并隐藏
    ordered = [next(c for c in columns if c["key"] == "extra:vip_tag"), *[c for c in columns if c["key"] != "extra:vip_tag"]]
    items = [
        {
            "column_key": column["key"],
            "is_visible": column["key"] != "extra:vip_tag",
            "sort_order": index * 10,
        }
        for index, column in enumerate(ordered)
    ]
    saved = seeded_client.put("/api/list-columns/LEDGER", json={"items": items}, headers=headers)
    assert saved.status_code == 200, saved.text
    by_key = {c["key"]: c for c in saved.json()["columns"]}
    assert by_key["extra:vip_tag"]["is_visible"] is False
    assert saved.json()["columns"][0]["key"] == "extra:vip_tag"
    assert by_key["extra:vip_tag"]["custom"] is True


def test_reset_keeps_custom_column_definition(seeded_client, headers, seeded_db):
    _seed_custom_field(seeded_db)
    seeded_client.post(
        "/api/list-columns/LEDGER/custom", json={"source_scope": "CUSTOMER", "field_key": "vip_tag"}, headers=headers
    )
    columns = _columns(seeded_client, headers)
    items = [
        {"column_key": c["key"], "is_visible": c["key"] != "extra:vip_tag", "sort_order": i * 10}
        for i, c in enumerate(columns)
    ]
    assert seeded_client.put("/api/list-columns/LEDGER", json={"items": items}, headers=headers).status_code == 200

    reset = seeded_client.delete("/api/list-columns/LEDGER", headers=headers)
    assert reset.status_code == 200, reset.text
    reset_columns = reset.json()["columns"]
    custom = next(c for c in reset_columns if c["key"] == "extra:vip_tag")
    assert custom["is_visible"] is True  # 显示状态回默认
    assert custom["source_key"] == "vip_tag"  # 定义保留


def test_remove_custom_column(seeded_client, headers, viewer_headers, seeded_db):
    _seed_custom_field(seeded_db)
    seeded_client.post(
        "/api/list-columns/LEDGER/custom", json={"source_scope": "CUSTOMER", "field_key": "vip_tag"}, headers=headers
    )
    url = "/api/list-columns/LEDGER/custom/extra:vip_tag"
    assert seeded_client.delete(url, headers=viewer_headers).status_code == 403

    removed = seeded_client.delete(url, headers=headers)
    assert removed.status_code == 200, removed.text
    assert all(c["key"] != "extra:vip_tag" for c in removed.json()["columns"])
    assert all(c["key"] != "extra:vip_tag" for c in _columns(seeded_client, headers))

    assert seeded_client.delete(url, headers=headers).status_code == 404


def test_custom_column_writes_audit_actions(seeded_client, headers, seeded_db):
    _seed_custom_field(seeded_db)
    seeded_client.post(
        "/api/list-columns/LEDGER/custom", json={"source_scope": "CUSTOMER", "field_key": "vip_tag"}, headers=headers
    )
    seeded_client.delete("/api/list-columns/LEDGER/custom/extra:vip_tag", headers=headers)
    actions = _audit_actions(seeded_db)
    assert AuditAction.LIST_COLUMN_ADD.value in actions
    assert AuditAction.LIST_COLUMN_REMOVE.value in actions


def test_value_labels_include_custom_column(seeded_db):
    _seed_custom_field(seeded_db)
    custom_columns.add_custom_column(
        seeded_db, "LEDGER", field_key="vip_tag", source_scope="CUSTOMER", label=None, actor="tester"
    )
    labels = list_labels.get_value_labels(seeded_db, "LEDGER")
    assert labels["extra:vip_tag"] == {"A": "甲", "B": "乙"}
