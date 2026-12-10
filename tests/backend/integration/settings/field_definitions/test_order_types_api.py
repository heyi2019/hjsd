"""MASTER-01 T02 / BAS-02 API：业务类型主数据与零本金规则。"""
from __future__ import annotations

from app.settings.field_definitions.classification import classification_for_order_type

ORDER_TYPES = "/api/order-types"


def test_business_type_name_remains_required(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.form_config import OrderFormField
    from app.settings.field_definitions.catalog_seed import seed_catalog

    seed_catalog(seeded_db, actor="pytest")
    field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "SYSORDER", OrderFormField.field_key == "name"))
    seeded_db.commit()
    fields = seeded_client.get("/api/order-form-fields", params={"order_type_code": "SYSORDER", "include_inactive": "true"}, headers=headers)
    assert fields.status_code == 200, fields.text
    name_field = next(row for row in fields.json() if row["field_key"] == "name")
    assert name_field["required_locked"] is True
    order_type = next(row for row in seeded_client.get(ORDER_TYPES, headers=headers).json() if row["code"] == "HS")
    assert seeded_client.patch(f"/api/order-form-fields/{field.id}", json={"required": False}, headers=headers).status_code == 422
    assert seeded_client.patch(f"/api/order-form-fields/{field.id}/active", params={"active": "false"}, headers=headers).status_code == 422
    assert seeded_client.patch(f"{ORDER_TYPES}/{order_type['id']}", json={"name": ""}, headers=headers).status_code == 422
    saved = seeded_client.patch(f"{ORDER_TYPES}/{order_type['id']}", json={"name": None}, headers=headers)
    assert saved.status_code == 200
    assert saved.json()["name"] == order_type["name"]


def test_creating_business_type_through_api_is_not_supported(client, headers):
    response = client.post(ORDER_TYPES, json={"code": "TB", "name": "其他类型"}, headers=headers)
    assert response.status_code == 405


def test_other_business_type_cannot_be_created_in_service(seeded_db):
    import pytest
    from app.core.errors import Validation
    from app.settings.field_definitions.order_types import create_order_type

    with pytest.raises(Validation, match="仅支持回收、提号和代挂"):
        create_order_type(seeded_db, code="TB", name="其他类型", actor="pytest")


def test_update_description_can_be_cleared_without_changing_omitted_fields(client, headers, seeded_db):
    created = next(item for item in client.get(ORDER_TYPES, headers=headers).json() if item["code"] == "HS")
    assert client.patch(f"{ORDER_TYPES}/{created['id']}", json={"description": "原说明"}, headers=headers).status_code == 200
    renamed = client.patch(f"{ORDER_TYPES}/{created['id']}", json={"name": "改名"}, headers=headers)
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["description"] == "原说明"
    cleared = client.patch(f"{ORDER_TYPES}/{created['id']}", json={"description": None}, headers=headers)
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["description"] is None
    assert cleared.json()["name"] == "改名"


def test_business_classification_is_fixed_per_order_type():
    assert classification_for_order_type("HS") == {
        "business_mode": "SELF",
        "business_type": "RECOVERY",
        "value_added_service": None,
    }
    assert classification_for_order_type("TH")["business_mode"] == "DISTRIBUTION"
    assert classification_for_order_type("DG")["business_type"] == "CONSIGNMENT"


def test_seeded_business_visible(client, seeded_db, headers):
    body = client.get(ORDER_TYPES, headers=headers).json()
    codes = {item["code"] for item in body}
    assert {"HS", "TH", "DG"} <= codes
    by_code = {item["code"]: item for item in body}
    assert by_code["HS"]["business_mode"] == "SELF"
    assert by_code["TH"]["business_mode"] == "DISTRIBUTION"
    assert by_code["DG"]["business_type"] == "CONSIGNMENT"


def test_existing_business_type_can_be_disabled_and_enabled(client, headers, seeded_db):
    order_type = next(item for item in client.get(ORDER_TYPES, headers=headers).json() if item["code"] == "HS")
    for active in (False, True):
        response = client.patch(f"{ORDER_TYPES}/{order_type['id']}/active", params={"is_active": active}, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()["is_active"] is active
