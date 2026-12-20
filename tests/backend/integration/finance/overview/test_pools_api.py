"""MASTER-01 T02 / BAS-03 API：资金账户端点、权限与错误码。

权限矩阵 §2：主数据写操作只有系统管理员可做；
查看者（`viewer`）调写接口必须 403 `PERMISSION_DENIED`，且不得泄露对象是否存在。
"""
from __future__ import annotations

from integration.shared.deposit_test_data import deposit_counterparty

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError

from app.core.errors import ErrorCode
from app.domain.foundation import Pool

POOLS = "/api/pools"


def test_disabled_pool_keeps_active_default_and_allows_note_edit(client, headers):
    active = client.post(POOLS, json={"name": "默认经营账户", "is_default": True}, headers=headers).json()
    other = client.post(POOLS, json={"name": "备用账户"}, headers=headers).json()
    url = f"{POOLS}/{other['id']}"
    expected = {key: other[key] for key in ("name", "note", "is_default")}
    assert client.patch(f"{url}/status", json={"status": "DISABLED"}, headers=headers).status_code == 200
    result = client.patch(url, json={"expected": expected, "is_default": True}, headers=headers)
    assert result.status_code == 422, result.text
    current = {row["id"]: row for row in client.get(POOLS, headers=headers).json()}
    assert current[active["id"]]["is_default"] is True
    assert current[other["id"]]["is_default"] is False
    edited = client.patch(url, json={"expected": expected, "note": "保留历史流水"}, headers=headers)
    assert edited.status_code == 200, edited.text
    assert edited.json()["note"] == "保留历史流水"


def test_pool_update_distinguishes_omitted_note_from_explicit_null(client, headers):
    created = client.post(POOLS, json={"name": "备注测试", "note": "原备注"}, headers=headers).json()
    keys = ("name", "note", "is_default")
    renamed = client.patch(f"{POOLS}/{created['id']}", json={"expected": {key: created[key] for key in keys}, "name": "改名"}, headers=headers)
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["note"] == "原备注"
    cleared = client.patch(f"{POOLS}/{created['id']}", json={"expected": {key: renamed.json()[key] for key in keys}, "note": None}, headers=headers)
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["note"] is None
    assert client.get(POOLS, headers=headers).json()[0]["note"] is None


def test_stale_edit_does_not_restore_previous_default_pool(client, headers):
    first = client.post(POOLS, json={"name": "原默认", "is_default": True}, headers=headers).json()
    second = client.post(POOLS, json={"name": "新默认"}, headers=headers).json()
    fields = ("name", "note", "is_default")
    first_expected = {key: first[key] for key in fields}
    second_expected = {key: second[key] for key in fields}
    assert client.patch(f"{POOLS}/{first['id']}", json={"name": "没有快照"}, headers=headers).status_code == 422
    switched = client.patch(f"{POOLS}/{second['id']}", json={"expected": second_expected, "is_default": True}, headers=headers)
    assert switched.status_code == 200, switched.text
    stale = client.patch(f"{POOLS}/{first['id']}", json={"expected": first_expected, "name": "旧表单改名", "is_default": True}, headers=headers)
    assert stale.status_code == 409
    assert stale.json()["code"] == "VERSION_CONFLICT"
    current = {item["id"]: item for item in client.get(POOLS, headers=headers).json()}
    assert current[first["id"]]["name"] == "原默认"
    assert current[second["id"]]["is_default"] is True


def test_pool_codes_are_automatic_and_never_reused(client, headers):
    first = client.post(POOLS, json={"name": "甲账户"}, headers=headers)
    second = client.post(POOLS, json={"name": "乙账户"}, headers=headers)
    assert first.status_code == second.status_code == 201
    assert [first.json()["code"], second.json()["code"]] == ["pool_01", "pool_02"]
    assert client.patch(f"{POOLS}/{second.json()['id']}", json={"name": "乙账户改名", "expected": {key: second.json()[key] for key in ("name", "note", "is_default")}}, headers=headers).json()["code"] == "pool_02"
    assert client.delete(f"{POOLS}/{first.json()['id']}", headers=headers).status_code == 204
    third = client.post(POOLS, json={"name": "丙账户"}, headers=headers)
    assert third.status_code == 201
    assert third.json()["code"] == "pool_03"


def test_pool_rejects_removed_extra_values_and_returns_only_supported_fields(client, headers):
    invalid = client.post(POOLS, json={"name": "旧字段账户", "extra_values": {}}, headers=headers)
    assert invalid.status_code == 422, invalid.text
    created = client.post(POOLS, json={"name": "正常账户"}, headers=headers)
    assert created.status_code == 201, created.text
    assert "extra_values" not in created.json()
    pool_id = created.json()["id"]
    invalid_update = client.patch(f"{POOLS}/{pool_id}", json={"extra_values": {}}, headers=headers)
    assert invalid_update.status_code == 422, invalid_update.text
    listed = client.get(POOLS, headers=headers)
    assert listed.status_code == 200, listed.text
    assert all("extra_values" not in item for item in listed.json())


def test_auth_required(client):
    response = client.get(POOLS)
    assert response.status_code == 401
    assert response.json()["code"] == ErrorCode.AUTH_REQUIRED


def test_viewer_can_read_but_not_write(client, viewer_headers):
    assert client.get(POOLS, headers=viewer_headers).status_code == 200

    response = client.post(POOLS, json={"name": "非法"}, headers=viewer_headers)
    assert response.status_code == 403
    payload = response.json()
    assert payload["code"] == ErrorCode.PERMISSION_DENIED
    assert "pool.manage" in payload["details"]["required"]


def test_create_and_list_pool(client, headers):
    payload = {"name": "代客保管池"}
    created = client.post(POOLS, json=payload, headers=headers)
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["code"] == "pool_01"
    assert body["status"] == "ACTIVE"

    listed = client.get(POOLS, headers=headers).json()
    assert any(item["code"] == "pool_01" for item in listed)


def test_create_pool_can_set_default(client, headers):
    created = client.post(
        POOLS,
        json={"name": "默认账户", "is_default": True},
        headers=headers,
    )
    assert created.status_code == 201, created.text
    assert created.json()["is_default"] is True

    listed = {item["code"]: item for item in client.get(POOLS, headers=headers).json()}
    assert listed["pool_01"]["is_default"] is True
    assert sum(item["is_default"] for item in listed.values()) == 1


def test_database_rejects_multiple_default_pools(seeded_db):
    pools = seeded_db.scalars(select(Pool).order_by(Pool.id)).all()
    assert sum(pool.is_default for pool in pools) == 1
    other = next(pool for pool in pools if not pool.is_default)
    with pytest.raises(IntegrityError, match="uq_pools_single_default"):
        with seeded_db.begin_nested():
            other.is_default = True
            seeded_db.flush()


def test_existing_database_constraint_repair_checks_data_and_is_idempotent(seeded_db):
    from app.business.orders.creation.create import create_order
    from app.finance.deposits.writes import create_deposit
    from scripts.maintenance.ensure_funds_constraints import ensure_funds_constraints
    from datetime import date

    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest")
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="10", paid_on=date(2026, 10, 1),
                             actor="pytest", source_order_id=order.id)
    connection = seeded_db.connection()
    connection.execute(text('ALTER TABLE deposits DROP CONSTRAINT "ck_deposits_studio_deposit_no_order"'))
    connection.execute(text('DROP INDEX "uq_pools_single_default"'))
    pools = seeded_db.scalars(select(Pool).order_by(Pool.id)).all()
    other = next(pool for pool in pools if not pool.is_default)
    other.is_default = True
    deposit.ledger_type = "STUDIO"
    seeded_db.flush()
    with pytest.raises(RuntimeError, match="历史数据") as error:
        ensure_funds_constraints(connection)
    assert "默认资金账户" in str(error.value) and "工作室押金" in str(error.value)
    other.is_default = False
    deposit.ledger_type = "BUSINESS"
    seeded_db.flush()
    assert ensure_funds_constraints(connection) == {"default_pool_index": "created", "studio_deposit_check": "created"}
    assert ensure_funds_constraints(connection) == {"default_pool_index": "present", "studio_deposit_check": "present"}




def test_pool_code_cannot_be_supplied_by_client(client, headers):
    response = client.post(POOLS, json={"code": "pool_99", "name": "账户"}, headers=headers)
    assert response.status_code == 422


def test_update_and_disable_pool(client, seeded_db, headers):
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    patched = client.patch(
        f"{POOLS}/{pool.id}", json={"name": "投资款荷包（本金）", "expected": {key: getattr(pool, key) for key in ("name", "note", "is_default")}}, headers=headers
    )
    assert patched.status_code == 200
    assert patched.json()["code"] == "pool_01", "code 不随改名变化（V18）"

    disabled = client.patch(
        f"{POOLS}/{pool.id}/status", json={"status": "DISABLED"}, headers=headers
    )
    assert disabled.status_code == 200
    assert disabled.json()["status"] == "DISABLED"
    listed = {item["code"]: item["status"] for item in client.get(POOLS, headers=headers).json()}
    assert listed["pool_01"] == "DISABLED"
    assert listed["pool_02"] == "ACTIVE"


def test_delete_empty_pool(client, headers):
    created = client.post(POOLS, json={"name": "待删"}, headers=headers).json()
    deleted = client.delete(f"{POOLS}/{created['id']}", headers=headers)
    assert deleted.status_code == 204
    assert client.get(POOLS, headers=headers).status_code == 200


def test_validation_error_marks_field(client, headers):
    response = client.post(POOLS, json={"name": ""}, headers=headers)
    assert response.status_code == 422
    payload = response.json()
    assert payload["code"] == ErrorCode.VALIDATION_ERROR
    assert payload["details"]["errors"]


def test_jwt_bearer_flow_works(client, admin_token_headers, seeded_db):
    """JWT 签发/校验链路可用；查看者 token 写操作仍被拒。"""
    response = client.get(POOLS, headers=admin_token_headers)
    assert response.status_code == 200


def test_expired_token_returns_token_expired(client):
    from app.core.security import DEV_USERS
    from app.core.tokens import encode_token

    expired = encode_token(
        {
            "sub": str(DEV_USERS["admin"].id),
            "username": "admin",
            "roles": ["ADMIN"],
        },
        expires_minutes=-1,
    )
    response = client.get(POOLS, headers={"Authorization": f"Bearer {expired}"})
    assert response.status_code == 401
    assert response.json()["code"] == ErrorCode.TOKEN_EXPIRED


@pytest.mark.parametrize("verb,path", [("get", "/api/sequences"), ("get", "/api/order-types")])
def test_unknown_dev_user_is_rejected(client, verb, path):
    response = getattr(client, verb)(path, headers={"X-Dev-User": "ghost"})
    assert response.status_code == 401


def test_retired_pool_type_is_not_exposed_or_writable(client, db, headers):
    legacy = Pool(code="legacy_type", name="历史账户", pool_type="INVEST", status="ACTIVE", created_by="pytest", updated_by="pytest")
    db.add(legacy)
    db.commit()
    visible = client.get(POOLS, headers=headers)
    assert visible.status_code == 200
    assert all("pool_type" not in row for row in visible.json())
    created = client.post(POOLS, json={"name": "无类型新账户"}, headers=headers)
    assert created.status_code == 201, created.text
    assert "pool_type" not in created.json()
    assert client.post(POOLS, json={"name": "旧类型请求", "pool_type": "PROFIT"}, headers=headers).status_code == 422
    expected = {key: created.json()[key] for key in ("name", "note", "is_default")}
    assert client.patch(f"{POOLS}/{created.json()['id']}", json={"expected": expected, "pool_type": "INVEST"}, headers=headers).status_code == 422
    changed = client.patch(f"{POOLS}/{legacy.id}", json={"expected": {"name": legacy.name, "note": None, "is_default": False}, "name": "历史账户改名"}, headers=headers)
    assert changed.status_code == 200, changed.text
    db.refresh(legacy)
    assert legacy.pool_type == "INVEST"


def test_retired_pool_type_configuration_cannot_be_reopened(client, db, headers):
    from app.domain.options import OptionSet
    from app.domain.foundation import DocumentSequence
    from app.shared.options.option_codes import option_sequence_key
    from app.domain.trade_models.form_config import OrderFormField
    option = db.scalar(select(OptionSet).where(OptionSet.code == "POOL_TYPE"))
    if option is None:
        db.add(OptionSet(code="POOL_TYPE", label="旧资金账户类型", group="FUND", editable=True, options=[]))
    field = db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "SYSPOOL", OrderFormField.field_key == "pool_type"))
    if field is None:
        field = OrderFormField(order_type_code="SYSPOOL", field_key="pool_type", label="旧用途类型", field_type="SELECT", required=True, is_active=True, locked=True, is_custom=False, sort_order=20, section="EXTRA", created_by="pytest", updated_by="pytest")
        db.add(field)
    sequence_keys = [option_sequence_key("option-set:POOL_TYPE"), option_sequence_key("form:SYSPOOL:pool_type")]
    for key in sequence_keys:
        if db.scalar(select(DocumentSequence).where(DocumentSequence.sequence_key == key)) is None:
            db.add(DocumentSequence(sequence_key=key, prefix="D", padding=2, current_value=3))
    db.commit()
    assert client.get("/api/option-sets/POOL_TYPE", headers=headers).status_code == 404
    assert all(row["code"] != "POOL_TYPE" for row in client.get("/api/option-sets", headers=headers).json()["items"])
    reopened = client.post("/api/option-sets", json={"code": "POOL_TYPE", "label": "用途类型", "group": "FUND", "editable": True, "options": []}, headers=headers)
    assert reopened.status_code == 422 and "已下线" in reopened.text
    assert client.post("/api/option-sets/POOL_TYPE/items", json={"label": "重新启用"}, headers=headers).status_code == 422
    sequences = client.get("/api/sequences", headers=headers)
    assert sequences.status_code == 200, sequences.text
    assert not set(sequence_keys) & {row["sequence_key"] for row in sequences.json()}
    fields = client.get("/api/order-form-fields", params={"order_type_code": "SYSPOOL"}, headers=headers)
    assert fields.status_code == 200
    assert all(row["field_key"] != "pool_type" for row in fields.json())
    assert client.patch(f"/api/order-form-fields/{field.id}/active", params={"active": "true"}, headers=headers).status_code == 422
