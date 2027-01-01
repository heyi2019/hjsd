"""AUDIT-01 audit 审计查询契约测试（BAS-05-03）。

既有测试只验证了审计留痕本身；本文件补查询端点的六个过滤维度
（对象类型/对象 ID/动作/操作人/起止日期）与分页，以及动作枚举端点。

注：`seed_foundation` 自身也会写入审计日志，因此断言一律走「按本用例专属
actor / entity_id 过滤后命中」而不是总数相等。
"""
from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import event, select

from app.shared.audit import record_audit
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog

TODAY = date.today()
MARK = "AUDIT-CONTRACT"  # 本文件专属标记，避免与种子审计混淆


def test_audit_pagination_validation_preserves_keys_and_translates_errors(seeded_client, headers):
    response = seeded_client.get("/api/audit-logs", headers=headers, params={"limit": 0, "offset": "bad"})
    assert response.status_code == 422
    errors = {item["field"]: item["msg"] for item in response.json()["details"]["errors"]}
    assert errors == {"limit": "不能小于 1", "offset": "请输入整数"}


def test_audit_routes_publish_typed_response_models(app):
    paths = app.openapi()["paths"]

    logs_schema = paths["/api/audit-logs"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
    actions_schema = paths["/api/audit-logs/actions"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
    entity_types_schema = paths["/api/audit-logs/entity-types"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]

    assert logs_schema["$ref"].endswith("/AuditLogListOut")
    assert actions_schema["$ref"].endswith("/AuditActionListOut")
    assert entity_types_schema["$ref"].endswith("/AuditEntityTypeListOut")
    params = {param["name"] for param in paths["/api/audit-logs"]["get"]["parameters"]}
    assert {"entity_types", "option_set_codes", "option_field_scopes"} <= params
    assert "include_option_sets" not in params
    stats = paths["/api/audit-logs/stats"]["get"]["responses"]["200"]["content"]["application/json"]
    assert stats["schema"]["$ref"].endswith("/AuditEntityStatsOut")


def _audit(seeded_db, *, action, actor, entity_id, entity_type="order"):
    record_audit(
        seeded_db,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        actor=actor,
        after={"mark": MARK},
    )
    seeded_db.flush()


class TestAuditLogApi:
    def test_lead_followup_audit_requires_lead_read_and_applies_owner_scope(self, seeded_client, seeded_db, headers, monkeypatch):
        """需求及人工跟进的审计正文、统计、编号候选共用需求查看权和归属范围。"""
        from app.core.security import CurrentUser
        from app.customers.profiles.customer_ops.writes import create_customer
        from app.settings.auth.session import get_current_user

        customer = create_customer(seeded_db, display_name="跟进权限客户", actor="admin")
        leads = []
        for owner in (9, 1):
            lead = seeded_client.post("/api/leads", headers=headers, json={
                "customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "找号", "owner_id": owner,
            }).json()
            result = seeded_client.post(f"/api/leads/{lead['id']}/followups",
                headers={**headers, "Idempotency-Key": f"scope-{owner}"},
                json={"expected_revision": lead["revision"], "note": f"跟进内容{owner}"})
            assert result.status_code == 201, result.text
            leads.append(lead)

        base = "/api/audit-logs"
        for grants, visible in (({"audit.read"}, []), ({"audit.read", "customer.read"}, []),
                                ({"audit.read", "lead.read"}, leads[:1])):
            identity = CurrentUser(id=9, username="operator", permissions=frozenset(grants), owner_scope="SELF")
            monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: identity)
            for kind, field in (("lead_followup", "id"), ("lead", "lead_no")):
                expected = [str(item[field]) for item in visible]
                result = seeded_client.get(base, params={"entity_type": kind}).json()
                assert [item["entity_id"] for item in result["items"]] == expected
                if kind == "lead_followup" and expected:
                    assert result["items"][0]["after"]["note"] == "跟进内容9"
                stats = seeded_client.get(base + "/stats", params={"entity_types": kind}).json()["items"][0]
                assert stats["count"] == len(expected)
                assert seeded_client.get(base + "/entity-ids", params={"entity_type": kind}).json()["items"] == expected

    def test_entity_number_options_filter_by_type_and_keyword(self, seeded_client, seeded_db, headers):
        for entity_type, entity_id in [("order", "HS0001"), ("order", "HS0001"), ("order", "HS0002"), ("customer", "HS0003"), ("Pool", "98765"), ("pool", "98766")]:
            _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="option-auditor", entity_id=entity_id, entity_type=entity_type)
        result = seeded_client.get("/api/audit-logs/entity-ids", params={"entity_type": "order", "q": "HS000"}, headers=headers)
        assert result.status_code == 200, result.text
        assert result.json()["items"] == ["HS0001", "HS0002"]
        pools = seeded_client.get("/api/audit-logs/entity-ids", params={"entity_type": "pool", "q": "9876"}, headers=headers)
        assert pools.json()["items"] == ["98765", "98766"]
        selected = seeded_client.get("/api/audit-logs", params={"entity_id": "HS0001", "actor": "option-auditor"}, headers=headers)
        assert selected.status_code == 200, selected.text
        assert [row["entity_id"] for row in selected.json()["items"]] == ["HS0001", "HS0001"]

    def test_actor_options_include_historical_accounts_without_duplicates(self, seeded_client, seeded_db, headers):
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="historical-operator", entity_id="1")
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="historical-operator", entity_id="2")
        response = seeded_client.get("/api/audit-logs/actors", headers=headers)
        assert response.status_code == 200, response.text
        actors = response.json()["items"]
        assert [item for item in actors if item["username"] == "historical-operator"] == [
            {"username": "historical-operator", "display_name": "historical-operator"}
        ]
        result = seeded_client.get("/api/audit-logs", headers=headers, params={"actor": "historical-operator"})
        assert {row["entity_id"] for row in result.json()["items"]} == {"1", "2"}

    def test_actor_options_respect_audit_and_payroll_permissions(self, seeded_client, seeded_db, headers, viewer_headers):
        from app.core.security import CurrentUser
        from app.core.tokens import build_access_token

        from app.business.orders.creation.create import create_order
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="admin")
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="visible-actor", entity_id=order.order_no)
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="payroll-only-actor", entity_id="2", entity_type="payroll_payment")
        finance = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], owner_scope="ALL")
        finance_headers = {"Authorization": f"Bearer {build_access_token(finance)}"}
        response = seeded_client.get("/api/audit-logs/actors", headers=finance_headers)
        assert response.status_code == 200, response.text
        names = {item["username"] for item in response.json()["items"]}
        assert "visible-actor" in names
        assert "payroll-only-actor" not in names
        admin_names = {item["username"] for item in seeded_client.get("/api/audit-logs/actors", headers=headers).json()["items"]}
        assert "payroll-only-actor" in admin_names
        assert seeded_client.get("/api/audit-logs/actors", headers=viewer_headers).status_code == 403
        hidden = seeded_client.get("/api/audit-logs/entity-ids", headers=finance_headers, params={"entity_type": "payroll_payment"})
        assert hidden.status_code == 200 and hidden.json()["items"] == []
        assert seeded_client.get("/api/audit-logs/entity-ids", headers=viewer_headers, params={"entity_type": "order"}).status_code == 403

    def test_entity_types_include_observed_legacy_values_without_duplicates(self, seeded_client, seeded_db, headers):
        for entity_type in ("legacy_stock", "legacy_stock", "Pool"):
            _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="type-auditor", entity_id="1", entity_type=entity_type)
        response = seeded_client.get("/api/audit-logs/entity-types", headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()["items"].count("legacy_stock") == 1
        assert "Pool" in response.json()["items"]
        rows = seeded_client.get("/api/audit-logs", headers=headers, params={"entity_type": "legacy_stock", "actor": "type-auditor"})
        assert rows.json()["total"] == 2

    def test_account_entity_type_filter_covers_both_capitalizations(self, seeded_client, seeded_db, headers):
        for entity_type, entity_id in [("Pool", "current"), ("pool", "historical"), ("option_set", "POOL_TYPE")]:
            _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="account-type-auditor", entity_id=entity_id, entity_type=entity_type)
        response = seeded_client.get("/api/audit-logs", headers=headers, params={"entity_types": "Pool,pool", "actor": "account-type-auditor"})
        assert response.status_code == 200, response.text
        assert {row["entity_id"] for row in response.json()["items"]} == {"current", "historical"}

    def test_customer_configuration_includes_customer_custom_choice_fields(self, seeded_client, seeded_db, headers):
        for scope, key, is_custom, field_type in [
            ("CUSTOMER", "favorite", True, "MULTI_SELECT"),
            ("CUSTOMER", "credit", True, "SELECT"),
            ("CUSTOMER", "name", False, "SELECT"),
            ("CUSTOMER", "note", True, "TEXT"),
            ("SALE", "favorite", True, "SELECT"),
        ]:
            record_audit(seeded_db, action=AuditAction.ORDER_FORM_FIELD_CHANGE, actor="customer-config-auditor",
                         entity_type="order_form_field", entity_id=f"{scope}.{key}",
                         after={"is_custom": is_custom, "field_type": field_type, "options": []})
        record_audit(seeded_db, action=AuditAction.ORDER_FORM_FIELD_CHANGE, actor="customer-config-auditor",
                     entity_type="order_form_field", entity_id="CUSTOMER.deleted",
                     before={"is_custom": True, "field_type": "SELECT", "options": []})
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="customer-config-auditor", entity_id="CUSTOMER_SOURCE", entity_type="option_set")
        result = seeded_client.get("/api/audit-logs", headers=headers, params={
            "option_set_codes": "CUSTOMER_SOURCE,LEAD_TYPE", "option_field_scopes": "CUSTOMER", "actor": "customer-config-auditor",
        })
        assert result.status_code == 200, result.text
        assert {row["entity_id"] for row in result.json()["items"]} == {"CUSTOMER.favorite", "CUSTOMER.credit", "CUSTOMER.deleted", "CUSTOMER_SOURCE"}

    def test_configuration_filter_combines_entity_types_and_dictionary_codes(self, seeded_client, seeded_db, headers):
        for entity_type, entity_id in [
            ("order_form_field", "CUSTOMER.level"),
            ("order_form_section_label", "CUSTOMER"),
            ("option_set", "CUSTOMER_SOURCE"),
            ("option_set", "LEAD_TYPE"),
            ("option_set", "POOL_TYPE"),
        ]:
            _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="config-auditor", entity_id=entity_id, entity_type=entity_type)

        params = {"entity_types": "order_form_field,order_form_section_label", "option_set_codes": "CUSTOMER_SOURCE,LEAD_TYPE", "actor": "config-auditor", "limit": 2}
        first = seeded_client.get("/api/audit-logs", params=params, headers=headers)
        second = seeded_client.get("/api/audit-logs", params={**params, "offset": 2}, headers=headers)
        assert first.status_code == second.status_code == 200
        assert first.json()["total"] == second.json()["total"] == 4
        assert {row["entity_id"] for row in first.json()["items"] + second.json()["items"]} == {
            "CUSTOMER.level", "CUSTOMER", "CUSTOMER_SOURCE", "LEAD_TYPE",
        }
        only_options = seeded_client.get("/api/audit-logs", params={"option_set_codes": "CUSTOMER_SOURCE,LEAD_TYPE", "actor": "config-auditor"}, headers=headers)
        assert {row["entity_id"] for row in only_options.json()["items"]} == {"CUSTOMER_SOURCE", "LEAD_TYPE"}
        by_id = seeded_client.get("/api/audit-logs", params={**params, "entity_id": "CUSTOMER_SOURCE"}, headers=headers)
        assert [row["entity_id"] for row in by_id.json()["items"]] == ["CUSTOMER_SOURCE"]
        empty = seeded_client.get("/api/audit-logs", params={"entity_types": "", "actor": "config-auditor"}, headers=headers)
        assert empty.status_code == 200 and empty.json()["total"] == 0

    def test_pool_filter_includes_only_its_option_set_with_pagination(self, seeded_client, seeded_db, headers, monkeypatch):
        # 用例收集与执行可能跨午夜，写入时间与过滤窗口使用同一天。
        monkeypatch.setattr("app.shared.audit.now_second", lambda: datetime.combine(TODAY, datetime.min.time()))
        for entity_type, entity_id, actor in [
            ("Pool", "pool-1", "pool-auditor"),
            ("option_set", "POOL_TYPE", "pool-auditor"),
            ("option_set", "CUSTOMER_SOURCE", "pool-auditor"),
            ("Pool", "pool-2", "another-auditor"),
        ]:
            _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor=actor, entity_id=entity_id, entity_type=entity_type)
        _audit(seeded_db, action=AuditAction.EVENT_POST, actor="pool-auditor", entity_id="pool-other-action", entity_type="Pool")

        params = {"entity_types": "Pool,pool", "option_set_codes": "POOL_TYPE", "actor": "pool-auditor", "action": "ORDER_CREATE", "from": TODAY.isoformat(), "to": TODAY.isoformat(), "limit": 1}
        first = seeded_client.get("/api/audit-logs", params=params, headers=headers)
        second = seeded_client.get("/api/audit-logs", params={**params, "offset": 1}, headers=headers)
        assert first.status_code == second.status_code == 200
        assert first.json()["total"] == second.json()["total"] == 2
        assert [(row["entity_type"], row["entity_id"]) for row in first.json()["items"] + second.json()["items"]] == [
            ("option_set", "POOL_TYPE"), ("Pool", "pool-1"),
        ]
        by_id = seeded_client.get("/api/audit-logs", params={**params, "entity_id": "POOL_TYPE"}, headers=headers)
        assert [(row["entity_type"], row["entity_id"]) for row in by_id.json()["items"]] == [("option_set", "POOL_TYPE")]
        pool_only = seeded_client.get("/api/audit-logs", params={"entity_type": "Pool", "actor": "pool-auditor", "action": "ORDER_CREATE"}, headers=headers)
        assert [row["entity_id"] for row in pool_only.json()["items"]] == ["pool-1"]

    def test_actor_display_name_preserves_account_filter(self, seeded_client, seeded_db, headers):
        from app.domain.users import User
        creator = seeded_db.get(User, 1)
        creator.display_name = "小轩"
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor=creator.username, entity_id=990001)
        response = seeded_client.get("/api/audit-logs", params={"actor": creator.username, "entity_id": 990001}, headers=headers)
        assert response.status_code == 200, response.text
        row = response.json()["items"][0]
        assert row["actor"] == creator.username
        assert row["actor_display_name"] == "小轩"
        by_name = seeded_client.get("/api/audit-logs", params={"actor": "小轩", "entity_id": 990001}, headers=headers)
        assert [item["id"] for item in by_name.json()["items"]] == [row["id"]]

    def test_request_id_is_propagated_to_audit_and_response_header(
        self, seeded_client, seeded_db, headers
    ):
        request_id = "audit-trace-20261017"
        response = seeded_client.post(
            "/api/pools",
            json={"name": "审计追踪池"},
            headers={**headers, "X-Request-ID": request_id},
        )
        assert response.status_code == 201, response.text
        assert response.headers["x-request-id"] == request_id

        log = seeded_db.scalar(
            select(AuditLog)
            .where(
                AuditLog.action == AuditAction.POOL_CREATE.value,
                AuditLog.request_id == request_id,
            )
            .order_by(AuditLog.id.desc())
        )
        assert log is not None

        listed = seeded_client.get(
            "/api/audit-logs",
            params={"entity_type": "Pool", "entity_id": log.entity_id},
            headers=headers,
        )
        assert listed.status_code == 200, listed.text
        assert listed.json()["items"][0]["request_id"] == request_id

    def test_query_filters_and_pagination(self, seeded_client, seeded_db, headers, monkeypatch):
        # 用例收集与执行可能跨午夜，写入时间与过滤窗口使用同一天。
        monkeypatch.setattr("app.shared.audit.now_second", lambda: datetime.combine(TODAY, datetime.min.time()))
        _audit(
            seeded_db, action=AuditAction.ORDER_CREATE, actor="alice",
            entity_id=990001,
        )
        _audit(
            seeded_db, action=AuditAction.EVENT_POST, actor="bob",
            entity_id=990002,
        )
        # 另一实体类型：用于证明 entity_type 过滤真的生效（而非返回全量）
        _audit(
            seeded_db, action=AuditAction.EVENT_POST, actor="carol",
            entity_id=990003, entity_type="ledger_probe",
        )

        # 动作过滤（action 入参统一转大写）
        by_action = seeded_client.get(
            "/api/audit-logs", params={"action": "event_post"}, headers=headers
        )
        assert by_action.status_code == 200, by_action.text
        assert "990002" in [item["entity_id"] for item in by_action.json()["items"]]
        assert "990001" not in [item["entity_id"] for item in by_action.json()["items"]]

        # 对象类型 → 只回 order 实体，ledger_probe 必须被排除
        by_type = seeded_client.get(
            "/api/audit-logs", params={"entity_type": "order"}, headers=headers
        )
        ids = [item["entity_id"] for item in by_type.json()["items"]]
        assert "990001" in ids and "990002" in ids
        assert "990003" not in ids

        # 对象 ID + 操作人（entity_id 是整型入参，字符串列按 SQLite 亲和性比较）
        by_entity = seeded_client.get(
            "/api/audit-logs", params={"entity_id": 990001}, headers=headers
        )
        assert [item["actor"] for item in by_entity.json()["items"]] == ["alice"]
        by_actor = seeded_client.get(
            "/api/audit-logs", params={"actor": "bob"}, headers=headers
        )
        assert [item["action"] for item in by_actor.json()["items"]] == [
            AuditAction.EVENT_POST.value
        ]

        # 时间范围只依赖本用例写入的日志
        windowed = seeded_client.get(
            "/api/audit-logs",
            params={"from": TODAY.isoformat(), "to": TODAY.isoformat()},
            headers=headers,
        )
        assert windowed.status_code == 200, windowed.text
        assert windowed.json()["total"] >= 2
        # 分页：limit=1 时只回一条，offset=1 起换下一批
        first_page = seeded_client.get(
            "/api/audit-logs",
            params={"actor": "bob", "limit": 1, "offset": 0},
            headers=headers,
        )
        assert len(first_page.json()["items"]) == 1
        second_page = seeded_client.get(
            "/api/audit-logs",
            params={"actor": "bob", "limit": 1, "offset": 1},
            headers=headers,
        )
        assert second_page.json()["items"] == []


    def test_actions_include_historical_records_and_can_filter_original_case(self, seeded_client, seeded_db, headers):
        _audit(seeded_db, action="IMPORT_MAP", actor="historical-auditor", entity_id="old-map")
        _audit(seeded_db, action="ROUTE_UPDATE", actor="historical-auditor", entity_id="old-route")
        _audit(seeded_db, action="legacy_custom_action", actor="historical-auditor", entity_id="old-custom")
        _audit(seeded_db, action="LEGACY_CUSTOM_ACTION", actor="historical-auditor", entity_id="upper-custom")
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="historical-auditor", entity_id="known")
        actions = seeded_client.get("/api/audit-logs/actions", headers=headers)
        assert actions.status_code == 200, actions.text
        assert AuditAction.PROFIT_ALLOCATION_SET.value in actions.json()["items"]
        assert AuditAction.ORDER_PROFIT_CHANGE.value in actions.json()["items"]
        assert {"ROUTE_UPDATE", "IMPORT_MAP"}.isdisjoint(actions.json()["items"])
        mapped = seeded_client.get("/api/audit-logs", headers=headers, params={"action": "IMPORT_MAP"})
        assert any(row["entity_id"] == "old-map" for row in mapped.json()["items"])
        assert "CASHFLOW_REVERSE" not in actions.json()["items"]
        old = seeded_client.get("/api/audit-logs", headers=headers, params={"action": "ROUTE_UPDATE"})
        assert any(row["entity_id"] == "old-route" for row in old.json()["items"])
        assert "legacy_custom_action" in actions.json()["items"]
        assert actions.json()["items"].count("ORDER_CREATE") == 1
        result = seeded_client.get("/api/audit-logs", headers=headers, params={"action": "legacy_custom_action", "actor": "historical-auditor"})
        assert result.status_code == 200, result.text
        assert [row["entity_id"] for row in result.json()["items"]] == ["old-custom"]
        upper = seeded_client.get("/api/audit-logs", headers=headers, params={"action": "LEGACY_CUSTOM_ACTION", "actor": "historical-auditor"})
        assert [row["entity_id"] for row in upper.json()["items"]] == ["upper-custom"]



class TestAuditStatsApi:
    """/audit-logs/stats：按 entity_type 汇总真实累计数。

    与审计列表一致，统计结果不受分页大小影响。
    """

    def test_count_is_real_total_not_page_size(self, seeded_client, seeded_db, headers):
        for index in range(3):
            _audit(
                seeded_db,
                action=AuditAction.ORDER_CREATE,
                actor="stats-actor",
                entity_id=98000 + index,
                entity_type="cfg_probe_count",
            )
        seeded_db.flush()

        # 列表 total 表示筛选后的总数，而非当前页行数
        listed = seeded_client.get(
            "/api/audit-logs",
            params={"entity_type": "cfg_probe_count", "limit": 1},
            headers=headers,
        )
        assert listed.status_code == 200, listed.text
        assert listed.json()["total"] == 3

        response = seeded_client.get(
            "/api/audit-logs/stats",
            params={"entity_types": "cfg_probe_count"},
            headers=headers,
        )
        assert response.status_code == 200, response.text
        row = response.json()["items"][0]
        assert row["entity_type"] == "cfg_probe_count"
        assert row["count"] == 3
        assert row["last_actor"] == "stats-actor"
        assert row["last_at"] is not None


    def test_stats_batch_query_preserves_order_duplicates_and_last_by_id(self, seeded_client, seeded_db, headers):
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="first", entity_id=1, entity_type="batch_a")
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="second", entity_id=2, entity_type="batch_a")
        _audit(seeded_db, action=AuditAction.ORDER_CREATE, actor="third", entity_id=3, entity_type="batch_b")
        latest = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "batch_a").order_by(AuditLog.id.desc()))
        latest.occurred_at = latest.occurred_at.replace(year=2000)
        seeded_db.flush()
        statements = []
        def track(_conn, _cursor, statement, _params, _context, _many):
            if "audit_logs" in statement.lower():
                statements.append(statement)
        connection = seeded_db.connection()
        event.listen(connection, "before_cursor_execute", track)
        try:
            result = seeded_client.get("/api/audit-logs/stats", headers=headers, params={"entity_types": "batch_b,batch_a,missing,batch_a"})
        finally:
            event.remove(connection, "before_cursor_execute", track)
        assert result.status_code == 200, result.text
        rows = result.json()["items"]
        assert [item["entity_type"] for item in rows] == ["batch_b", "batch_a", "missing", "batch_a"]
        assert [item["count"] for item in rows] == [1, 2, 0, 2]
        assert rows[1]["last_actor"] == "second" and rows[1]["last_at"].startswith("2000-")
        assert rows[1] == rows[3]
        assert rows[2]["last_actor"] is None and rows[2]["last_at"] is None
        assert len(statements) == 1

    def test_whitespace_and_empty_input_are_tolerated(self, seeded_client, seeded_db, headers):
        _audit(
            seeded_db,
            action=AuditAction.EVENT_POST,
            actor="ws-actor",
            entity_id=98010,
            entity_type="cfg_probe_ws",
        )
        seeded_db.flush()

        response = seeded_client.get(
            "/api/audit-logs/stats",
            params={"entity_types": " cfg_probe_ws , , "},
            headers=headers,
        )
        assert response.status_code == 200, response.text
        rows = response.json()["items"]
        # 空白会被 trim，空段被丢弃，因此只剩一个有效类型
        assert [row["entity_type"] for row in rows] == ["cfg_probe_ws"]
        assert rows[0]["count"] == 1

        empty = seeded_client.get("/api/audit-logs/stats", headers=headers)
        assert empty.status_code == 200, empty.text
        assert empty.json()["items"] == []


def test_restricted_audit_checks_both_cashflow_accounts(seeded_db):
    from app.core.security import CurrentUser
    from app.settings.audit.visibility import visible_audit
    from app.domain.trade_models.cashflow import Cashflow

    user = CurrentUser.build(id=999, username="limited", roles=["FINANCE"], pool_ids=frozenset({1}))
    for number in ("SR99990", "SR99991", "SR99992"):
        seeded_db.add(Cashflow(flow_no=number, pool_id=1, occurred_on=TODAY, direction="IN", category="OTHER",
                               accounting_attribute="OTHER_INCOME", source_type="MANUAL", amount=10,
                               created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    for key, start, end in [("SR99990", 1, 1), ("SR99991", 2, 1), ("SR99992", 1, 2)]:
        record_audit(seeded_db, action="CASHFLOW_UPDATE", entity_type="cashflow", entity_id=key,
                     before={"pool_id": start}, after={"pool_id": end}, actor="limited-test")
    stmt = select(AuditLog.entity_id).where(AuditLog.actor == "limited-test")
    assert seeded_db.scalars(visible_audit(seeded_db, stmt, user)).all() == ["SR99990"]


def test_transfer_audit_requires_both_accounts_even_without_pool_ids_in_snapshot(seeded_db):
    from dataclasses import replace
    from app.core.security import CurrentUser
    from app.finance.transfers.transfer_create import create_transfer
    from app.settings.audit.visibility import visible_audit

    transfer = create_transfer(seeded_db, source_pool_id=1, target_pool_id=2, amount="10",
                               occurred_on=TODAY, actor="seeduser1", operator_user_ids=[1])
    stmt = select(AuditLog.entity_id).where(AuditLog.entity_type == "transfer", AuditLog.entity_id == transfer["transfer_id"])
    user = CurrentUser.build(id=999, username="limited", roles=["FINANCE"], owner_scope="ALL")
    for pools in ((), (1,), (2,), (1, 2)):
        scoped = replace(user, pool_ids=frozenset(pools))
        assert seeded_db.scalars(visible_audit(seeded_db, stmt, scoped)).all() == (
            [transfer["transfer_id"]] if len(pools) == 2 else []
        )


def test_customer_audit_scope_checks_owner_and_preserves_historical_snapshots(seeded_db):
    from app.core.security import CurrentUser
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.settings.audit.visibility import audit_snapshot, visible_audit

    customer = create_customer(seeded_db, display_name="审计范围", owner_id=1, actor="admin")
    row = record_audit(seeded_db, actor="admin", action="CONTACT_WRITE", entity_type="customer",
                       entity_id=customer.customer_no, after={"phone": "13800000000"})
    restricted = CurrentUser.build(id=999, username="other", roles=["FINANCE"])
    own = CurrentUser.build(id=1, username="owner", roles=["FINANCE"])
    stmt = select(AuditLog).where(AuditLog.id == row.id)
    assert seeded_db.scalar(visible_audit(seeded_db, stmt, restricted)) is None
    assert seeded_db.scalar(visible_audit(seeded_db, stmt, own)) == row
    from dataclasses import replace
    assert audit_snapshot(own, row, row.after_json) == {}
    allowed = replace(own, permissions=own.permissions | {"customer.contact.read"})
    assert audit_snapshot(allowed, row, row.after_json) == {"phone": "13800000000"}
    assert row.after_json == {"phone": "13800000000"}
    batch = record_audit(seeded_db, actor="owner", action="ORDER_IMPORT", entity_type="order_import_batch",
                         after={"created": 1, "changed_rows": {"stocks": {"1": {"game_password": "private"}}}})
    assert audit_snapshot(own, batch, batch.after_json) == {"created": 1}
    assert batch.after_json["changed_rows"]["stocks"]["1"]["game_password"] == "private"


def test_wechat_sync_task_audit_follows_wechat_scope(seeded_db):
    from dataclasses import replace
    from app.core.security import CurrentUser
    from app.domain.wechat import WechatSyncTask
    from app.settings.audit.visibility import visible_audit

    task = WechatSyncTask(owner_id=1, request_key=MARK, device_id=MARK, account=MARK)
    seeded_db.add(task)
    seeded_db.flush()
    row = record_audit(seeded_db, actor=MARK, action=AuditAction.WECHAT_SYNC,
                       entity_type="wechat_sync_task", entity_id=task.id)
    stmt = select(AuditLog.id).where(AuditLog.id == row.id)
    user = CurrentUser.build(id=2, username="limited", roles=["FINANCE"], owner_scope="ALL")
    for uid, grants, allowed in ((2, {"wechat.read"}, False), (1, set(), False),
                                 (1, {"wechat.read"}, True), (2, {"wechat.read", "wechat.read.all"}, True)):
        scoped = replace(user, id=uid, permissions=frozenset({"audit.read"} | grants))
        assert seeded_db.scalar(visible_audit(seeded_db, stmt, scoped)) == (row.id if allowed else None)
