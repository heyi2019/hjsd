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

    changed = seeded_client.patch(f"{CUSTOMERS}/{customer_id}", headers=headers, json={"display_name": "接口闭环客户_改"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["display_name"] == "接口闭环客户_改"
    reread = seeded_client.get(f"{CUSTOMERS}/{customer_id}", headers=headers)
    assert reread.status_code == 200
    assert reread.json()["display_name"] == "接口闭环客户_改"

    disabled = seeded_client.patch(f"{CUSTOMERS}/{customer_id}/status", headers=headers, json={"status": "DISABLED"})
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
    original_list = customers_router.parties_list_customers
    original_summary = customers_router.parties_summarize_customers
    def list_spy(db, **kwargs):
        seen.append(kwargs.copy())
        return original_list(db, **kwargs)
    def summary_spy(db, **kwargs):
        seen.append(kwargs.copy())
        return original_summary(db, **kwargs)
    monkeypatch.setattr(customers_router, "parties_list_customers", list_spy)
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

def test_customer_detail_does_not_record_contact_read_audit(seeded_client, seeded_db, headers):
    customer = _customer(seeded_db, "联系方式客户", phone="13800001234")
    response = seeded_client.get(
        f"/api/customers/{customer.id}/detail",
        headers=headers,
    )
    assert response.status_code == 200, response.text
    assert not any(row.action == "CONTACT_READ" for row in seeded_db.scalars(select(AuditLog)).all())

def test_validate_owner_id_rejects_non_positive_and_inactive(seeded_db):
    from app.customers._common import _validate_owner_id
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


def test_customer_options_only_return_matching_active_customer_identifiers(seeded_client, seeded_db, headers):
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
    assert hints.json() == [{**response.json()[0], "contact_hint": "手机 ····1234"}]


def test_customer_export_requires_export_permission(seeded_client):
    response = seeded_client.get("/api/customers/export.csv", headers={"X-Dev-User": "employee"})
    assert response.status_code == 403


def test_customer_options_can_find_exact_name(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name="精确名", actor="pytest")
    create_customer(seeded_db, display_name="精确名字", actor="pytest")
    response = seeded_client.get("/api/customers/options", params={"keyword": "精确名", "exact": "true"}, headers=headers)
    assert response.status_code == 200
    assert [item["id"] for item in response.json()] == [customer.id]


def test_customer_export_applies_rate_limit(seeded_client, headers):
    with mock.patch("app.customers.profiles.customers_router.customer_access_limiter.is_allowed", return_value=False):
        response = seeded_client.get("/api/customers/export.csv", headers=headers)
    assert response.status_code == 429


def test_customer_list_applies_rate_limit(seeded_client, headers):
    with mock.patch("app.customers.profiles.customers_router.customer_access_limiter.is_allowed", return_value=False):
        response = seeded_client.get("/api/customers", headers=headers)
    assert response.status_code == 429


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
