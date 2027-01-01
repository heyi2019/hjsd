"""FORM-01 表单作用域注册表 + 操作类表单 form_extra 落库（迁移 f7a8b9c0d1e2）。

覆盖注册表、种子、退役配置隔离与业务表单扩展字段落库。
"""
from __future__ import annotations

from uuid import uuid4

import pytest
from sqlalchemy import select

from app.core.errors import Validation
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.form_config import OrderFormField
from app.settings.field_definitions.catalog_seed import seed_catalog
from app.domain.form_scopes import FORM_SCOPES
from app.shared.forms.form_field_rules import validate_business_responsible, validate_form_extra
from app.shared.forms.form_field_value import has_field_value
from app.business.inventory.profile import update_account_profile


D = "2026-10-27"


@pytest.mark.parametrize(("scope", "key"), [
    ("FUNDDEPOSIT", "paid_on"), ("FUNDTRANSFER", "amount"), ("FUNDRELEASE", "amount"),
    ("FUNDLOSS", "category"), ("FUNDCLEAR", "reason"), ("FUNDRECON", "statement_balance"),
    ("STUDIOEXP", "direction"),
])
def test_finance_contract_fields_cannot_be_hidden_or_deleted(seeded_db, scope, key):
    from app.business.shared.form_config.form_field_admin_ops.lifecycle import (
        delete_order_form_field, set_order_form_field_active,
    )
    from app.business.shared.form_config.form_field_admin_ops.list import list_order_form_fields
    from app.business.shared.form_config.schemas import OrderFormFieldOut

    seed_catalog(seeded_db)
    field = seeded_db.scalar(select(OrderFormField).filter_by(order_type_code=scope, field_key=key))
    assert field is not None
    with pytest.raises(Validation):
        set_order_form_field_active(seeded_db, field.id, False, actor="pytest")
    with pytest.raises(Validation):
        delete_order_form_field(seeded_db, field.id, actor="pytest")
    field.is_active = field.required = False
    seeded_db.flush()
    active = list_order_form_fields(seeded_db, order_type_code=scope, include_inactive=False)
    output = OrderFormFieldOut.model_validate(next(item for item in active if item.field_key == key))
    assert output.is_active and output.required and output.required_locked and output.locked




def test_form_field_create_and_delete_audit_preserve_configuration(seeded_db):
    from app.business.shared.form_config.form_field_admin_ops.lifecycle import delete_order_form_field
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field, update_order_form_field
    from app.domain.foundation import AuditLog

    field = create_order_form_field(seeded_db, order_type_code="HS", field_key="audit_full_test",
                                    label="完整字段", field_type="TEXT", required=True, sort_order=42,
                                    section="EXTRA", flow_direction="IN", note="备注", actor="pytest")
    field_id = field.id
    created = seeded_db.scalar(select(AuditLog).where(
        AuditLog.entity_type == "order_form_field", AuditLog.entity_id == "HS.audit_full_test",
    ).order_by(AuditLog.id.desc()))
    expected = {"field_type": "TEXT", "required": True, "sort_order": 42,
                "section": "EXTRA", "flow_direction": "IN", "note": "备注"}
    assert {key: created.after_json[key] for key in expected} == expected
    update_order_form_field(seeded_db, field_id, section="BUSINESS", flow_direction="OUT", actor="pytest")
    updated = seeded_db.scalar(select(AuditLog).where(
        AuditLog.entity_type == "order_form_field", AuditLog.entity_id == "HS.audit_full_test",
    ).order_by(AuditLog.id.desc()))
    assert updated.before_json["section"] == "EXTRA"
    assert updated.before_json["flow_direction"] == "IN"
    assert updated.after_json["section"] == "BUSINESS"
    assert updated.after_json["flow_direction"] == "OUT"
    expected.update(section="BUSINESS", flow_direction="OUT")
    delete_order_form_field(seeded_db, field_id, actor="pytest")
    deleted = seeded_db.scalar(select(AuditLog).where(
        AuditLog.entity_type == "order_form_field", AuditLog.entity_id == "HS.audit_full_test",
    ).order_by(AuditLog.id.desc()))
    assert {key: deleted.before_json[key] for key in expected} == expected
    assert deleted.after_json == {"deleted": True}


@pytest.mark.parametrize(("value", "present"), [(None, False), ("  ", False), ([], False), (0, True), (False, True), (" 有值 ", True)])
def test_shared_form_value_presence_preserves_non_text_values(value, present):
    assert has_field_value(value) is present


@pytest.mark.parametrize("conditional", [False, True])
def test_required_order_text_rejects_whitespace(seeded_db, conditional):
    definition = OrderFormField(
        order_type_code="HS", field_key="required_note", label="说明", field_type="TEXT",
        required=not conditional, required_when={"field": "trigger", "op": "filled"} if conditional else None,
        is_custom=True, is_active=True, sort_order=1000, created_by="pytest", updated_by="pytest",
    )
    seeded_db.add(definition)
    seeded_db.flush()
    with pytest.raises(Validation, match="说明"):
        validate_form_extra(seeded_db, order_type_code="HS", values={"required_note": "  \t"}, context={"trigger": "是"})
    assert validate_form_extra(seeded_db, order_type_code="HS", values={"required_note": " 正常 "}, context={"trigger": "是"})["required_note"] == " 正常 "


def test_form_values_must_use_registered_scope(seeded_db):
    """后端表单值只能落入注册过的当前作用域，避免前端拼错 scope 后静默丢值。"""
    with pytest.raises(Validation, match="表单作用域不存在"):
        validate_form_extra(seeded_db, order_type_code="LEGACY_REBATE_FORM", values={"x": 1})


def test_scopes_endpoint_lists_all_scopes(seeded_client, headers):
    response = seeded_client.get("/api/order-form-fields/scopes", headers=headers)
    assert response.status_code == 200, response.text
    scopes = response.json()
    expected = {item.code for item in FORM_SCOPES}
    assert {item["code"] for item in scopes} == expected
    assert len(scopes) == len(expected)
    by_code = {item["code"]: item for item in scopes}
    assert by_code["ORDERCANC"]["label"] == "取消"
    assert by_code["ORDERCANC"]["group"] == "ORDEROP"
    assert by_code["INVREFUND"]["label"] == "取消"
    assert by_code["INVREFUND"]["group"] == "INVENTORY"
    assert by_code["INVCANCEL"]["group"] == "INSTALLMENT"
    assert by_code["INVEDIT"]["label"] == "编辑"
    assert by_code["INVEDIT"]["group"] == "INVENTORY"
    assert "ORDEREDIT" not in by_code
    assert not {"FUNDFLOW", "FUNDREVERSE", "FUNDREPAIR"} & by_code.keys()
    assert by_code["INVOID"]["label"] == "下架"
    assert by_code["INVOID"]["group"] == "INVENTORY"
    assert by_code["REFUND"]["label"] == "资金收支"
    assert by_code["REFUND"]["group"] == "ORDEROP"
    assert "INVPLATFORM" not in by_code
    assert by_code["STUDIOEXP"]["group"] == "STUDIO"
    # 既有作用域仍在清单中
    assert by_code["HS"]["label"] == "回收建单"
    for code in ("SYSREMIND", "SYSGAME", "SYSDICT", "SYSFIELD", "SYSORDER", "SYSPOOL"):
        assert by_code[code]["group"] == "SYSTEM"


def test_all_registered_long_scopes_can_configure_fields_and_labels(seeded_client, headers):
    from app.domain.form_scopes import GROUP_SYSTEM

    scopes = [scope for scope in FORM_SCOPES if len(scope.code) > 10]
    assert scopes
    for scope in scopes:
        if scope.group != GROUP_SYSTEM:
            created = seeded_client.post("/api/order-form-fields", headers=headers, json={
                "order_type_code": scope.code, "field_key": "receipt", "label": "凭据", "field_type": "TEXT",
            })
            assert created.status_code == 201, f"{scope.code}: {created.text}"
        saved = seeded_client.put("/api/order-form-fields/section-labels", headers=headers,
                                 json={"order_type_code": scope.code, "labels": {"EXTRA": "扩展信息"}})
        assert saved.status_code == 200, f"{scope.code}: {saved.text}"
        loaded = seeded_client.get("/api/order-form-fields/section-labels", headers=headers,
                                   params={"order_type_code": scope.code})
        assert loaded.status_code == 200, f"{scope.code}: {loaded.text}"
        assert loaded.json()["EXTRA"] == "扩展信息"


def test_retired_scopes_are_not_exposed_but_saved_fields_remain(seeded_client, seeded_db, headers):
    from datetime import date
    retired = {"FUNDLOCK", "INSTRESALE", "REBATE", "FUNDCANCEL", "STUDIOREV", "ORDDELETE", "INVDELETE", "ORDERLINK", "FUNDREJECT", "STUDIOREJ", "ORDEREDIT", "FUNDFLOW", "FUNDREVERSE", "FUNDREPAIR"}
    historic = OrderFormField(order_type_code="ORDERLINK", field_key="old_extra", label="旧字段", field_type="TEXT",
                              options=[], is_custom=True, is_active=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(historic)
    seeded_db.commit()
    scopes = seeded_client.get("/api/order-form-fields/scopes", headers=headers).json()
    assert not retired.intersection(item["code"] for item in scopes)
    for code in ("FUNDLOCK", "INSTRESALE", "REBATE", "FUNDCANCEL", "STUDIOREV"):
        assert seeded_client.get("/api/order-form-fields", params={"order_type_code": code}, headers=headers).status_code == 422
    assert seeded_client.get("/api/order-form-fields", params={"order_type_code": "ORDERLINK"}, headers=headers).status_code == 422
    candidates = seeded_client.get("/api/list-columns/custom-fields", headers=headers).json()
    assert not any(item["field_key"] == "old_extra" for item in candidates)
    created = seeded_client.post("/api/list-columns/LEDGER/custom", json={"source_scope": "DATA", "field_key": "old_extra"}, headers=headers)
    assert created.status_code == 422
    seeded_db.add(Order(order_no="DG-OLD-EXTRA", order_type="DG", trade_date=date.fromisoformat(D),
                        form_extra={"old_extra": "历史值"}, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    candidates = seeded_client.get("/api/list-columns/custom-fields", headers=headers).json()
    assert any(item["field_key"] == "old_extra" and item["data_only"] for item in candidates)
    assert seeded_client.post("/api/list-columns/LEDGER/custom", json={"source_scope": "DATA", "field_key": "old_extra"}, headers=headers).status_code == 200
    seed_catalog(seeded_db)
    seeded_db.commit()
    assert seeded_db.get(OrderFormField, historic.id) is not None


@pytest.mark.parametrize(("order_type", "value", "other_value"), [("HS", "文字", 12), ("TH", 12, "文字")])
def test_order_account_custom_fields_do_not_mix_order_types(seeded_client, seeded_db, headers, order_type, value, other_value):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    for scope, field_type in [("HS", "TEXT"), ("TH", "NUMBER")]:
        create_order_form_field(seeded_db, order_type_code=scope, field_key="shared_value", label="账号字段",
                                field_type=field_type, section="ACCOUNT_PRODUCT", required=True, actor="pytest")
    other_type = "TH" if order_type == "HS" else "HS"
    create_order_form_field(seeded_db, order_type_code=other_type, field_key="other_required", label="其他业务字段",
                            section="ACCOUNT_PRODUCT", required=True, actor="pytest")
    seeded_db.commit()
    payload = {"form_extra": {"business_responsible_ids": [1]}, "order_type": order_type, "trade_date": D, "account_snapshot": {
        "game_account": f"scope-test-{order_type}", "extra_values": {"shared_value": value},
    }}
    created = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert created.status_code == 201, created.text
    account = seeded_db.get(Account, created.json()["account_id"])
    assert account.form_extra["shared_value"] == value
    invalid = seeded_client.post("/api/orders", json={**payload, "account_snapshot": {
        "game_account": f"scope-invalid-{order_type}", "extra_values": {"shared_value": other_value},
    }}, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert invalid.status_code == 422, invalid.text


def test_operation_scope_seeds_match_registry(seeded_db):
    """当前基线为所有操作作用域落入可读取的字段种子。"""
    from app.domain import form_scopes

    seed_catalog(seeded_db)
    seeded_db.commit()
    seeded_codes = set(seeded_db.scalars(select(OrderFormField.order_type_code)))
    registry_codes = {s.code for s in form_scopes.FORM_SCOPES}
    # 当前基线的操作类种子必须覆盖所有可配置操作作用域。
    operation_codes = {
        "ORDERCANC", "REFUND",
        "INVREFUND", "INVOID", "INVCANCEL",
        "STUDIOEXP",
    }
    assert operation_codes <= seeded_codes
    assert not {"ORDEREDIT", "FUNDCANCEL", "STUDIOREV"} & seeded_codes
    assert not {"FUNDFLOW", "FUNDREVERSE", "FUNDREPAIR"} & seeded_codes
    assert operation_codes | {"ALLOCATION", "INVEDIT"} <= registry_codes
    for code in ("SYSREMIND", "SYSGAME", "SYSDICT", "SYSFIELD", "SYSORDER", "SYSPOOL"):
        assert code in seeded_codes
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field, update_order_form_field
    from app.business.shared.form_config.form_field_admin_ops.lifecycle import set_order_form_field_active
    reason = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "SYSPOOL", OrderFormField.field_key == "name"))
    assert reason.required and reason.locked
    with pytest.raises(Validation, match="不可停用"):
        set_order_form_field_active(seeded_db, reason.id, False, actor="pytest")
    with pytest.raises(Validation, match="不可改为选填"):
        update_order_form_field(seeded_db, reason.id, required=False, actor="pytest")
    with pytest.raises(Validation, match="不能新增自定义字段"):
        create_order_form_field(seeded_db, order_type_code="SYSPOOL", field_key="extra", label="附加字段", actor="pytest")
    optional = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "SYSREMIND", OrderFormField.field_key == "profitNotificationsEnabled"))
    set_order_form_field_active(seeded_db, optional.id, False, actor="pytest")
    assert not optional.is_active


def test_allocation_scope_has_core_field_seeds(seeded_db):
    """订单分润的核心字段必须由当前基线直接提供。"""
    seed_catalog(seeded_db)
    seeded_db.commit()
    keys = set(
        seeded_db.scalars(
            select(OrderFormField.field_key).where(OrderFormField.order_type_code == "ALLOCATION")
        )
    )
    assert {"employee", "role", "allocation_rate", "allocation_amount"} <= keys


def test_business_responsible_fields_are_registered_for_all_order_types(seeded_db):
    """三类建单负责人必须是配置中心可见的内置多选必填字段。"""
    seed_catalog(seeded_db)
    seeded_db.commit()

    expected = {
        "HS": "回收操作人",
        "TH": "提号操作人",
        "DG": "代挂操作人",
    }
    rows = seeded_db.scalars(
        select(OrderFormField).where(
            OrderFormField.field_key == "business_responsible_ids",
            OrderFormField.order_type_code.in_(expected),
        )
    ).all()

    assert {row.order_type_code for row in rows} == set(expected)
    for row in rows:
        assert row.label == expected[row.order_type_code]
        assert row.field_type == "MULTI_SELECT"
        assert row.required is True
        assert row.is_active is True
        assert row.locked is True
        assert row.is_custom is False


@pytest.mark.parametrize(
    ("order_type_code", "label"),
    [("HS", "回收操作人"), ("TH", "提号操作人"), ("DG", "代挂操作人")],
)
def test_business_responsible_is_required_by_backend(seeded_db, order_type_code, label):
    seed_catalog(seeded_db)

    with pytest.raises(Validation, match=f"字段 {label} 必填"):
        validate_business_responsible(
            seeded_db,
            order_type_code=order_type_code,
            values={},
        )

    validate_business_responsible(
        seeded_db,
        order_type_code=order_type_code,
        values={"business_responsible_ids": [1]},
    )


def _create_order(seeded_client, headers) -> dict:
    response = seeded_client.post(
        "/api/orders",
        json={"form_extra": {"business_responsible_ids": [1]},
            "order_type": "HS",
            "trade_date": D,
            "account_snapshot": {"game_account": f"form-extra-{D}"},
            "initial_buy": {"pool_id": 1, "amount": "100", "occurred_on": D},
        },
        headers={**headers, "Idempotency-Key": uuid4().hex},
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_post_event_persists_form_extra(seeded_client, seeded_db, headers):
    order = _create_order(seeded_client, headers)
    response = seeded_client.post(
        f"/api/orders/{order['id']}/events",
        json={
            "event_type": "OPERATE",
            "operation_type": "IMAGE",
            "occurred_on": D,
            "note": "作图",
            "form_extra": {"channel": "微信", "ticket_no": "TK-1"},
        },
        headers={**headers, "Idempotency-Key": uuid4().hex},
    )
    assert response.status_code == 201, response.text
    event = seeded_db.get(OrderEvent, response.json()["event"]["id"])
    assert event.form_extra == {
        "channel": "微信",
        "ticket_no": "TK-1",
        "operation_type": "IMAGE",
    }


def test_cancel_order_merges_form_extra_into_order(seeded_client, seeded_db, headers):
    response = seeded_client.post(
        "/api/orders",
        json={"form_extra": {"business_responsible_ids": [1]}, "order_type": "HS", "trade_date": D, "account_snapshot": {"game_account": f"cancel-extra-{D}"}},
        headers={**headers, "Idempotency-Key": uuid4().hex},
    )
    assert response.status_code == 201, response.text
    order_id = response.json()["id"]
    cancel = seeded_client.post(
        f"/api/orders/{order_id}/cancel",
        json={"reason": "误建", "form_extra": {"approved_by": "何一"}},
        headers=headers,
    )
    assert cancel.status_code == 200, cancel.text
    order = seeded_db.get(Order, order_id)
    assert order.form_extra == {"business_responsible_ids": [1], "approved_by": "何一"}


def test_profit_allocations_merge_form_extra(seeded_client, seeded_db, headers):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    order = _create_order(seeded_client, headers)
    # 分润按售出日期匹配规则；先补一条已过账 SELL 事件提供售出日期，
    # 否则请求会先被「售出日期尚未配置分润规则」拦住，测不到 form_extra 校验。
    sold = seeded_client.post(
        f"/api/orders/{order['id']}/events",
        json={"pool_id": 1, "event_type": "SELL", "amount": "160", "occurred_on": D, "operator_user_ids": [1]},
        headers={**headers, "Idempotency-Key": uuid4().hex},
    )
    assert sold.status_code == 201, sold.text
    seeded_db.get(Order, order["id"]).status = "COMPLETED"
    create_order_form_field(seeded_db, order_type_code="ALLOCATION", field_key="remark",
                            label="分润备注", required=True, actor="pytest")
    seeded_db.flush()
    missing = seeded_client.put(
        f"/api/orders/{order['id']}/profit-allocations",
        json={"items": [{"user_id": None, "role": "OWNER", "allocation_rate": "100", "allocation_amount": "0"}]},
        headers=headers,
    )
    assert missing.status_code == 422, missing.text
    assert "分润备注" in missing.text
    # form_extra 补齐后，items 须同时合规（按人模式：人员 60% + 公司 40%），否则被人员校验拦住。
    compliant_items = [
        {"user_id": 1, "role": "OWNER", "allocation_rate": "60"},
        {"user_id": None, "role": "OWNER", "allocation_rate": "40"},
    ]
    response = seeded_client.put(
        f"/api/orders/{order['id']}/profit-allocations",
        json={"items": compliant_items, "form_extra": {"remark": "按比例全额"}},
        headers=headers,
    )
    assert response.status_code == 200, response.text
    row = seeded_db.get(Order, order["id"])
    # 分润路径会把售出相关字段（bound_phone 等）一并写入 form_extra，
    # 故按合并语义断言 remark，而非全量相等。
    assert row.form_extra["remark"] == "按比例全额"


def test_cashflow_create_and_reverse_form_extra(seeded_client, seeded_db, headers):
    for scope, key, label in [("STUDIOEXP", "landlord", "房东"), ("STUDIOREV", "ticket", "凭据")]:
        seeded_db.add(OrderFormField(order_type_code=scope, field_key=key, label=label, field_type="TEXT",
                                     required=False, is_custom=True, is_active=True, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    pools = seeded_client.get("/api/pools", headers=headers).json()
    pool_id = pools[0]["id"] if isinstance(pools, list) else pools["items"][0]["id"]
    created = seeded_client.post(
        "/api/cashflows",
        json={
            "pool_id": pool_id,
            "occurred_on": D,
            "direction": "OUT",
            "ledger_type": "STUDIO",
            "category": "房租",
            "amount": "500",
            "note": "工作室月租",
            "form_extra": {"landlord": "李某"},
        },
        headers={**headers, "Idempotency-Key": uuid4().hex},
    )
    assert created.status_code == 201, created.text
    flow_id = created.json()["id"]
    row = seeded_db.get(Cashflow, flow_id)
    assert row.form_extra == {"landlord": "李某"}

    # 误登记冲销入口已下线，原流水的扩展字段仍须保留。
    reversed_flow = seeded_client.post(
        f"/api/cashflows/{flow_id}/reverse",
        json={"reversed_on": D, "reason": "录错", "form_extra": {"ticket": "RV-1"}},
        headers=headers,
    )
    assert reversed_flow.status_code == 404, reversed_flow.text
    assert seeded_db.get(Cashflow, flow_id).form_extra == {"landlord": "李某"}



def test_account_profile_merges_form_extra(seeded_client, seeded_db, headers):
    order = _create_order(seeded_client, headers)
    account_id = order["account_id"]
    assert account_id is not None
    update_account_profile(
        seeded_db,
        account_id,
        actor="admin",
        form_extra={"supplier": "号商A"},
    )
    account = seeded_db.get(Account, account_id)
    assert account.form_extra == {"supplier": "号商A"}


def test_sale_scopes_have_independent_field_sets(seeded_db):
    """三类售出表单各自独立：改一份的字段标签不影响另外两份。

    测试库 seed_template 只播基础主数据、不播 catalog，故本用例显式调用活基线种子。
    """
    from sqlalchemy import func, select

    from app.domain.trade_models.form_config import OrderFormField
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from app.domain.form_scopes import SCOPE_CODES

    seed_catalog(seeded_db, actor="pytest")
    seeded_db.flush()

    codes = ("SALEREC", "SALETH", "SALEDG")
    assert all(code in SCOPE_CODES for code in codes)
    assert "SALE" not in SCOPE_CODES

    def count(code: str) -> int:
        return int(
            seeded_db.scalar(
                select(func.count())
                .select_from(OrderFormField)
                .where(OrderFormField.order_type_code == code)
            )
            or 0
        )

    def amount_of(code: str):
        return seeded_db.scalar(
            select(OrderFormField).where(
                OrderFormField.order_type_code == code,
                OrderFormField.field_key == "amount",
            )
        )

    # 三份字段集按各自界面差异化：回收/提号含分期，代挂只有佣金口径。
    assert [count(code) for code in codes] == [25, 25, 20]
    for code in codes:
        proofs = seeded_db.scalars(select(OrderFormField).where(
            OrderFormField.order_type_code == code, OrderFormField.field_key.in_(["proof_images", "business_proof_images"])
        )).all()
        assert len(proofs) == 2 and all(not row.required and row.is_active for row in proofs)
    assert count("SALE") == 0
    assert amount_of("SALEREC").label == "售出金额"
    assert amount_of("SALEDG").label == "利润"
    for code in ("SALEREC", "SALETH"):
        payment_method = seeded_db.scalar(
            select(OrderFormField).where(
                OrderFormField.order_type_code == code,
                OrderFormField.field_key == "payment_method",
            )
        )
        assert payment_method is not None
        assert payment_method.options == [
            {"value": "FULL", "label": "全款"},
            {"value": "INSTALLMENT", "label": "分期付款"},
        ]
    assert "sale_amount" in {
        row.field_key
        for row in seeded_db.scalars(
            select(OrderFormField).where(OrderFormField.order_type_code == "SALEDG")
        )
    }
    assert "payment_method" not in {
        row.field_key
        for row in seeded_db.scalars(
            select(OrderFormField).where(OrderFormField.order_type_code == "SALEDG")
        )
    }
    # 无界面控件的占位行已清理；条件必填的依赖字段必须在同一作用域内。
    for code in codes:
        keys = {
            row.field_key
            for row in seeded_db.scalars(
                select(OrderFormField).where(OrderFormField.order_type_code == code)
            )
        }
        assert not {"first_due_on", "customer_id"} & keys
        for row in seeded_db.scalars(
            select(OrderFormField).where(OrderFormField.order_type_code == code)
        ):
            if row.required_when:  # JSON 列可能存的是 JSON null 而非 SQL NULL
                assert row.required_when["field"] in keys

    amount_of("SALEREC").label = "回收成交价"
    seeded_db.flush()
    assert amount_of("SALETH").label == "售出金额"
    assert amount_of("SALEDG").label == "利润"


def test_business_type_settings_seed_excludes_removed_creation_fields(seeded_db):
    seed_catalog(seeded_db, actor="pytest")
    fields = seeded_db.scalars(select(OrderFormField).where(OrderFormField.order_type_code == "SYSORDER")).all()
    assert {field.field_key for field in fields} == {"name", "is_zero_principal", "description"}
    seed_catalog(seeded_db, actor="pytest")
    fields_after = seeded_db.scalars(select(OrderFormField).where(OrderFormField.order_type_code == "SYSORDER")).all()
    assert {field.field_key for field in fields_after} == {"name", "is_zero_principal", "description"}


def test_finance_proof_presets_are_optional_last_and_switchable(seeded_db):
    """凭证逐表配置，停用不删除，重复初始化不能重置已有配置。"""
    from app.business.shared.form_config.form_field_admin_ops.lifecycle import set_order_form_field_active
    from app.business.shared.form_config.form_field_admin_ops.writes import update_order_form_field
    from app.shared.forms.payment_proof import validate_payment_proof

    seed_catalog(seeded_db)
    scopes = {"HS", "TH", "SALEREC", "SALETH", "SALEDG", "STUDIOEXP", "REFUND",
              "INVREBATE", "FUNDDEPOSIT", "FUNDRELEASE", "FUNDLOSS", "FUNDTRANSFER", "FUNDRECON",
              "INSTPAY", "INSTSETTLE", "INSTCANCEL", "INVCANCEL", "INVREFUND", "ORDERCANC", "FUNDPAYROLL"}
    for scope in scopes:
        rows = seeded_db.scalars(select(OrderFormField).where(
            OrderFormField.order_type_code == scope, OrderFormField.section == "FINANCE",
        ).order_by(OrderFormField.sort_order)).all()
        expected = ["proof_images"]
        assert [row.field_key for row in rows[-len(expected):]] == expected, scope
        for row in rows[-len(expected):]:
            assert row.locked and row.is_active and not row.required and not row.is_custom
            update_order_form_field(seeded_db, row.id, required=True, actor="pytest")
            with pytest.raises(Validation, match="请上传"):
                validate_payment_proof(seeded_db, scope, None, key=row.field_key)
            set_order_form_field_active(seeded_db, row.id, False, actor="pytest")
            validate_payment_proof(seeded_db, scope, None, key=row.field_key)
            with pytest.raises(Validation, match="未启用"):
                validate_payment_proof(seeded_db, scope, ["fake"], key=row.field_key)
    seed_catalog(seeded_db)
    proofs = seeded_db.scalars(select(OrderFormField).where(
        OrderFormField.field_key.in_(["proof_images", "expense_proof_images"]),
        OrderFormField.order_type_code.in_(scopes),
    )).all()
    assert len(proofs) == len(scopes)
    assert all(row.required and not row.is_active for row in proofs)
