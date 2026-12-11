"""MASTER-01 业务类型与编号规则的 Service 测试。"""
from __future__ import annotations

import pytest

from app.core.errors import AppError, ErrorCode
from app.domain.enums import AuditAction, EventType
from app.domain.options import OptionSet
from app.domain.trade_models.form_config import OrderFormField
from app.settings.field_definitions.catalog_seed import seed_catalog
from app.settings.field_definitions.order_types import create_order_type


def test_audit_action_labels_match_frontend():
    import re
    from _repo import REPO_ROOT
    from app.settings.field_definitions.value_labels import NESTED_VALUE_LABELS

    root = REPO_ROOT
    source = (root / "frontend/src/shared/lib/labels.ts").read_text(encoding="utf-8")
    section = source.split("export const AUDIT_ACTION_LABEL:", 1)[1].split("};", 1)[0]
    labels = dict(re.findall(r'^\s*(\w+):\s*"([^\"]*)"', section, re.MULTILINE))
    assert labels
    assert labels == NESTED_VALUE_LABELS["action"]


class TestOrderTypes:
    def test_retired_order_type_cannot_be_created(self, seeded_db):
        with pytest.raises(AppError, match="已下线"):
            create_order_type(seeded_db, code="DFQ", name="代分期", actor="pytest")

    def test_catalog_seed_is_idempotent_and_sets_cancel_flow_direction(self, db):
        seed_catalog(db, actor="pytest")
        db.commit()

        first_option_count = db.query(OptionSet).count()
        first_field_count = db.query(OrderFormField).count()
        cancel_amount = db.query(OrderFormField).filter_by(
            order_type_code="ORDERCANC", field_key="cancel_amount"
        ).one()
        assert cancel_amount.flow_direction == "IN"

        seed_catalog(db, actor="second")
        db.commit()

        assert db.query(OptionSet).count() == first_option_count
        assert db.query(OrderFormField).count() == first_field_count

    def test_order_event_dictionary_excludes_retired_cost_event(self, db):
        seed_catalog(db, actor="pytest")
        db.commit()

        event_types = db.query(OptionSet).filter_by(code="ORDER_EVENT_TYPE").one()
        values = [item["value"] for item in event_types.options or []]
        labels = [item["label"] for item in event_types.options or []]
        assert values == ["BUY", "SELL", "DELIVER", "CANCEL", "OPERATE", "REBATE"]
        assert "COST" not in values
        assert "PAYMENT" not in values
        assert "REFUND" not in values
        assert "附加成本" not in labels

    def test_active_event_enum_excludes_legacy_finance_events(self):
        assert [event.value for event in EventType] == [
            "BUY", "SELL", "DELIVER", "CANCEL", "OPERATE", "REBATE"
        ]

    def test_audit_action_dictionary_matches_runtime_enum(self, db):
        from app.settings.field_definitions.value_labels import NESTED_VALUE_LABELS
        seed_catalog(db, actor="pytest")
        db.commit()

        audit_actions = db.query(OptionSet).filter_by(code="AUDIT_ACTION").one()
        values = [item["value"] for item in audit_actions.options or []]
        assert values == [action.value for action in AuditAction]
        labels = NESTED_VALUE_LABELS["action"]
        assert all(item["label"] == labels[item["value"]] for item in audit_actions.options if item["value"] in labels)

    def test_duplicate_business_code_rejected(self, seeded_db):
        with pytest.raises(AppError) as exc:
            create_order_type(
                seeded_db, code="HS", name="重复回收", actor="pytest"
            )
        assert exc.value.code == ErrorCode.DUPLICATE_CODE


class TestLookupAndZeroPrincipal:
    """Task #5 补口：代码查找 NotFound、零本金开关更新与种子回填分支。"""

    def test_require_order_type_by_code_success_and_not_found(self, db):
        from app.settings.field_definitions.order_types import require_order_type_by_code

        created = create_order_type(
            db, code="HS", name="查找类型", actor="pytest"
        )
        db.commit()
        assert require_order_type_by_code(db, "HS").id == created.id

        with pytest.raises(AppError) as exc:
            require_order_type_by_code(db, "NOPE")
        assert exc.value.code == ErrorCode.RESOURCE_NOT_FOUND

    def test_update_zero_principal_flag_roundtrip(self, seeded_db):
        from app.settings.field_definitions.order_types import (
            get_order_type_by_code,
            update_order_type,
        )

        dg = get_order_type_by_code(seeded_db, "DG")
        assert dg.is_zero_principal is True

        update_order_type(seeded_db, dg.id, actor="pytest", is_zero_principal=False)
        assert get_order_type_by_code(seeded_db, "DG").is_zero_principal is False

        update_order_type(seeded_db, dg.id, actor="pytest", is_zero_principal=True)
        assert get_order_type_by_code(seeded_db, "DG").is_zero_principal is True

    def test_update_zero_principal_rejects_non_bool(self, seeded_db):
        from app.settings.field_definitions.order_types import (
            get_order_type_by_code,
            update_order_type,
        )

        dg = get_order_type_by_code(seeded_db, "DG")
        with pytest.raises(AppError):
            update_order_type(seeded_db, dg.id, actor="pytest", is_zero_principal="yes")

    def test_seed_repairs_mutated_audit_action_options(self, db):
        """AUDIT_ACTION 是只读系统字典：被改动后重跑种子必须修正回来。"""
        from sqlalchemy import select

        seed_catalog(db, actor="pytest")
        db.commit()
        row = db.scalar(select(OptionSet).where(OptionSet.code == "AUDIT_ACTION"))
        original = row.options
        row.options = [{"value": "TAMPERED", "label": "篡改"}]
        db.commit()

        seed_catalog(db, actor="pytest")
        db.commit()
        db.refresh(row)
        assert row.options == original
        assert row.options != [{"value": "TAMPERED", "label": "篡改"}]

    @pytest.mark.parametrize("scope", ["SALEREC", "SALETH"])
    def test_seed_preserves_existing_sale_payment_method_options(self, db, scope):
        """重跑种子保留已有配置，包括管理员清空的选项。"""
        from sqlalchemy import select

        seed_catalog(db, actor="pytest")
        db.commit()
        field = db.scalar(
            select(OrderFormField).where(
                OrderFormField.order_type_code == scope,
                OrderFormField.field_key == "payment_method",
            )
        )
        assert field is not None
        assert field.options
        field.options = None
        db.commit()

        seed_catalog(db, actor="pytest")
        db.commit()
        db.refresh(field)
        assert field.options is None

        field.options = []
        db.commit()
        seed_catalog(db, actor="pytest")
        db.commit()
        db.refresh(field)
        assert field.options == []

        # 管理员配置过的非空 options 不被覆盖
        field.options = [{"value": "ADMIN", "label": "管理员自定义"}]
        db.commit()
        seed_catalog(db, actor="pytest")
        db.commit()
        db.refresh(field)
        assert field.options == [{"value": "ADMIN", "label": "管理员自定义"}]


def test_initialization_does_not_accept_custom_order_prefix(db):
    with pytest.raises(TypeError, match="sequence_prefix"):
        create_order_type(db, code="HS", name="回收", sequence_prefix="CUSTOM", actor="pytest")


def test_order_types_http_exposes_zero_principal_flag(seeded_client, headers):
    response = seeded_client.get("/api/order-types", headers=headers)
    assert response.status_code == 200
    types = {item["code"]: item["is_zero_principal"] for item in response.json()}
    assert types["HS"] is False
    assert types["DG"] is True


def test_reorder_order_types_rejects_stale_order(seeded_client, headers):
    original = [row["id"] for row in seeded_client.get("/api/order-types", headers=headers).json()]
    reordered = list(reversed(original))
    response = seeded_client.put("/api/order-types/order", json={"ids": reordered, "expected_ids": original}, headers=headers)
    assert response.status_code == 200, response.text
    assert [row["id"] for row in seeded_client.get("/api/order-types", headers=headers).json()] == reordered
    stale = seeded_client.put("/api/order-types/order", json={"ids": original, "expected_ids": original}, headers=headers)
    assert stale.status_code == 409
