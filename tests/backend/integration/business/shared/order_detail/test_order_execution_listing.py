"""API-01 订单详情编辑的上架和下架事件契约。"""

from uuid import uuid4

from datetime import date

import pytest
pytestmark = pytest.mark.db
from integration.shared.execution_snapshot import event_original
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.domain.trade_models.order import OrderEvent

def test_detail_normalizes_mixed_operation_timestamps_before_sorting(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="mixed-operation-times", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    first, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    second, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 2), actor="pytest", form_extra={"consignment_platforms": ["平台乙"]})
    first.form_extra = {**first.form_extra, "listed_at": "2026-10-01T10:00:00+08:00"}
    second.form_extra = {**second.form_extra, "listed_at": "2026-10-02T11:00:00"}
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert response.status_code == 200, response.text
    body = response.json()
    rows = body["detail_view"]["operation_rows"]
    listing = next(row for row in rows if row["key"] == "consignment")
    assert listing["event_id"] == second.id
    assert listing["occurred_at"] == "2026-10-02T11:00:00"
    event = next(item for item in body["orders"][0]["events"] if item["id"] == first.id)
    assert event["occurred_at"] == "2026-10-01T10:00:00"
    assert event["form_extra"]["listed_at"] == "2026-10-01T10:00:00"
    light = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers, params={"action": "offsale"})
    assert light.status_code == 200, light.text
    assert "detail_view" not in light.json()
    assert light.json()["orders"][0]["active_consignments"] == body["orders"][0]["active_consignments"]
    assert light.json()["orders"][0]["events"][0]["operator"] == event["operator"]


@pytest.mark.parametrize(("kind", "key"), [
    ("CONSIGNMENT", "consignment"), ("UNLIST", "unlist"), ("DESCRIPTION", "description"), ("IMAGE", "images"),
])
def test_edited_operation_time_matches_execution_rows(seeded_client, seeded_db, headers, kind, key):
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 12, 1), actor="pytest",
                         account_snapshot={"game_account": "operation-time"})
    extra = {}
    if kind in {"CONSIGNMENT", "UNLIST"}:
        extra = {"consignment_platforms": ["平台甲"]}
    if kind == "UNLIST":
        listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT",
                                occurred_on=order.trade_date, actor="pytest", form_extra=extra)
        extra = {**extra, "consignment_event_id": listing.id, "platform_unlist_scope": "PLATFORM"}
    event, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type=kind,
                          occurred_on=order.trade_date, actor="pytest", form_extra=extra)
    seeded_db.commit()
    selected = "2026-12-06T16:31:00"
    saved = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": event.id, "amount": "0", "expected_amount": "0", "occurred_at": selected,
        "expected": event_original(seeded_db, event.id, "occurred_at"),
    }]})
    assert saved.status_code == 200, saved.text
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    view = detail["detail_view"]
    assert next(row["occurred_at"] for row in view["operation_rows"] if row["key"] == key) == selected
    execution = next(row for row in view["execution_rows"] if row["event_id"] == event.id)
    assert execution["occurred_at"] == selected
    assert execution["category"] == "OPERATING"
    assert execution["action"] == {"images": "作图", "description": "描述", "consignment": "上架", "unlist": "下架"}[key]
    if kind == "CONSIGNMENT":
        assert detail["orders"][0]["active_consignments"][0]["listed_at"] == selected
    if kind == "UNLIST":
        seeded_db.refresh(event)
        assert event.occurred_on == date(2026, 12, 6)
        assert view["lifecycle"]["removed_at"] == selected


def test_new_unlisting_requires_valid_active_listing_and_stores_event_id(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="select-active-listing", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    def submit(extra, key=None):
        auth = {**headers, "Idempotency-Key": key} if key else headers
        return seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=auth, json={"events": [], "new_events": [{"operation_type": "UNLIST", "occurred_at": "2026-10-02T11:00:00", "form_extra": extra}]})
    assert submit({"platform_unlist_scope": "PLATFORM", "consignment_platforms": ["平台甲"]}).status_code == 422
    assert submit({"platform_unlist_scope": "PLATFORM", "consignment_event_id": listing.id, "consignment_platforms": ["平台乙"]}).status_code == 422
    valid = {"platform_unlist_scope": "PLATFORM", "consignment_event_id": listing.id, "consignment_platforms": ["平台甲"]}
    assert submit(valid, "same-event").status_code == 200
    assert submit(valid, "same-event").status_code == 200
    assert submit(valid).status_code == 422
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    assert sum((e.form_extra or {}).get("operation_type") == "UNLIST" for e in events) == 1


def test_detail_unlisting_normalizes_platform_before_saving(seeded_client, seeded_db, headers):
    from app.business.shared.listing_state import active_listings
    account = create_account(seeded_db, game_account="whitespace-platform-unlisting", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    url = f"/api/orders/{order.id}/execution-edit"
    def submit(platform):
        return seeded_client.patch(url, headers=headers, json={"events": [], "new_events": [{"operation_type": "UNLIST", "occurred_at": "2026-10-02T11:00:00", "form_extra": {"platform_unlist_scope": "PLATFORM", "consignment_event_id": listing.id, "consignment_platforms": [platform]}}]})
    assert submit(" 平台甲 ").status_code == 200
    event = next(event for event in seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all() if (event.form_extra or {}).get("operation_type") == "UNLIST")
    assert event.form_extra["consignment_platforms"] == ["平台甲"]
    assert active_listings(seeded_db, order.id) == set()
    assert submit("平台甲").status_code == 422


def test_cannot_relist_platform_before_it_is_unlisted(seeded_db):
    from app.core.errors import Validation
    account = create_account(seeded_db, game_account="duplicate-platform", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    with pytest.raises(Validation):
        post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST", occurred_on=date(2026, 10, 2), actor="pytest", form_extra={"platform_unlist_scope": "PLATFORM", "consignment_event_id": listing.id, "consignment_platforms": ["平台甲"]})
    post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 3), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})


def test_duplicate_platforms_in_single_listing_rejected_on_create_and_edit(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="duplicate-single-listing", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    duplicate = ["平台甲", " 平台甲 "]
    create = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [], "new_events": [{"operation_type": "CONSIGNMENT", "occurred_at": "2026-10-02T11:00:00", "form_extra": {"consignment_platforms": duplicate}}]})
    assert create.status_code == 422, create.text
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台乙"]})
    edit = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": duplicate}, "expected": event_original(seeded_db, listing.id, 'form_extra')}]})
    assert edit.status_code == 422, edit.text


def test_edit_listing_cannot_change_to_another_active_platform(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="edit-duplicate-listing", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    first, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台乙"]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": first.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": ["平台乙"]}, "expected": event_original(seeded_db, first.id, 'form_extra')}]})
    assert response.status_code == 422, response.text


@pytest.mark.parametrize("new_type", ["DESCRIPTION", "UNLIST", None])
def test_existing_listing_operation_type_cannot_be_changed(seeded_client, seeded_db, headers, new_type):
    from app.business.shared.listing_state import active_listings
    account = create_account(seeded_db, game_account="edit-operation-type", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    extra = {"consignment_platforms": ["平台甲"]}
    if new_type is not None:
        extra["operation_type"] = new_type
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": extra, "expected": event_original(seeded_db, listing.id, 'form_extra')}]})
    assert response.status_code == 422, response.text
    assert active_listings(seeded_db, order.id) == {(listing.id, "平台甲")}


@pytest.mark.parametrize("change", [
    {"consignment_platforms": ["平台乙"]},
    {"platform_unlist_scope": "SYSTEM"},
    {"consignment_event_id": None},
    {"operation_type": "DESCRIPTION"},
])
def test_linked_unlisting_target_cannot_be_changed(seeded_client, seeded_db, headers, change):
    account = create_account(seeded_db, game_account="locked-unlisting", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    extra = {"operation_type": "UNLIST", "consignment_event_id": listing.id, "consignment_platforms": ["平台甲"], "platform_unlist_scope": "PLATFORM"}
    unlisting, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST", occurred_on=date(2026, 10, 2), actor="pytest", form_extra=extra)
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": unlisting.id, "expected_amount": "0", "amount": "0", "form_extra": {**extra, **change}, "expected": event_original(seeded_db, unlisting.id, 'form_extra')}]})
    assert response.status_code == 422, response.text


def test_unlinked_unlisting_cannot_gain_listing_association(seeded_client, seeded_db, headers):
    from app.business.shared.listing_state import active_listings
    account = create_account(seeded_db, game_account="edit-unlinked-unlisting", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    unlisting, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST", occurred_on=date(2026, 10, 2), actor="pytest", form_extra={"platform_unlist_scope": "PLATFORM", "consignment_platforms": ["平台甲"]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": unlisting.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "UNLIST", "platform_unlist_scope": "PLATFORM", "consignment_platforms": ["平台甲"], "consignment_event_id": listing.id}, "expected": event_original(seeded_db, unlisting.id, 'form_extra')}]})
    assert response.status_code == 422, response.text
    assert active_listings(seeded_db, order.id) == {(listing.id, "平台甲")}


@pytest.mark.parametrize("new_time", ["2026-11-30T09:15:00", "2026-12-05T09:15:00"])
def test_edit_system_offsale_time_updates_profit_and_linked_records(seeded_client, seeded_db, headers, new_time):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.business.orders.event_processing.consignment import platform_unlist_consignment, register_consignment
    from app.core.security import DEV_USERS
    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "edit-system-offsale-time"})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                                     form_extra={"consignment_platforms": ["平台甲", "平台乙", "平台丙"]})
    platform, _ = platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 2), actor="pytest",
                                              form_extra={"consignment_event_id": listing.id, "consignment_platforms": ["平台丙"], "platform_unlist_scope": "PLATFORM"})
    income = create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1), actor="pytest",
                             direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="100")
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 12, 3),
                      unlisted_at="2026-12-03T12:00"), seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.commit()
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    system_events = [event for event in events if (event.form_extra or {}).get("platform_unlist_scope") == "SYSTEM"]
    assert len(system_events) == 2
    snapshots = {event.id: event_original(seeded_db, event.id, "occurred_at") for event in system_events}
    url = f"/api/orders/{order.id}/execution-edit"
    def edit(event, when):
        return {"id": event.id, "amount": "0", "expected_amount": "0", "occurred_at": when, "expected": snapshots[event.id]}
    conflict = seeded_client.patch(url, headers=headers, json={"events": [
        edit(system_events[0], new_time), edit(system_events[1], "2026-12-08T09:15:00"),
    ]})
    assert conflict.status_code == 422, conflict.text
    saved = seeded_client.patch(url, headers=headers, json={"events": [edit(system_events[0], new_time)]})
    assert saved.status_code == 200, saved.text
    seeded_db.refresh(order)
    assert order.form_extra["platform_unlisted_at"] == new_time
    for event in system_events:
        seeded_db.refresh(event)
        assert event.form_extra["platform_unlisted_at"] == new_time
        assert event.occurred_on == date.fromisoformat(new_time[:10])
    seeded_db.refresh(platform)
    assert platform.occurred_on == date(2026, 11, 2)
    seeded_db.refresh(income)
    assert income.occurred_on == date(2026, 11, 1) and income.amount == 100
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    assert detail["detail_view"]["lifecycle"]["removed_at"] == new_time
    report = order_profit_detail(seeded_db, from_date=date.fromisoformat(new_time[:10]), to_date=date.fromisoformat(new_time[:10]))
    assert [(row["order_id"], row["sale_date"], row["net_profit"]) for row in report["items"]] == [(order.id, new_time[:10], 100)]
    assert order_profit_detail(seeded_db, from_date=date(2026, 12, 3), to_date=date(2026, 12, 3))["items"] == []
    stale = seeded_client.patch(url, headers=headers, json={"events": [edit(system_events[1], "2026-12-08T09:15:00")]})
    assert stale.status_code == 409, stale.text


@pytest.mark.parametrize(("case", "value"), [
    ("input", "2027-01-04T09:15:00+08:00"),
    ("input", "2027-01-04T09:15:00Z"),
    ("record", "2026-12-03T15:00:00"),
    ("record", "2026-12-03T12:00:00+08:00"),
    ("record", None),
])
def test_edit_system_offsale_rejects_ambiguous_times(seeded_client, seeded_db, headers, case, value):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.business.orders.event_processing.consignment import register_consignment
    from app.core.database import get_db
    from app.core.security import DEV_USERS
    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"ambiguous-offsale-{case}"})
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                         form_extra={"consignment_platforms": ["平台甲", "平台乙"]})
    income = create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1), actor="pytest",
                             direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="100")
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 12, 3),
                      unlisted_at="2026-12-03T12:00"), seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    events = [event for event in seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id))
              if (event.form_extra or {}).get("platform_unlist_scope") == "SYSTEM"]
    assert len(events) == 2
    event = events[0]
    if case == "record":
        event.form_extra = {**event.form_extra, "platform_unlisted_at": value}
    seeded_db.commit()
    before = {item.id: (item.occurred_on, item.posted_at, dict(item.form_extra)) for item in events}
    original_note = order.note

    def transactional_db():
        try:
            yield seeded_db
            seeded_db.commit()
        except Exception:
            seeded_db.rollback()
            raise

    seeded_client.app.dependency_overrides[get_db] = transactional_db
    requested = value if case == "input" else "2027-01-04T09:15:00"
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": event.id, "amount": "0", "expected_amount": "0", "occurred_at": requested,
        "expected": event_original(seeded_db, event.id, "occurred_at"),
    }], "orders": [{"order_id": order.id, "note": "不应保存", "expected": {"note": original_note}}]})
    assert response.status_code == 422, response.text
    seeded_db.refresh(order)
    seeded_db.refresh(income)
    assert order.form_extra["platform_unlisted_at"] == "2026-12-03T12:00"
    assert order.note == original_note
    assert income.amount == 100 and income.occurred_on == date(2026, 11, 1)
    for item in events:
        seeded_db.refresh(item)
        assert (item.occurred_on, item.posted_at, item.form_extra) == before[item.id]
    report = order_profit_detail(seeded_db, from_date=date(2026, 12, 3), to_date=date(2026, 12, 3))
    assert [(row["order_id"], row["net_profit"]) for row in report["items"]] == [(order.id, 100)]


@pytest.mark.parametrize(("field", "value"), [
    ("platform_unlisted_at", "2026-11-15T10:00:00"),
    ("platform_unlist_scope", "PLATFORM"),
])
@pytest.mark.parametrize("writer", ["detail", "order_update"])
def test_order_extra_cannot_change_system_offsale_recognition(seeded_client, seeded_db, headers, field, value, writer):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.editing.mutations import update_order
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.business.orders.event_processing.consignment import register_consignment
    from app.core.errors import Validation
    from app.core.security import DEV_USERS
    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"protected-system-offsale-{field}"})
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                         form_extra={"consignment_platforms": ["平台甲"]})
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1), actor="pytest",
                    direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="100")
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 12, 3),
                      unlisted_at="2026-12-03T12:00"), seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.commit()
    original = (order.form_extra or {}).get(field)
    if writer == "detail":
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "orders": [{"order_id": order.id, "form_extra": {field: value},
                                       "expected": {"form_extra": {field: original}}}],
        })
        assert response.status_code == 422, response.text
    else:
        with pytest.raises(Validation):
            update_order(seeded_db, order.id, actor="pytest", form_extra={field: value})
    seeded_db.refresh(order)
    assert order.form_extra[field] == original
    values = {"platform_unlisted_at": order.form_extra["platform_unlisted_at"],
              "platform_unlist_scope": "SYSTEM", "handover_note": "已核对"}
    if writer == "detail":
        expected = {key: order.form_extra.get(key) for key in values}
        saved = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "orders": [{"order_id": order.id, "form_extra": values,
                                       "expected": {"form_extra": expected}}],
        })
        assert saved.status_code == 200, saved.text
        seeded_db.refresh(order)
    else:
        update_order(seeded_db, order.id, actor="pytest", form_extra=values)
        seeded_db.flush()
    assert order.form_extra["handover_note"] == "已核对"
    rows = order_profit_detail(seeded_db, from_date=date(2026, 12, 3), to_date=date(2026, 12, 3))["items"]
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, 100)]


def test_system_unlisting_time_cannot_be_changed_only_in_event_extra(seeded_client, seeded_db, headers):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.business.orders.event_processing.consignment import register_consignment
    from app.core.security import DEV_USERS

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "protected-system-unlisting-time"})
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                         form_extra={"consignment_platforms": ["平台甲", "平台乙"]})
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 12, 3),
                      unlisted_at="2026-12-03T12:00"), seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.commit()
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all()
    unlistings = [event for event in events if (event.form_extra or {}).get("platform_unlist_scope") == "SYSTEM"]
    assert len(unlistings) == 2
    event = unlistings[0]
    changed_extra = {**event.form_extra, "platform_unlisted_at": "2026-12-03T15:00:00"}
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": event.id, "amount": "0", "expected_amount": "0", "form_extra": changed_extra,
        "expected": event_original(seeded_db, event.id, "form_extra"),
    }]})
    assert response.status_code == 422, response.text
    seeded_db.refresh(order)
    assert order.form_extra["platform_unlisted_at"] == "2026-12-03T12:00"
    for event in unlistings:
        seeded_db.refresh(event)
        assert event.form_extra["platform_unlisted_at"] == "2026-12-03T12:00"


def test_order_date_shift_with_unchanged_extra_keeps_offsale_profit_in_sync(seeded_db):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.editing.mutations import update_order
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.business.orders.event_processing.consignment import register_consignment
    from app.core.security import DEV_USERS
    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "system-offsale-shift-with-extra"})
    register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                         form_extra={"consignment_platforms": ["平台甲"]})
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1), actor="pytest",
                    direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="100")
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 12, 3),
                      unlisted_at="2026-12-03T12:00"), seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    extra = {**order.form_extra, "handover_note": "已核对"}
    update_order(seeded_db, order.id, actor="pytest", trade_date=date(2026, 11, 2), form_extra=extra)
    seeded_db.flush()
    event = next(event for event in seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id))
                 if (event.form_extra or {}).get("platform_unlist_scope") == "SYSTEM")
    assert order.form_extra["platform_unlisted_at"] == "2026-12-04T12:00:00"
    assert event.form_extra["platform_unlisted_at"] == "2026-12-04T12:00:00"
    assert order.form_extra["handover_note"] == "已核对"
    assert order_profit_detail(seeded_db, from_date=date(2026, 12, 3), to_date=date(2026, 12, 3))["items"] == []
    rows = order_profit_detail(seeded_db, from_date=date(2026, 12, 4), to_date=date(2026, 12, 4))["items"]
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, 100)]


@pytest.mark.parametrize("scenario", ["never_listed", "all_platforms_unlisted", "cancelled_in_stock"])
def test_system_offsale_without_active_platform_has_editable_record(seeded_client, seeded_db, headers, scenario):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.business.shared.cancellation.cancellation_model import cancel_order
    from app.business.orders.event_processing.consignment import platform_unlist_consignment, register_consignment
    from app.core.security import DEV_USERS
    from app.domain.trade_models.cashflow import Cashflow
    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": f"system-offsale-no-platform-{scenario}"})
    platform_event = None
    if scenario == "all_platforms_unlisted":
        listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                                         form_extra={"consignment_platforms": ["平台甲"]})
        platform_event, _ = platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 2), actor="pytest",
            form_extra={"platform_unlist_scope": "PLATFORM", "consignment_event_id": listing.id,
                        "consignment_platforms": ["平台甲"]})
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1), actor="pytest",
                    direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="100")
    if scenario == "cancelled_in_stock":
        cancel_order(seeded_db, order.id, actor="pytest", reason="取消代挂")
    seeded_db.commit()
    flows_before = seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                                     .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all()
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 12, 3),
                      unlisted_at="2026-12-03T12:00"), seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.commit()
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200, detail.text
    events = [event for event in detail.json()["orders"][0]["events"]
              if event["event_type"] == "OPERATE" and event["form_extra"].get("platform_unlist_scope") == "SYSTEM"]
    assert len(events) == 1
    event_id = events[0]["id"]
    assert events[0]["occurred_at"] == "2026-12-03T12:00:00"
    assert any(row["event_id"] == event_id for row in detail.json()["detail_view"]["execution_rows"])
    operation = next(row for row in detail.json()["detail_view"]["operation_rows"] if row["key"] == "unlist")
    assert operation["action"] == "本系统下架" and operation["content"] == "本系统"
    assert seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                             .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all() == flows_before
    saved = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": event_id, "amount": "0", "expected_amount": "0", "occurred_at": "2027-01-04T09:00:00",
        "expected": event_original(seeded_db, event_id, "occurred_at"),
    }]})
    assert saved.status_code == 200, saved.text
    seeded_db.refresh(order)
    assert order.form_extra["platform_unlisted_at"] == "2027-01-04T09:00:00"
    assert order_profit_detail(seeded_db, from_date=date(2026, 12, 3), to_date=date(2026, 12, 3))["items"] == []
    rows = order_profit_detail(seeded_db, from_date=date(2027, 1, 4), to_date=date(2027, 1, 4))["items"]
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, 100)]
    if platform_event is not None:
        seeded_db.refresh(platform_event)
        assert platform_event.occurred_on == date(2026, 11, 2)
    assert seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                             .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all() == flows_before


def test_edit_platform_unlisting_keeps_system_offsale_time(seeded_client, seeded_db, headers):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.business.orders.event_processing.consignment import platform_unlist_consignment, register_consignment
    from app.core.security import DEV_USERS
    from app.domain.trade_models.account import Account
    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "platform-time-separate-from-system"})
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                                     form_extra={"consignment_platforms": ["平台甲", "平台乙"]})
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1), actor="pytest",
                    direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="100")
    platform, _ = platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 2), actor="pytest",
                                              form_extra={"consignment_event_id": listing.id, "consignment_platforms": ["平台甲"], "platform_unlist_scope": "PLATFORM"})
    assert order_profit_detail(seeded_db)["items"] == []
    platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 3), actor="pytest",
                                form_extra={"consignment_event_id": listing.id, "consignment_platforms": ["平台乙"], "platform_unlist_scope": "PLATFORM"})
    assert order.status == "ACTIVE" and seeded_db.get(Account, order.account_id).status == "WAITING"
    assert order_profit_detail(seeded_db)["items"] == []
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 12, 3),
                      unlisted_at="2026-12-03T12:00"), seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": platform.id, "amount": "0", "expected_amount": "0", "occurred_at": "2026-12-05T09:15:00",
        "expected": event_original(seeded_db, platform.id, "occurred_at"),
    }]})
    assert response.status_code == 200, response.text
    seeded_db.refresh(order)
    seeded_db.refresh(platform)
    assert platform.form_extra["platform_unlisted_at"] == "2026-12-05T09:15:00"
    assert order.form_extra["platform_unlisted_at"] == "2026-12-03T12:00"
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    assert detail["detail_view"]["lifecycle"]["removed_at"] == "2026-12-03T12:00:00"
    report = order_profit_detail(seeded_db, from_date=date(2026, 12, 3), to_date=date(2026, 12, 3))
    assert [(row["order_id"], row["sale_date"], row["net_profit"]) for row in report["items"]] == [(order.id, "2026-12-03", 100)]
    assert order_profit_detail(seeded_db, from_date=date(2026, 12, 5), to_date=date(2026, 12, 5))["items"] == []


@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
def test_detail_edit_cannot_create_system_unlisting(seeded_client, seeded_db, headers, order_type):
    inventory_type = {"HS": "RECOVERY", "TH": "PICKUP", "DG": "CONSIGNMENT"}[order_type]
    account = create_account(seeded_db, game_account=f"system-unlist-{order_type}", business_mode="SELF" if order_type == "HS" else "DISTRIBUTION", inventory_type=inventory_type, actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [], "new_events": [{"operation_type": "UNLIST", "occurred_at": "2026-10-02T11:00:00", "form_extra": {"platform_unlist_scope": "SYSTEM"}}]})
    assert response.status_code == 422, response.text


def test_single_event_endpoint_cannot_fake_system_unlisting(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="direct-system-unlist", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"event_type": "OPERATE", "operation_type": "UNLIST", "occurred_on": "2026-10-02", "form_extra": {"platform_unlist_scope": "SYSTEM"}})
    assert response.status_code == 422, response.text


def test_platform_unlisting_endpoint_requires_active_listing_on_same_order(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="api-platform-unlist", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    other_account = create_account(seeded_db, game_account="api-platform-other", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    other_order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=other_account.id)
    other_listing, _ = post_event(seeded_db, other_order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    def submit(extra):
        return seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"event_type": "OPERATE", "operation_type": "UNLIST", "occurred_on": "2026-10-02", "reason": "平台停售", "form_extra": {"platform_unlist_scope": "PLATFORM", **extra}})
    assert submit({"consignment_event_id": 999999, "consignment_platforms": ["不存在的平台"]}).status_code == 422
    assert submit({"consignment_event_id": other_listing.id, "consignment_platforms": ["平台甲"]}).status_code == 422
    assert submit({"consignment_event_id": listing.id, "consignment_platforms": ["平台乙"]}).status_code == 422
    assert submit({"consignment_platforms": ["平台甲"]}).status_code == 422
    valid = {"consignment_event_id": listing.id, "consignment_platforms": ["平台甲"]}
    response = submit(valid)
    assert response.status_code == 201
    assert response.json()["event"]["reason"] == "平台停售"
    assert submit(valid).status_code == 422


@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
def test_edit_platform_unlisting_cannot_be_changed_to_system(seeded_client, seeded_db, headers, order_type):
    account = create_account(seeded_db, game_account=f"edit-system-unlist-{order_type}", business_mode="SELF" if order_type == "HS" else "DISTRIBUTION", inventory_type={"HS": "RECOVERY", "TH": "PICKUP", "DG": "CONSIGNMENT"}[order_type], actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"platform_unlist_scope": "PLATFORM", "consignment_platforms": ["平台甲"]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "UNLIST", "platform_unlist_scope": "SYSTEM"}, "expected": event_original(seeded_db, event.id, 'form_extra')}]})
    assert response.status_code == 422, response.text


def test_existing_system_unlisting_target_locked_but_time_editable(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="existing-system-unlist", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"platform_unlist_scope": "SYSTEM"})
    url = f"/api/orders/{order.id}/execution-edit"
    response = seeded_client.patch(url, headers=headers, json={"events": [{"id": event.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "UNLIST", "platform_unlist_scope": "PLATFORM", "consignment_platforms": ["平台甲"]}, "expected": event_original(seeded_db, event.id, 'form_extra')}]})
    assert response.status_code == 422, response.text
    response = seeded_client.patch(url, headers=headers, json={"events": [{"id": event.id, "expected_amount": "0", "amount": "0", "occurred_at": "2026-10-03T11:00:00", "expected": event_original(seeded_db, event.id, 'occurred_at')}]})
    assert response.status_code == 200, response.text


def test_order_detail_edit_can_add_platform_operation_row_with_its_own_time_and_price(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="add-platform-row", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    seeded_db.commit()

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "new_events": [{
            "operation_type": "CONSIGNMENT",
            "occurred_at": "2026-10-03T12:34:00",
            "operator_user_ids": [1],
            "form_extra": {"consignment_platforms": ["千寻"], "consignment_price": 123.45},
        }]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "OPERATE"))
    assert event is not None
    assert event.form_extra["consignment_platforms"] == ["千寻"]
    assert event.form_extra["consignment_price"] == 123.45
    assert event.form_extra["listed_at"] == "2026-10-03T12:34:00"
    assert event.posted_at.isoformat() == "2026-10-03T12:34:00"


def test_order_detail_edit_keeps_new_time_when_platform_and_time_change_together(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="edit-platform-row", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra_scope="CONSIGN", form_extra={"consignment_platforms": ["旧平台"], "listed_at": "2026-10-01T10:00:00"})
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "OPERATE"))

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [{
            "id": event.id,
            "expected_amount": "0.00",
            "amount": "0.00",
            "occurred_at": "2026-10-02T11:20:00",
            "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": ["新平台"]},
         "expected": event_original(seeded_db, event.id, 'form_extra', 'occurred_at')}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    edited = seeded_db.get(OrderEvent, event.id)
    assert edited.form_extra["consignment_platforms"] == ["新平台"]
    assert edited.form_extra["listed_at"] == "2026-10-02T11:20:00"
    assert edited.posted_at.isoformat() == "2026-10-02T11:20:00"


def test_batch_listing_edits_keep_unlistings_separate(seeded_client, seeded_db, headers, monkeypatch):
    from app.business.orders.editing import events as editing_events
    active_calls = []
    original_active = editing_events.active_listings
    def counted_active(db, order_id):
        active_calls.append(order_id)
        return original_active(db, order_id)
    monkeypatch.setattr(editing_events, "active_listings", counted_active)
    from sqlalchemy import event as sqlalchemy_event
    locked_queries = []
    def count_locked(_conn, _cursor, statement, _params, _context, _many):
        if "order_events.event_type =" in statement and "order_events.is_posted IS true FOR UPDATE" in statement:
            locked_queries.append(statement)
    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", count_locked)
    account = create_account(seeded_db, game_account="batch-linked-platform", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    pairs = []
    for old in ("旧甲", "旧乙"):
        listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": [old]})
        unlisting, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_event_id": listing.id, "consignment_platforms": [old], "platform_unlist_scope": "PLATFORM"})
        pairs.append((listing, unlisting))
    drafts = [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": [new]}, "expected": event_original(seeded_db, listing.id, 'form_extra')} for (listing, _), new in zip(pairs, ("新甲", "新乙"))]
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": drafts})
    sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", count_locked)
    assert response.status_code == 200, response.text
    assert active_calls == [order.id]
    assert len(locked_queries) == 1
    seeded_db.expire_all()
    assert [seeded_db.get(OrderEvent, unlisting.id).form_extra["consignment_platforms"] for _, unlisting in pairs] == [["新甲"], ["新乙"]]


def test_edit_listing_with_whitespace_updates_linked_unlisting(seeded_client, seeded_db, headers, monkeypatch):
    from app.business.orders.event_processing.consignment import platform_unlist_consignment
    from app.business.shared.listing_state import active_listings
    from app.business.orders.editing import events as editing_events
    calls = []
    original = editing_events._linked_unlistings
    def counted(db, order_id):
        calls.append(order_id)
        return original(db, order_id)
    monkeypatch.setattr(editing_events, "_linked_unlistings", counted)
    account = create_account(seeded_db, game_account="edit-whitespace-platform", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": [" 旧平台 "]})
    unlisting, _ = platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 10, 2), actor="pytest", form_extra={"consignment_event_id": listing.id, "consignment_platforms": ["旧平台"]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": [" 新平台 "]}, "expected": event_original(seeded_db, listing.id, 'form_extra')}]})
    assert response.status_code == 200, response.text
    assert calls == [order.id]
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, unlisting.id).form_extra["consignment_platforms"] == ["新平台"]
    assert active_listings(seeded_db, order.id) == set()


def test_listing_draft_conflict_checks_do_not_rescan_all_drafts(seeded_client, seeded_db, headers, monkeypatch):
    from app.business.orders.editing.schemas import ExecutionEditItem

    account = create_account(seeded_db, game_account="listing-draft-scan", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listings = [post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": [f"原平台{i}"]})[0] for i in range(20)]
    drafts = [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": [f"新平台{i}"]}, "expected": event_original(seeded_db, listing.id, 'form_extra')} for i, listing in enumerate(listings)]
    drafts += [{"id": 100000 + i, "expected_amount": "0", "amount": "0"} for i in range(100)]
    original_getattribute = ExecutionEditItem.__getattribute__
    reads = 0

    def count_reads(item, name):
        nonlocal reads
        if name == "id":
            reads += 1
        return original_getattribute(item, name)

    monkeypatch.setattr(ExecutionEditItem, "__getattribute__", count_reads)
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": drafts})
    assert response.status_code == 404, response.text
    assert reads < 1000, reads


def test_listing_drafts_reject_conflicting_new_platforms(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="listing-draft-collision", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    first, second = [post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": [name]})[0] for name in ("原甲", "原乙")]
    drafts = [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": [platform]}, "expected": event_original(seeded_db, listing.id, 'form_extra')} for listing, platform in ((first, "新甲"), (second, " 新甲 "))]
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": drafts})
    assert response.status_code == 422, response.text
    assert "该平台已上架" in response.text


def test_inactive_listing_draft_does_not_mask_later_conflict(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="listing-inactive-draft", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    first, second = [post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": [name]})[0] for name in ("原甲", "原乙")]
    post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST", occurred_on=date(2026, 10, 2), actor="pytest", form_extra={"consignment_event_id": second.id, "consignment_platforms": ["原乙"], "platform_unlist_scope": "PLATFORM"})
    drafts = [
        {"id": first.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": ["新平台"]}, "expected": event_original(seeded_db, first.id, 'form_extra')},
        {"id": second.id, "expected_amount": "1", "amount": "1", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": ["新平台"]}, "expected": event_original(seeded_db, second.id, 'form_extra')},
    ]
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": drafts})
    assert response.status_code == 409, response.text
    assert "执行记录已被修改" in response.text


def test_repeated_listing_draft_is_rejected_before_platform_conflict(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="listing-duplicate-draft", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    first, second = [post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": [name]})[0] for name in ("原甲", "原乙")]
    drafts = [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": [platform]}, "expected": event_original(seeded_db, listing.id, 'form_extra')} for listing, platform in ((first, "新甲"), (second, "其他"), (second, " 新甲 "))]
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": drafts})
    assert response.status_code == 422, response.text
    assert "同一执行记录不能重复修改" in response.text


def test_duplicate_drafts_for_same_listing_are_rejected_without_mutation(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="listing-self-duplicate-draft", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["原平台"]})
    drafts = [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": [platform]}, "expected": event_original(seeded_db, listing.id, 'form_extra')} for platform in ("新甲", "新乙")]
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": drafts})
    assert response.status_code == 422, response.text
    assert "同一执行记录不能重复修改" in response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, listing.id).form_extra["consignment_platforms"] == ["原平台"]


def test_batch_linked_unlisting_conflict_matches_in_linear_time(seeded_client, seeded_db, headers, monkeypatch):
    from app.business.orders.editing import events as editing_events

    account = create_account(seeded_db, game_account="linked-conflict-batch", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})

    class LinkedEvent:
        reads = 0

        def __init__(self, event_id):
            self.event_id = event_id

        @property
        def id(self):
            type(self).reads += 1
            return self.event_id

    linked = [LinkedEvent(10000 + index) for index in range(200)]
    monkeypatch.setattr(editing_events, "_linked_unlistings", lambda _db, _order_id: {str(listing.id): linked})
    drafts = [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": ["平台乙"]}, "expected": event_original(seeded_db, listing.id, 'form_extra')}]
    drafts.extend({"id": 20000 + index, "expected_amount": "0", "amount": "0"} for index in range(200))
    drafts.append({"id": 10199, "expected_amount": "0", "amount": "0"})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": drafts})
    assert response.status_code == 422, response.text
    assert "不能同时编辑关联下架记录" in response.text
    assert LinkedEvent.reads <= 400


def test_cannot_reduce_partially_unlisted_multi_platform_record(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="edit-multi-platform", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["平台甲", "平台乙"]})
    post_event(seeded_db, order.id, event_type="OPERATE", operation_type="UNLIST", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_event_id": listing.id, "consignment_platforms": ["平台甲"], "platform_unlist_scope": "PLATFORM"})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": listing.id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": ["平台乙"]}, "expected": event_original(seeded_db, listing.id, 'form_extra')}]})
    assert response.status_code == 422, response.text
    assert seeded_db.get(OrderEvent, listing.id).form_extra["consignment_platforms"] == ["平台甲", "平台乙"]


def test_platform_unlist_waits_for_listing_edit(v1_engine):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from sqlalchemy import create_engine, event
    from sqlalchemy.orm import sessionmaker
    from app.business.orders.editing.editor import edit_execution_detail
    from app.business.orders.editing.schemas import ExecutionEditRequest
    from app.business.orders.event_processing.consignment import platform_unlist_consignment
    from app.core.errors import Validation
    from app.core.security import DEV_USERS
    from app.domain.base import Base
    from app.settings.field_definitions.seeds import seed_foundation

    database = f"heijin_listing_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        Base.metadata.create_all(engine)
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            from app.domain.users import User
            session.add(User(id=1, username="pytest", display_name="测试", password_hash="test", role="ADMIN"))
            session.flush()
            account = create_account(session, game_account="concurrent-listing", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
            listing, _ = post_event(session, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["旧平台"]})
            order_id, listing_id = order.id, listing.id
            expected = event_original(session, listing_id, "form_extra")
            session.commit()
        waiting = Event()
        def unlist():
            with factory() as session:
                connection = session.connection()
                def observe(_conn, _cursor, statement, _parameters, _context, _many):
                    if "from orders" in statement.lower() and "for update" in statement.lower():
                        waiting.set()
                event.listen(connection, "before_cursor_execute", observe)
                try:
                    platform_unlist_consignment(session, order_id, occurred_on=date(2026, 10, 2), actor="pytest", form_extra={"consignment_event_id": listing_id, "consignment_platforms": ["旧平台"]})
                    session.commit()
                    return "saved"
                except Validation:
                    session.rollback()
                    return "rejected"
        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            edit_execution_detail(first, order_id, ExecutionEditRequest.model_validate({"events": [{"id": listing_id, "expected_amount": "0", "amount": "0", "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": ["新平台"]}, "expected": expected}]}), DEV_USERS["admin"])
            future = executor.submit(unlist)
            assert waiting.wait(10)
            assert not future.done()
            first.commit()
            assert future.result(timeout=10) == "rejected"
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}" WITH (FORCE)')
        admin.dispose()


def test_disabled_platform_can_be_unlisted_but_cannot_be_listed_again(seeded_db):
    from app.business.orders.event_processing.consignment import platform_unlist_consignment
    from app.core.errors import Validation
    from app.domain.options import OptionSet
    account = create_account(seeded_db, game_account="disabled-platform-listing", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    listing, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT",
                            occurred_on=date(2026, 10, 1), actor="pytest", form_extra={"consignment_platforms": ["platform_01"]})
    seeded_db.add(OptionSet(code="INTERMEDIARY_PLATFORM", label="平台", group="BUSINESS", editable=True,
                            options=[{"value": "platform_01", "label": "旧平台", "disabled": True}],
                            created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 10, 2), actor="pytest",
                                form_extra={"consignment_event_id": listing.id, "consignment_platforms": ["platform_01"]})
    with pytest.raises(Validation, match="已停用"):
        post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT",
                   occurred_on=date(2026, 10, 3), actor="pytest", form_extra={"consignment_platforms": ["platform_01"]})


@pytest.mark.parametrize("entry", ["events", "detail", "edit", "unbound"])
def test_sold_stock_cannot_add_active_consignment(seeded_client, seeded_db, headers, entry):
    """已售出库后，登记事件和详情补录均不能新增有效上架，原历史不变。"""
    from app.business.shared.listing_state import active_listings

    day = date(2026, 11, 1)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=day, actor="pytest",
                         account_snapshot={"game_account": "sold-listing"})
    first, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT",
                          occurred_on=day, actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    post_event(seeded_db, order.id, event_type="SELL", amount="100", pool_id=1, occurred_on=day, actor="pytest")
    if entry == "unbound":
        order.account_id = None  # 历史导入单没有库存绑定。
    seeded_db.commit()
    payload = {"operation_type": "CONSIGNMENT", "form_extra": {"consignment_platforms": ["平台乙"]}}
    if entry == "edit":
        result = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [{"id": first.id, "expected_amount": "0", "amount": "0",
                        "form_extra": {"operation_type": "CONSIGNMENT", "consignment_platforms": ["平台甲", "平台乙"]},
                        "expected": event_original(seeded_db, first.id, "form_extra")}],
        })
    elif entry == "detail":
        result = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "new_events": [{**payload, "occurred_at": "2026-11-02T09:00"}],
        })
    else:
        result = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={**payload, "event_type": "OPERATE", "occurred_on": "2026-11-02"})
    assert result.status_code == 422 and "不能登记寄售上架" in result.text, result.text
    assert active_listings(seeded_db, order.id) == {(first.id, "平台甲")}


def _listed_purchase(db):
    order = create_order(db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": "listed-stock", "game_type": "王者荣耀"})
    buy, _ = post_event(db, order.id, event_type="BUY", pool_id=1, amount="100",
                        occurred_on=order.trade_date, actor="pytest")
    listing, _ = post_event(db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT",
                            occurred_on=date(2026, 11, 8), actor="pytest",
                            form_extra={"consignment_platforms": ["平台甲"], "listed_at": "2026-11-08T10:00:00"})
    db.commit()
    return order, buy, listing


@pytest.mark.parametrize("via", ["direct", "edit"])
def test_purchase_refund_cannot_strand_listing(seeded_client, seeded_db, headers, via):
    """仍有上架的普通买入全退及更正必须回滚，取消入库统一下架后才可退出。"""
    from app.business.shared.listing_state import active_listings
    from app.business.shared.order_detail.timestamps import business_timestamp
    from app.domain.trade_models.cashflow import Cashflow

    order, buy, listing = _listed_purchase(seeded_db)
    url = f"/api/orders/{order.id}"
    payload = {"amount": "100", "occurred_on": "2026-11-09", "pool_id": 1, "reason": "退回", "offset_event_id": buy.id}
    if via == "direct":
        result = seeded_client.post(url + "/events", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={**payload, "event_type": "CANCEL"})
    else:
        refund, flow = post_event(seeded_db, order.id, event_type="CANCEL", amount="20", pool_id=1, reason="部分退",
                                  actor="pytest", occurred_on=date(2026, 11, 9), offset_event_id=buy.id)
        seeded_db.commit()
        expected = {"amount": str(flow.amount), "pool_id": flow.pool_id, "note": flow.note or "",
                    "occurred_at": business_timestamp(flow.occurred_on, flow.created_at).isoformat(),
                    "operator_user_ids": flow.operator_user_ids or []}
        result = seeded_client.patch(url + "/execution-edit", headers=headers, json={"events": [], "cashflows": [
            {"flow_no": flow.flow_no, "expected": expected, "amount": "100"}]})
        payload["amount"] = "80"
    assert result.status_code == 422 and "下架" in result.text, result.text
    seeded_db.rollback()
    assert order.status == "ACTIVE" and active_listings(seeded_db, order.id) == {(listing.id, "平台甲")}
    if via == "edit":
        assert refund.amount == flow.amount == 20
    saved = seeded_client.post(url + "/inventory-offsale", headers={**headers, "Idempotency-Key": uuid4().hex},
                               json={**payload, "unlisted_at": "2026-11-09T13:00:00"})
    assert saved.status_code == 200, saved.text
    seeded_db.refresh(order)
    assert order.status == "CANCELLED" and not active_listings(seeded_db, order.id)
    assert sum(seeded_db.scalars(select(Cashflow.amount).where(
        Cashflow.order_id == order.id, Cashflow.category == "CANCEL"))) == 100


@pytest.mark.parametrize("via", ["event", "detail", "exit"])
def test_unlisting_respects_linked_listing_time(seeded_db, seeded_client, headers, via):
    """单独下架、编辑补录与整单取消均不能早于关联上架，允许同日稍后办理。"""
    order, buy, listing = _listed_purchase(seeded_db)
    url = f"/api/orders/{order.id}"

    def submit(stamp):
        extra = {"platform_unlist_scope": "PLATFORM", "consignment_platforms": ["平台甲"],
                 "consignment_event_id": listing.id, "platform_unlisted_at": stamp}
        auth = {**headers, "Idempotency-Key": uuid4().hex}
        if via == "detail":
            return seeded_client.patch(url + "/execution-edit", headers=auth, json={"events": [], "new_events": [
                {"operation_type": "UNLIST", "occurred_at": stamp, "form_extra": extra}]})
        if via == "event":
            return seeded_client.post(url + "/events", headers=auth, json={"event_type": "OPERATE",
                "operation_type": "UNLIST", "occurred_on": stamp[:10], "reason": "下架", "form_extra": extra})
        return seeded_client.post(url + "/inventory-offsale", headers=auth, json={"amount": "0",
            "reason": "取消入库", "occurred_on": stamp[:10], "unlisted_at": stamp})

    for stamp in ("2026-11-04T12:00:00", "2026-11-08T09:59:00"):
        result = submit(stamp)
        assert result.status_code == 422 and "早于上架" in result.text, result.text
        seeded_db.rollback()
        assert order.status == "ACTIVE"
    result = submit("2026-11-08T10:01:00")
    assert result.status_code in {200, 201}, result.text
    seeded_db.commit()
    removal = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.id > listing.id))
    assert removal.form_extra["operation_type"] == "UNLIST"
    if via != "exit":
        def move(event, stamp):
            return {"id": event.id, "expected_amount": "0", "amount": "0", "occurred_at": stamp,
                    "expected": event_original(seeded_db, event.id, "occurred_at")}

        later = move(listing, "2026-11-09T10:00:00")
        for update in (later, move(removal, "2026-11-07T09:00:00")):
            result = seeded_client.patch(url + "/execution-edit", headers=headers, json={"events": [update]})
            assert result.status_code == 422 and "早于上架" in result.text, result.text
            seeded_db.rollback()
        result = seeded_client.patch(url + "/execution-edit", headers=headers, json={
            "events": [later, move(removal, "2026-11-09T10:10:00")]})
        assert result.status_code == 200, result.text


@pytest.mark.parametrize("case", ["prebuy", "shift_buy", "overlap", "same_day", "shift_end", "exit", "dg_exit"])
def test_platform_listing_interval_and_inventory_boundaries(seeded_db, seeded_client, headers, case):
    """上架不得越过入库、上次下架或库存退出，修改历史端点同样核验。"""
    db = seeded_db
    if case == "dg_exit":
        order = create_order(db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                             account_snapshot={"game_account": "dg-exit", "game_type": "王者荣耀"})
        listing, _ = post_event(db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT",
                                actor="pytest", occurred_on=date(2026, 11, 8), form_extra={"consignment_platforms": ["平台甲"]})
        db.commit()
    else:
        order, buy, listing = _listed_purchase(db)
    url = f"/api/orders/{order.id}"

    def add(stamp, platform, unlist=False):
        extra = {"consignment_platforms": [platform]}
        if unlist:
            extra.update(platform_unlist_scope="PLATFORM", consignment_event_id=listing.id)
        return seeded_client.patch(url + "/execution-edit", headers=headers, json={"events": [], "new_events": [{
            "operation_type": "UNLIST" if unlist else "CONSIGNMENT", "occurred_at": stamp, "form_extra": extra}]})

    def move(event, stamp):
        return seeded_client.patch(url + "/execution-edit", headers=headers, json={"events": [{
            "id": event.id, "expected_amount": str(event.amount), "amount": str(event.amount), "occurred_at": stamp,
            "expected": event_original(db, event.id, "occurred_at")}]})

    if case == "prebuy":
        response = add("2026-10-10T08:00:00", "平台乙")
    elif case == "shift_buy":
        response = move(buy, "2026-11-14T08:00:00")
    else:
        assert add("2026-11-15T11:00:00", "平台甲", True).is_success
        db.commit()
        if case in {"exit", "dg_exit"}:
            response = seeded_client.post(url + "/inventory-offsale", headers={**headers, "Idempotency-Key": uuid4().hex},
                json={"amount": "0", "occurred_on": "2026-11-03", "unlisted_at": "2026-11-03T08:00", "reason": "退出"})
        elif case == "shift_end":
            end = db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.id > listing.id))
            assert add("2026-11-18T12:00", "平台甲").is_success
            db.commit()
            response = move(end, "2026-11-22T08:00:00")
        else:
            response = add("2026-11-15T10:59" if case == "same_day" else "2026-11-10T12:00", "平台甲")
    assert response.status_code == 422 and "早于" in response.text, response.text
    db.rollback()
    assert order.status == "ACTIVE"
    if case == "same_day":
        assert add("2026-11-15T11:00", "平台甲").is_success
