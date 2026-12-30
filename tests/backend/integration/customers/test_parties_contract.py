"""PARTY-01 parties 客户/合作方契约测试（CUS-01 / BAS-02-05 / BAS-04）。

与 test_parties.py 的分工：既有文件已覆盖编号域、联系方式原值输出、停用/合并参与方校验、
合并迁移主路径、字段停用保留历史值、以及创建客户/合作方/字段端点；
本文件补建单必填校验、查重空条件、查询三过滤+作用域、
客户更新（含已合并冲突与联系方式审计分流）、状态机 MERGED 守卫、
合并同源/已合并/重复角色去重、合作方查询与更新、字段定义三项校验与停用过滤、
表单扩展字段覆写，以及 7 个未测路由端点。
"""
from __future__ import annotations
from unittest import mock
import pytest
from sqlalchemy import select
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.enums import (
    AuditAction)
from app.domain.foundation import AuditLog
from app.customers.profiles.customer_ops.writes import create_customer

CUSTOMERS = "/api/customers"
COUNTERPARTIES = "/api/counterparties"


def _scoped_user() -> CurrentUser:
    """非 admin、SELF 作用域用户（可见集只有自己）。"""
    return CurrentUser.build(
        id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
    )

def _customer(seeded_db, name: str, **kwargs):
    return create_customer(seeded_db, display_name=name, actor="pytest", **kwargs)

def _audit_actions(seeded_db, action: AuditAction) -> list[str]:
    rows = seeded_db.scalars(
        select(AuditLog).where(AuditLog.action == action.value)
    ).all()
    return [row.entity_id for row in rows]

def test_customer_http_create_list_update_and_disable(seeded_client, headers):
    created = seeded_client.post(CUSTOMERS, headers=headers, json={"display_name": "接口闭环客户"})
    assert created.status_code == 201, created.text
    customer = created.json()["customer"]
    assert customer["status"] == "ACTIVE"
    customer_id = customer["id"]

    listing = seeded_client.get(CUSTOMERS, headers=headers)
    assert listing.status_code == 200
    assert any(item["id"] == customer_id and item["display_name"] == "接口闭环客户" for item in listing.json()["items"])

    changed = seeded_client.patch(f"{CUSTOMERS}/{customer_id}", headers=headers, json={"display_name": "接口闭环客户_改", "expected_revision": customer["revision"]})
    assert changed.status_code == 200, changed.text
    assert changed.json()["display_name"] == "接口闭环客户_改"
    reread = seeded_client.get(f"{CUSTOMERS}/{customer_id}", headers=headers)
    assert reread.status_code == 200
    assert reread.json()["display_name"] == "接口闭环客户_改"

    disabled = seeded_client.patch(f"{CUSTOMERS}/{customer_id}/status", headers=headers, json={"status": "DISABLED", "expected_revision": reread.json()["revision"]})
    assert disabled.status_code == 200, disabled.text
    assert disabled.json()["status"] == "DISABLED"

def test_customer_list_supports_limit_and_offset(seeded_client, seeded_db):
    _customer(seeded_db, "客户一")
    _customer(seeded_db, "客户二")
    _customer(seeded_db, "客户三")

    response = seeded_client.get(
        CUSTOMERS, params={"limit": 1, "offset": 1}, headers={"X-Dev-User": "admin"}
    )

    assert response.status_code == 200, response.text
    assert response.json()["total"] == 3
    assert response.json()["limit"] == 1
    assert response.json()["offset"] == 1
    assert len(response.json()["items"]) == 1
    assert response.json()["items"][0]["display_name"] == "客户二"

    for params, expected in [({"offset": 5}, 3), ({"keyword": "不存在的客户"}, 0)]:
        empty = seeded_client.get(CUSTOMERS, params={**params, "limit": 1}, headers={"X-Dev-User": "admin"})
        assert empty.status_code == 200, empty.text
        assert empty.json()["items"] == []
        assert empty.json()["total"] == expected


def test_customer_keyword_search_escapes_like_wildcards(seeded_client, seeded_db):
    """客户昵称/微信含 `_` `%` 时按字面匹配，不触发 LIKE 通配误命中。"""
    hit = _customer(seeded_db, "王者_001", wechat="wx_50%")
    _customer(seeded_db, "王者X001")  # `_` 若未转义会误命中
    _customer(seeded_db, "其他客户")

    # 下划线按字面：只命中昵称含真实下划线的行
    by_underscore = seeded_client.get(
        CUSTOMERS, params={"keyword": "王者_001"}, headers={"X-Dev-User": "admin"}
    )
    assert by_underscore.status_code == 200, by_underscore.text
    assert by_underscore.json()["total"] == 1
    assert by_underscore.json()["items"][0]["display_name"] == "王者_001"

    # 微信里的 % 按字面：只命中该行，不命中全表
    by_percent = seeded_client.get(
        CUSTOMERS, params={"keyword": "50%"}, headers={"X-Dev-User": "admin"}
    )
    assert by_percent.status_code == 200, by_percent.text
    assert by_percent.json()["total"] == 1
    assert by_percent.json()["items"][0]["id"] == hit.id

def test_customer_list_query_filters_by_created_by(seeded_client, seeded_db):
    mine = create_customer(seeded_db, display_name="接口创建人甲", actor="alice")
    create_customer(seeded_db, display_name="接口创建人乙", actor="bob")

    response = seeded_client.get(
        CUSTOMERS,
        params=[("created_by", "alice")],
        headers={"X-Dev-User": "admin"},
    )

    assert response.status_code == 200, response.text
    assert response.json()["total"] == 1
    assert response.json()["items"][0]["id"] == mine.id


def test_customer_list_summary_and_export_use_same_filters(seeded_client, headers, monkeypatch):
    from app.customers.profiles import customers_router

    seen = []
    from app.customers.profiles import customer_export
    original_page = customers_router.customer_page
    original_list = customer_export.parties_list_customers
    def page_spy(db, **kwargs):
        seen.append(kwargs.copy())
        return original_page(db, **kwargs)
    original_summary = customers_router.parties_summarize_customers
    def list_spy(db, **kwargs):
        seen.append(kwargs.copy())
        return original_list(db, **kwargs)
    def summary_spy(db, **kwargs):
        seen.append(kwargs.copy())
        return original_summary(db, **kwargs)
    monkeypatch.setattr(customers_router, "customer_page", page_spy)
    monkeypatch.setattr(customer_export, "parties_list_customers", list_spy)
    monkeypatch.setattr(customers_router, "parties_summarize_customers", summary_spy)
    params = {
        "keyword": "example", "status": "ACTIVE", "created_by": ["admin", "other"],
        "created_from": "2026-01-01", "created_to": "2026-12-31",
        "mine_orders": True, "trade_date_from": "2026-01-01", "trade_date_to": "2026-12-31",
    }
    for path in ("/api/customers", "/api/customers/summary", "/api/customers/export.csv"):
        response = seeded_client.get(path, headers=headers, params={**params, "today_date": "2026-11-01"})
        assert response.status_code == 200, response.text
    assert [seen[0]["sort_desc"], seen[2]["sort_desc"]] == [True, False]
    ignored = {"user", "limit", "offset", "sort_desc", "today_date"}
    filters = [{key: value for key, value in item.items() if key not in ignored} for item in seen]
    assert filters[0] == filters[1] == filters[2]
    assert filters[0]["created_by"] == ["admin", "other"]


def test_validate_owner_id_rejects_non_positive_and_inactive(seeded_db):
    from app.customers.shared.party_fields import _validate_owner_id
    from app.domain.users import User

    with pytest.raises(Validation):
        _validate_owner_id(seeded_db, 0)
    inactive = User(
        username="inactive-owner", display_name="停用负责人", password_hash="x",
        role="VIEWER", owner_scope="SELF", is_active=False,
    )
    seeded_db.add(inactive)
    seeded_db.flush()
    with pytest.raises(Validation, match="启用"):
        _validate_owner_id(seeded_db, inactive.id)


def test_customer_options_filter_active_exact_name_and_contact_hint(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name="搜索目标", phone="13800001234", actor="pytest")
    create_customer(seeded_db, display_name="其他客户", actor="pytest")
    disabled = create_customer(seeded_db, display_name="搜索目标停用", actor="pytest")
    disabled.status = "DISABLED"
    seeded_db.flush()
    response = seeded_client.get("/api/customers/options", params={"keyword": "搜索目标"}, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json() == [{"id": customer.id, "customer_no": customer.customer_no, "display_name": "搜索目标"}]
    hints = seeded_client.get(
        "/api/customers/options", params={"keyword": "搜索目标", "include_contact_hint": True}, headers=headers,
    )
    assert hints.status_code == 200, hints.text
    assert hints.json() == [{**response.json()[0], "contact_hint": "手机 13800001234",
                             "revision": seeded_client.get(f"{CUSTOMERS}/{customer.id}", headers=headers).json()["revision"]}]

    create_customer(seeded_db, display_name="搜索目标扩展", actor="pytest")
    exact = seeded_client.get("/api/customers/options", params={"keyword": "搜索目标", "exact": "true"}, headers=headers)
    assert exact.status_code == 200, exact.text
    assert [item["id"] for item in exact.json()] == [customer.id]


def test_customer_export_requires_export_permission(seeded_client):
    response = seeded_client.get("/api/customers/export.csv", headers={"X-Dev-User": "employee"})
    assert response.status_code == 403


def test_customer_export_applies_rate_limit(seeded_client, headers):
    """客户列表和导出触发访问限流时均返回 429。"""
    with mock.patch("app.customers.shared.access.customer_access_limiter.is_allowed", return_value=False):
        for path in ("/api/customers", "/api/customers/export.csv"):
            response = seeded_client.get(path, headers=headers)
            assert response.status_code == 429, (path, response.text)


def test_customer_list_fails_closed_when_shared_limiter_is_unavailable(seeded_client, headers, monkeypatch):
    from app.core.settings import get_settings
    monkeypatch.setattr(get_settings(), "customer_rate_limit_redis_url", "redis://127.0.0.1:1/0")
    response = seeded_client.get("/api/customers", headers=headers)
    assert response.status_code == 503
    assert response.json()["code"] == "RATE_LIMIT_STORE_UNAVAILABLE"


def test_customer_list_enforces_budget_from_another_worker(seeded_client, headers, monkeypatch):
    import os
    import uuid
    from dataclasses import replace
    from redis import Redis
    from app.core.ratelimit import RedisRateLimiter
    from app.core.security import DEV_USERS
    from app.core.settings import get_settings

    url = os.environ.get("TEST_REDIS_URL")
    if not url:
        pytest.skip("需要独立的 TEST_REDIS_URL 验证共享限流")
    user_id = uuid.uuid4().int % 1_000_000_000 + 1_000_000_000
    key = f"read:{user_id}"
    monkeypatch.setitem(DEV_USERS, "admin", replace(DEV_USERS["admin"], id=user_id))
    monkeypatch.setattr(get_settings(), "customer_rate_limit_redis_url", url)
    try:
        other_worker = RedisRateLimiter(url)
        for _ in range(300):
            assert other_worker.is_allowed(key, 300)
        response = seeded_client.get("/api/customers", headers=headers)
        assert response.status_code == 429
    finally:
        Redis.from_url(url).delete(f"heijin:customer-rate:v1:{key}")


@pytest.mark.parametrize(("endpoint", "values"), [
    ("customers", {"display_name": "建档重试"}),
    ("counterparties", {"display_name": "合作方重试", "type": "PLATFORM"}),
    ("leads", {"customer_input": {"display_name": "需求客户", "source": "INTRO"}, "request_type": "FIND_ACCOUNT", "target": "找号"}),
])
def test_party_retry_and_stale_patch(seeded_client, headers, endpoint, values):
    url = "/api/" + endpoint
    key = {**headers, "Idempotency-Key": "registration-retry"}
    response = seeded_client.post(url, headers=key, json=values)
    assert response.status_code == 201, response.text
    retry = seeded_client.post(url, headers=key, json=values)
    assert retry.json() == response.json()
    assert seeded_client.post(url, headers=key, json={**values, "note": "不同内容"}).status_code == 409
    before = response.json().get("customer", response.json())
    edit = url + "/" + str(before["id"])
    payload = {"note": "先保存", "expected_revision": before["revision"]}
    first = seeded_client.patch(edit, headers=headers, json=payload)
    assert first.status_code == 200, first.text
    assert first.json()["revision"] != before["revision"]
    stale = seeded_client.patch(edit, headers=headers, json={**payload, "note": "另一终端"})
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"


@pytest.mark.db
@pytest.mark.parametrize("counterparty", [False, True])
@pytest.mark.parametrize("change_source", [False, True])
def test_merge_requires_both_reviewed_profiles(seeded_client, seeded_db, headers, merge_payload,
                                               counterparty, change_source):
    """不可撤销的合并必须核对两侧档案，旧窗口不得在资料变更后迁移。"""
    from app.customers.counterparty.counterparties import create_counterparty

    path = COUNTERPARTIES if counterparty else CUSTOMERS
    create = create_counterparty if counterparty else create_customer
    source, target = [create(seeded_db, display_name=name, actor="pytest", **({"type": "PEER"} if counterparty else {}))
                      for name in ("旧档", "新档")]
    seeded_db.commit()
    source_path = f"{path}/{source.id}"
    url = f"{source_path}/merge"
    original = merge_payload(source.id, target.id, "重复档案", counterparty=counterparty)
    for key in ("expected_source_revision", "expected_target_revision"):
        missing = {k: v for k, v in original.items() if k != key}
        assert seeded_client.post(url, headers=headers, json=missing).status_code == 422
    changed = seeded_client.patch(f"{path}/{source.id if change_source else target.id}", headers=headers,
                                  json={"display_name": "变更姓名", "phone": "13800000008",
                                        "expected_revision": original["expected_source_revision" if change_source else "expected_target_revision"]})
    assert changed.status_code == 200, changed.text
    stale = seeded_client.post(url, headers=headers, json=original)
    assert stale.status_code == 409 and stale.json()["code"] == "VERSION_CONFLICT", stale.text
    assert seeded_client.get(source_path, headers=headers).json()["status"] == "ACTIVE"
    fresh = merge_payload(source.id, target.id, "重新核对", counterparty=counterparty)
    result = seeded_client.post(url, headers=headers, json=fresh)
    assert result.status_code == 200 and result.json()["id"] == target.id, result.text



@pytest.mark.parametrize("partner", [False, True])
def test_disabled_party_blocks_edit_and_merge_until_restored(seeded_client, headers, partner):
    path = COUNTERPARTIES if partner else CUSTOMERS

    def create(name):
        payload = {"display_name": name, **({"type": "PEER"} if partner else {})}
        data = seeded_client.post(path, headers=headers, json=payload).json()
        return data if partner else data["customer"]

    source, target = create("误绑来源"), create("正常目标")
    url = f"{path}/{source['id']}"

    def patch(body, suffix=""):
        return seeded_client.patch(url + suffix, headers=headers, json=body)

    assert patch({"note": "无版本"}).status_code == 422
    version = {"expected_revision": source["revision"]}
    if partner:
        assert patch(version, "/status").status_code == 422
        assert patch({}, "/status?active=false").status_code == 422
    suffix = "/status?active=false" if partner else "/status"
    disabled = patch(version if partner else {**version, "status": "DISABLED"}, suffix)
    assert disabled.status_code == 200, disabled.text
    current = {"expected_revision": disabled.json()["revision"]}
    assert patch({**current, "note": "不可改"}).status_code == 422
    merge = {"target_counterparty_id" if partner else "target_customer_id": target["id"],
             "expected_source_revision": current["expected_revision"], "expected_target_revision": target["revision"],
             "reason": "禁止拉黑迁移"}
    blocked = seeded_client.post(url + "/merge", headers=headers, json=merge)
    assert blocked.status_code == 422, blocked.text
    restore = "/status?active=true" if partner else "/status"
    assert patch(version if partner else {**version, "status": "ACTIVE"}, restore).status_code == 409
    restored = patch(current if partner else {**current, "status": "ACTIVE"}, restore)
    assert restored.status_code == 200, restored.text
    assert patch({"note": "恢复可改", "expected_revision": restored.json()["revision"]}).status_code == 200


def test_customer_contacts_require_separate_read_write_export(seeded_db, seeded_client):
    from dataclasses import replace
    from app.settings.auth.session import get_current_user

    contacts = {"phone": "13800004321", "wechat": "private-wx", "qq": "76543210", "contact_name": "测试联系人"}
    customer = _customer(seeded_db, "测试档案", owner_id=9, **contacts)
    path = f"{CUSTOMERS}/{customer.id}"
    base = frozenset({"customer.read", "customer.create", "customer.update", "customer.export", "audit.read"})
    actor = replace(_scoped_user(), permissions=base)
    overrides = seeded_client.app.dependency_overrides
    overrides[get_current_user] = lambda: actor
    try:
        for url in (CUSTOMERS, path, path + "/detail", CUSTOMERS + "/options?include_contact_hint=true"):
            response = seeded_client.get(url)
            assert response.status_code == 200 and "测试档案" in response.text
            assert not any(value in response.text for value in contacts.values())
            if "/options" in url:
                assert not response.json()[0].get("contact_hint")
        row = seeded_client.get(path).json()
        assert not set(contacts).intersection(row)
        for field in ("phone", "wechat", "qq"):
            assert seeded_client.get(CUSTOMERS, params={"keyword": contacts[field]}).json()["total"] == 0
        assert seeded_client.post(CUSTOMERS, json={"display_name": "越权新增", **contacts}).status_code == 403
        for value in (None, contacts["phone"], "13800000000"):
            assert seeded_client.patch(path, json={"phone": value, "expected_revision": row["revision"]}).status_code == 403
        edited = seeded_client.patch(path, json={"display_name": "已编辑档案", "expected_revision": row["revision"]})
        assert edited.status_code == 200 and "phone" not in edited.json()
        actor = replace(actor, permissions=base | {"customer.contact.read"})
        full = seeded_client.get(path).json()
        assert all(full[k] == v for k, v in contacts.items())
        assert seeded_client.get(CUSTOMERS, params={"keyword": contacts["phone"]}).json()["total"] == 1
        assert seeded_client.patch(path, json={"phone": None, "expected_revision": full["revision"]}).status_code == 403
        limited = seeded_client.get(CUSTOMERS + "/export.csv")
        assert limited.status_code == 200 and "已编辑档案" in limited.text
        assert "手机" not in limited.text and not any(v in limited.text for v in contacts.values())
        actor = replace(actor, permissions=actor.permissions | {"customer.contact.export", "customer.contact.write"})
        exported = seeded_client.get(CUSTOMERS + "/export.csv")
        assert all(contacts[key] in exported.text for key in ("phone", "wechat", "qq"))
        assert seeded_client.patch(path, json={"phone": None, "expected_revision": full["revision"]}).status_code == 200
        actor = replace(actor, permissions=base)
        assert contacts["phone"] not in seeded_client.get(path + "/detail").text
    finally:
        overrides.pop(get_current_user, None)
