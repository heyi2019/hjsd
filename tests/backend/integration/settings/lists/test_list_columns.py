"""LIST-01 列表列显示配置（迁移 0051）：作用域清单、可见性与顺序保存。

口径：
- 列清单/中文名以 `app.settings.lists.scopes` 注册表为准，库记录 is_visible、sort_order 和 fixed；
- 缺行即默认可见（新增列无需数据迁移）；
- 所有列均可隐藏与调序（无锁定约束）；未知列仍拒绝写入。
"""
from __future__ import annotations

import pytest
from sqlalchemy import select

from integration.shared.query_counts import count_selects

from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.settings.lists.scopes import LIST_SCOPES, get_scope


def _registry(code: str):
    scope = get_scope(code)
    assert scope is not None
    return scope.columns


def _scope(client, headers, code: str) -> dict:
    response = client.get("/api/list-columns", headers=headers)
    assert response.status_code == 200, response.text
    return next(item for item in response.json() if item["code"] == code)


def _save(client, headers, code: str, items: list[dict]):
    return client.put(f"/api/list-columns/{code}", json={"items": items}, headers=headers)


@pytest.mark.parametrize("scope", ["CUSTOMER", "COUNTERPARTY"])
def test_cumulative_profit_is_configurable_independently_of_status(seeded_client, headers, scope):
    for show_profit in (True, False):
        response = _save(seeded_client, headers, scope, [
            {"column_key": "cumulative_profit", "is_visible": show_profit, "sort_order": 0, "fixed": "left"},
            {"column_key": "status", "is_visible": not show_profit, "sort_order": 10},
        ])
        assert response.status_code == 200, response.text
        columns = {item["key"]: item for item in _scope(seeded_client, headers, scope)["columns"]}
        assert columns["cumulative_profit"]["is_visible"] is show_profit
        assert columns["cumulative_profit"]["fixed"] == "left"
        assert columns["status"]["is_visible"] is not show_profit


def test_list_view_roundtrip_and_reset(seeded_client, headers, viewer_headers):
    url = "/api/list-columns/LEDGER/view"
    payload = {"page_size": 20, "sort_desc": False, "keywords": ["测试", "测试"],
               "widths": {"order_no": 160}, "marks": {"cost_amount": {"op": "gt", "value": "10", "color": "red"}}}
    assert seeded_client.put(url, headers=viewer_headers, json=payload).status_code == 403
    result = seeded_client.put(url, headers=headers, json=payload)
    assert result.status_code == 200, result.text
    expected = {**payload, "keywords": ["测试"]}
    assert result.json()["view"] == expected
    assert _save(seeded_client, headers, "LEDGER", [{"column_key": "order_no", "is_visible": True, "sort_order": 0}]).json()["view"] == expected
    for invalid in ({"widths": {"unknown": 100}}, {"widths": {"order_no": 59}}, {"page_size": 0},
                    {"marks": {"order_no": {"op": "lt", "value": "NaN", "color": "red"}}}):
        assert seeded_client.put(url, headers=headers, json=invalid).status_code == 422
    assert _scope(seeded_client, headers, "LEDGER")["view"] == expected
    assert seeded_client.delete("/api/list-columns/LEDGER", headers=headers).json()["view"] is None
    assert _scope(seeded_client, headers, "LEDGER")["view"] is None


def test_finder_training_page_size(seeded_client, headers):
    """找号训练卡片共用每页条数，不能添加表格列。"""
    code = "AI_FINDER_TRAINING"
    url = f"/api/list-columns/{code}"
    result = seeded_client.put(f"{url}/view", headers=headers, json={"page_size": 50})
    assert result.status_code == 200, result.text
    assert _scope(seeded_client, headers, code)["view"]["page_size"] == 50
    custom = seeded_client.post(f"{url}/custom", headers=headers, json={"field_key": "extra", "source_scope": "HS"})
    assert custom.status_code == 422 and "仅支持分页偏好" in custom.text
    assert seeded_client.delete(url, headers=headers).json()["view"] is None


def test_list_scopes_match_registry(seeded_client, headers, seeded_db):
    with count_selects(seeded_db) as queries:
        response = seeded_client.get("/api/list-columns", headers=headers)
    assert sum(n for (sql, _), n in queries.items() if "from list_column_configs" in sql.lower()) == 1
    assert response.status_code == 200, response.text
    payload = response.json()
    assert {item["code"] for item in payload} == {scope.code for scope in LIST_SCOPES}
    inventory = next(item for item in payload if item["code"] == "INVENTORY")
    scoped = seeded_client.get("/api/list-columns?scope=INVENTORY", headers=headers)
    assert scoped.json() == [inventory]
    assert seeded_client.get("/api/list-columns?scope=UNKNOWN", headers=headers).status_code == 404
    ledger = next(item for item in payload if item["code"] == "LEDGER")
    assert [column["key"] for column in ledger["columns"][:10]] == [
        "order_no", "customers", "account_game_type", "inventory_entry_at", "cost_amount",
        "sale_amount", "profit_base", "status", "allocation_status", "actions",
    ]
    assert any(column["key"] == "stock_no" for column in ledger["columns"])
    assert next(column for column in ledger["columns"] if column["key"] == "account_status")["label"] == "库存状态"
    # 缺行默认可见（不播种也能用）
    assert all(column["is_visible"] for column in ledger["columns"])
    assert ledger["columns"][0]["locked"] is False


def test_cashflow_settings_only_offer_columns_present_on_page(seeded_client, headers):
    columns = _scope(seeded_client, headers, "CASHFLOW")["columns"]
    keys = {column["key"] for column in columns}
    assert "pool_name" in keys
    assert "actions" not in keys


def test_retired_rebate_scope_is_not_exposed_and_historical_settings_remain(seeded_client, headers, seeded_db):
    from app.domain.lists import ListColumnConfig, ListCustomColumn

    historic = ListColumnConfig(scope="REBATE", column_key="amount", is_visible=False, sort_order=20,
                                created_by="pytest", updated_by="pytest")
    seeded_db.add(historic)
    seeded_db.add(ListCustomColumn(scope="REBATE", column_key="extra:legacy", label="旧配置", source_key="legacy",
                                   field_type="TEXT", created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    response = seeded_client.get("/api/list-columns", headers=headers)
    assert response.status_code == 200
    assert "REBATE" not in {scope["code"] for scope in response.json()}
    assert _save(seeded_client, headers, "REBATE", []).status_code == 404
    assert seeded_db.scalar(select(ListColumnConfig).where(ListColumnConfig.scope == "REBATE")).is_visible is False
    assert seeded_db.scalar(select(ListCustomColumn).where(ListCustomColumn.scope == "REBATE")).label == "旧配置"
    page = _scope(seeded_client, headers, "REBATE_DETAIL")
    assert any(column["key"] == "rebate_no" and column["is_visible"] for column in page["columns"])
    saved = _save(seeded_client, headers, "REBATE_DETAIL", [
        {"column_key": column["key"], "is_visible": column["key"] != "operator", "sort_order": index * 10}
        for index, column in enumerate(page["columns"])
    ])
    assert saved.status_code == 200, saved.text
    assert next(column for column in _scope(seeded_client, headers, "REBATE_DETAIL")["columns"] if column["key"] == "operator")["is_visible"] is False
    assert seeded_db.scalar(select(ListColumnConfig).where(ListColumnConfig.scope == "REBATE")).is_visible is False


def test_save_hides_column_and_reorders(seeded_client, headers, seeded_db):
    ledger = _scope(seeded_client, headers, "LEDGER")
    columns = ledger["columns"]
    # 关掉「库存状态」列，并把「入库时间」提到第一位，其余保持相对顺序
    rest = [column for column in columns if column["key"] not in {"account_status", "inventory_entry_at"}]
    inventory_entry_at = next(column for column in columns if column["key"] == "inventory_entry_at")
    hidden = next(column for column in columns if column["key"] == "account_status")
    ordered = [inventory_entry_at, *rest, hidden]
    items = [
        {
            "column_key": column["key"],
            "is_visible": False if column["key"] == "account_status" else column["is_visible"],
            "sort_order": index * 10,
        }
        for index, column in enumerate(ordered)
    ]

    response = _save(seeded_client, headers, "LEDGER", items)
    assert response.status_code == 200, response.text
    saved = response.json()
    assert [column["key"] for column in saved["columns"]][0] == "inventory_entry_at"
    by_key = {column["key"]: column for column in saved["columns"]}
    # 隐藏列仍出现在清单里（设置页要能重新打开），只是 is_visible=False
    assert by_key["account_status"]["is_visible"] is False

    # 再次读取：顺序与隐藏态已持久化
    reloaded = _scope(seeded_client, headers, "LEDGER")
    assert reloaded["columns"][0]["key"] == "inventory_entry_at"
    assert {column["key"]: column for column in reloaded["columns"]}["account_status"]["is_visible"] is False

    actions = [
        row.action
        for row in seeded_db.scalars(
            select(AuditLog).where(AuditLog.entity_type == "list_column_config")
        ).all()
    ]
    assert AuditAction.LIST_COLUMNS_UPDATE.value in actions




def test_unknown_column_rejected(seeded_client, headers):
    response = _save(
        seeded_client,
        headers,
        "LEDGER",
        [{"column_key": "not_a_column", "is_visible": True, "sort_order": 0}],
    )
    assert response.status_code == 422, response.text
    assert "列不属于该列表" in response.text


def test_save_fixed(seeded_client, headers):
    """固定列保存后持久化；显式传 null 表示取消固定。"""
    ledger = _scope(seeded_client, headers, "LEDGER")
    items = [
        {
            "column_key": column["key"],
            "is_visible": column["is_visible"],
            "sort_order": index * 10,
            "fixed": "left" if column["key"] == "order_no" else None,
        }
        for index, column in enumerate(ledger["columns"])
    ]
    response = _save(seeded_client, headers, "LEDGER", items)
    assert response.status_code == 200, response.text
    by_key = {column["key"]: column for column in response.json()["columns"]}
    assert by_key["order_no"]["fixed"] == "left"

    reloaded = {column["key"]: column for column in _scope(seeded_client, headers, "LEDGER")["columns"]}
    assert reloaded["order_no"]["fixed"] == "left"

    # 取消覆盖：传 null 后回到默认
    next(item for item in items if item["column_key"] == "order_no")["fixed"] = None
    cleared = _save(seeded_client, headers, "LEDGER", items)
    assert cleared.status_code == 200, cleared.text
    cleared_by_key = {column["key"]: column for column in cleared.json()["columns"]}
    assert cleared_by_key["order_no"]["fixed"] is None


@pytest.mark.parametrize("code", [s.code for s in LIST_SCOPES if any(c.key == "actions" for c in s.columns)])
def test_desktop_actions_default_unpin_hide_and_reset(seeded_client, headers, code):
    """桌面操作列缺省右固定，取消固定、隐藏可回读，恢复默认重新右固定。"""
    scope = _scope(seeded_client, headers, code)
    shared_with_h5 = {
        "LEDGER", "INVENTORY", "INSTALLMENT", "CUSTOMER", "COUNTERPARTY", "LEAD",
        "REBATE_DETAIL", "FUND_POOLS", "DEPOSITS", "RECONCILIATIONS",
    }
    assert scope["desktop_only"] == (code not in shared_with_h5)
    columns = scope["columns"]
    action_index = next(i for i, col in enumerate(columns) if col["key"] == "actions")
    assert columns[action_index]["is_visible"]
    expected = {"actions": "right"}
    if code in {"PAYROLL", "AI_USAGE"}:
        expected["user_name" if code == "PAYROLL" else "project"] = "left"
    assert {c["key"]: c["fixed"] for c in columns if c["fixed"]} == expected
    items = [
        {"column_key": col["key"], "is_visible": True, "sort_order": col["sort_order"], "fixed": None}
        for col in columns
    ]
    for visible in (True, False):
        items[action_index]["is_visible"] = visible
        response = _save(seeded_client, headers, code, items)
        assert response.status_code == 200, response.text
        saved = _scope(seeded_client, headers, code)["columns"][action_index]
        assert saved["fixed"] is None and saved["is_visible"] is visible

    reset = seeded_client.delete(f"/api/list-columns/{code}", headers=headers)
    assert reset.status_code == 200, reset.text
    assert reset.json()["columns"] == columns
    assert _scope(seeded_client, headers, code) == scope


def test_invalid_fixed_rejected(seeded_client, headers):
    """非法固定值由后端拒绝。"""
    base = {"column_key": "order_no", "is_visible": True, "sort_order": 0}
    bad_fixed = _save(seeded_client, headers, "LEDGER", [{**base, "fixed": "center"}])
    assert bad_fixed.status_code == 422, bad_fixed.text


def test_reset_restores_registry_default(seeded_client, headers, seeded_db):
    """恢复默认：清空配置行 → 回到注册表顺序 + 全列可见，并写 RESET 审计。"""
    ledger = _scope(seeded_client, headers, "LEDGER")
    items = [
        {
            "column_key": column["key"],
            "is_visible": False if column["key"] == "status" else column["is_visible"],
            "sort_order": index * 10,
        }
        for index, column in enumerate(reversed(ledger["columns"]))
    ]
    assert _save(seeded_client, headers, "LEDGER", items).status_code == 200
    assert [col["key"] for col in _scope(seeded_client, headers, "LEDGER")["columns"]] == [
        item["column_key"] for item in items
    ]

    response = seeded_client.delete("/api/list-columns/LEDGER", headers=headers)
    assert response.status_code == 200, response.text
    reset = response.json()
    assert [column["key"] for column in reset["columns"]] == [column.key for column in _registry("LEDGER")]
    assert all(column["is_visible"] for column in reset["columns"])
    assert {c["key"]: c["fixed"] for c in reset["columns"] if c["fixed"]} == {"actions": "right"}

    actions = [
        row.action
        for row in seeded_db.scalars(
            select(AuditLog).where(AuditLog.entity_type == "list_column_config")
        ).all()
    ]
    assert AuditAction.LIST_COLUMNS_RESET.value in actions

    # 幂等：已无配置时再重置也成功，且不再产生审计
    again = seeded_client.delete("/api/list-columns/LEDGER", headers=headers)
    assert again.status_code == 200, again.text
    assert again.json()["columns"] == reset["columns"]


def test_reset_unknown_scope_and_permission(seeded_client, headers, viewer_headers):
    """保存和重置列表配置均拒绝未知范围及无权限写入。"""
    items = [{"column_key": "order_no", "is_visible": True, "sort_order": 0}]
    for scope, auth, expected in (("NOT_A_LIST", headers, 404), ("LEDGER", viewer_headers, 403)):
        saved = _save(seeded_client, auth, scope, items)
        assert saved.status_code == expected, (scope, saved.text)
        reset = seeded_client.delete(f"/api/list-columns/{scope}", headers=auth)
        assert reset.status_code == expected, (scope, reset.text)


def test_stale_list_view_and_reset_rejected(seeded_client, headers):
    url = "/api/list-columns/LEDGER"
    original = _scope(seeded_client, headers, "LEDGER")
    auth = {**headers, "If-Match": original["revision"]}
    saved = seeded_client.put(url + "/view", headers=auth, json={"page_size": 50})
    assert saved.status_code == 200, saved.text
    assert seeded_client.put(url + "/view", headers=auth, json={"page_size": 10}).status_code == 409
    assert seeded_client.delete(url, headers=auth).status_code == 409
    assert _scope(seeded_client, headers, "LEDGER")["view"]["page_size"] == 50
