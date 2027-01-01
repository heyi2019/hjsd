"""EXPORT-01 主列表导出（/xxx/export.csv）：列配置口径 —— 可见列 + 中文表头 + 自定义列 + 值翻译。

口径：
- 导出列 = 「设置 → 列表字段」该 scope 的可见列（隐藏列不导，actions 等 UI 列不导）；
- 自定义列值从行扩展字段注入，SELECT 选项翻中文；
- 客户联系方式沿用列表原值口径；
- 每次导出写 LIST_EXPORT 审计。
"""

from __future__ import annotations



import json

from datetime import date



import pytest

from sqlalchemy import select



from app.domain.trade_models.order import Order

from app.domain.trade_models.form_config import OrderFormField







def _seed_select_field(db, *, field_key: str = "trade_role") -> OrderFormField:
    row = OrderFormField(
        order_type_code="CUSTOMER",
        field_key=field_key,
        label="交易角色",
        field_type="SELECT",
        options=[{"value": "BUYER", "label": "买家"}, {"value": "SELLER", "label": "卖家"}],
        flow_direction=None,
        required=False,
        required_when=None,
        is_active=True,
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

def _seed_order(
    db,
    *,
    order_no: str = "HS9901",
    form_extra: dict | None = None,
    order_type: str = "HS",
) -> Order:
    order = Order(
        order_no=order_no,
        order_type=order_type,
        trade_date=date(2026, 1, 1),
        form_extra=form_extra,
        created_by="tester",
        updated_by="tester",
    )
    db.add(order)
    db.flush()
    return order

def _headers(text: str) -> list[str]:
    # 导出带 UTF-8 BOM，表头首列实际是 "\ufeff行类型"；CSV 恒为单行表头
    return text.splitlines()[0].lstrip("\ufeff").split(",")

def test_order_keeps_original_game_and_channel_labels_after_rename(seeded_client, headers, seeded_db):
    from app.business.orders.creation.create import create_order
    from app.settings.field_definitions.games.game_types import create_game_type, update_game_type

    game = create_game_type(seeded_db, name="历史游戏", actor="pytest", channel_regions=[{"label": "历史渠道"}])
    channel = game.channel_regions[0]["value"]
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 1, 1), actor="pytest",
                         account_snapshot={"game_account": "history-label-test", "game_type": game.value,
                                           "channel_region": channel})
    assert order.account_snapshot.get("game_type_label") == "历史游戏"
    assert order.account_snapshot.get("channel_region_label") == "历史渠道"
    update_game_type(seeded_db, game.id, expected={"name": game.name, "sort_order": game.sort_order, "channel_regions": game.channel_regions}, actor="pytest", name="新游戏名称",
                     channel_regions=[{"value": channel, "label": "新渠道名称"}])
    seeded_db.commit()
    response = seeded_client.get("/api/orders", headers=headers)
    assert response.status_code == 200, response.text
    row = next(item for item in response.json()["items"] if item["id"] == order.id)
    assert row.get("account_game_type_label") == "历史游戏"
    exported = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"})
    assert exported.status_code == 200, exported.text
    assert "历史游戏" in exported.text
    assert "历史渠道" in exported.text

def test_order_linked_to_existing_inventory_keeps_original_names(seeded_client, headers, seeded_db):
    from app.business.inventory.account_create import create_account
    from app.business.orders.creation.create import create_order
    from app.settings.field_definitions.games.game_types import create_game_type, update_game_type

    game = create_game_type(seeded_db, name="原游戏名", actor="pytest", channel_regions=[{"label": "原渠道名"}])
    channel = game.channel_regions[0]["value"]
    account = create_account(seeded_db, game_account="linked-history-test", game_type=game.value,
                             channel_region=channel, business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 1, 1), actor="pytest", account_id=account.id)
    assert order.account_snapshot["game_type_label"] == "原游戏名"
    assert order.account_snapshot["channel_region_label"] == "原渠道名"
    update_game_type(seeded_db, game.id, expected={"name": game.name, "sort_order": game.sort_order, "channel_regions": game.channel_regions}, actor="pytest", name="新游戏名",
                     channel_regions=[{"value": channel, "label": "新渠道名"}])
    seeded_db.commit()
    exported = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"})
    assert exported.status_code == 200, exported.text
    assert "原游戏名" in exported.text
    assert "原渠道名" in exported.text

def test_order_keeps_original_delivery_option_labels_after_rename(seeded_client, headers, seeded_db):
    from app.business.orders.creation.create import create_order
    from app.domain.options import OptionSet
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from scripts.test_example_seed import seed_example_catalog

    seed_catalog(seeded_db, actor="pytest")
    seed_example_catalog(seeded_db)
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 1, 1), actor="pytest",
                         account_snapshot={"game_account": "history-delivery-test", "game_type": "game_01",
                                           "channel_region": "fixture-channel", "game_password": "fixture-password"},
                         form_extra={"intermediary_type": "intermediary_type_02", "compensation_type": "compensation_type_01", "business_responsible_ids": [1]})
    assert getattr(order, "option_label_snapshot", None) == {"intermediary_type": "包赔", "compensation_type": "首保"}
    dictionary = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "INTERMEDIARY_TYPE"))
    dictionary.options = [{**item, "label": "保障交易"} if item["value"] == "intermediary_type_02" else item
                          for item in dictionary.options]
    seeded_db.commit()
    exported = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full"})
    assert exported.status_code == 200, exported.text
    assert "包赔" in exported.text
    assert "保障交易" not in exported.text

@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_order_custom_options_keep_names_from_when_each_order_was_created(seeded_client, headers, seeded_db, extension):
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.parsing.parser import parse_order_import
    from app.domain.lists import ListCustomColumn

    field = OrderFormField(order_type_code="DG", field_key="custom_quality", label="自定义质量",
                           field_type="SELECT", options=[{"value": "custom_quality_01", "label": "原名称"}],
                           is_custom=True, is_active=True, section="PARTICIPANT")
    seeded_db.add_all([field, ListCustomColumn(scope="LEDGER", column_key="extra:custom_quality",
                                               source_key="custom_quality", label="自定义质量", field_type="SELECT",
                                               value_labels={"custom_quality_01": "原名称"})])
    seeded_db.flush()
    old_order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 1, 1), actor="pytest",
                             form_extra={"business_responsible_ids": [1], "custom_quality": "custom_quality_01"})
    field.options = [{"value": "custom_quality_01", "label": "中间名称"}]
    seeded_db.flush()
    middle_order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 1, 2), actor="pytest",
                                form_extra={"business_responsible_ids": [1], "custom_quality": "custom_quality_01"})
    field.options = [{"value": "custom_quality_01", "label": "新名称"}]
    seeded_db.flush()
    new_order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 1, 2), actor="pytest",
                             form_extra={"business_responsible_ids": [1], "custom_quality": "custom_quality_01"})
    seeded_db.commit()

    listed = seeded_client.get("/api/orders", headers=headers)
    assert listed.status_code == 200, listed.text
    rows = {row["order_no"]: row for row in listed.json()["items"]}
    assert rows[old_order.order_no]["option_label_snapshot"]["custom_quality"] == "原名称"
    assert rows[middle_order.order_no]["option_label_snapshot"]["custom_quality"] == "中间名称"
    assert rows[new_order.order_no]["option_label_snapshot"]["custom_quality"] == "新名称"
    exported = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full"})
    assert exported.status_code == 200, exported.text
    table = parse_order_import(f"订单.{extension}", exported.content)["main"]
    records = {row.values[table.headers.index("订单号")]: dict(zip(table.headers, row.values)) for row in table.rows}
    assert records[old_order.order_no]["自定义质量"] == "原名称"
    assert records[middle_order.order_no]["自定义质量"] == "中间名称"
    assert records[new_order.order_no]["自定义质量"] == "新名称"
    mime = "text/csv" if extension == "csv" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    for order in (middle_order, new_order):
        single = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
        imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update"},
                                      files={"file": (f"订单.{extension}", single.content, mime)})
        assert imported.status_code == 200, imported.text
        seeded_db.refresh(order)
        assert order.form_extra["custom_quality"] == "custom_quality_01"

def test_order_multi_select_preserves_existing_names_and_snapshots_new_choices(seeded_client, headers, seeded_db):
    from app.business.orders.creation.create import create_order
    from app.business.orders.editing.mutations import update_order
    from app.business.orders.importing.parsing.parser import parse_order_import
    from app.domain.lists import ListCustomColumn

    field = OrderFormField(order_type_code="DG", field_key="custom_features", label="自定义标签",
                           field_type="MULTI_SELECT", options=[{"value": "custom_features_01", "label": "原甲"},
                                                               {"value": "custom_features_02", "label": "原乙"}],
                           is_custom=True, is_active=True, section="PARTICIPANT")
    seeded_db.add_all([field, ListCustomColumn(scope="LEDGER", column_key="extra:custom_features",
                                               source_key="custom_features", label="自定义标签", field_type="MULTI_SELECT",
                                               value_labels={"custom_features_01": "原甲", "custom_features_02": "原乙"})])
    seeded_db.flush()
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 1, 1), actor="pytest",
                         form_extra={"business_responsible_ids": [1], "custom_features": ["custom_features_01"]})
    field.options = [{"value": "custom_features_01", "label": "新甲"}, {"value": "custom_features_02", "label": "新乙"}]
    seeded_db.flush()
    from app.core.errors import Validation
    with pytest.raises(Validation):
        update_order(seeded_db, order.id, actor="pytest", form_extra={"custom_features": ["unknown"]})
    assert order.form_extra["custom_features"] == ["custom_features_01"]
    update_order(seeded_db, order.id, actor="pytest",
                 form_extra={"custom_features": ["custom_features_01", "custom_features_02"]})
    seeded_db.commit()
    assert order.option_label_snapshot["custom_features"] == {"custom_features_01": "原甲", "custom_features_02": "新乙"}
    for extension in ("csv", "xlsx"):
        exported = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
        assert exported.status_code == 200, exported.text
        table = parse_order_import(f"订单.{extension}", exported.content)["main"]
        row = dict(zip(table.headers, table.rows[0].values))
        assert json.loads(row["自定义标签"]) == ["原甲", "新乙"]
        mime = "text/csv" if extension == "csv" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update"},
                                      files={"file": (f"订单.{extension}", exported.content, mime)})
        assert imported.status_code == 200, imported.text
        seeded_db.refresh(order)
        assert order.option_label_snapshot["custom_features"] == {"custom_features_01": "原甲", "custom_features_02": "新乙"}

@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_custom_option_label_equal_to_another_code_is_not_translated_twice(seeded_client, headers, seeded_db, extension):
    from app.business.orders.creation.create import create_order
    from app.business.orders.importing.parsing.parser import parse_order_import
    from app.domain.lists import ListCustomColumn

    seeded_db.add_all([
        OrderFormField(order_type_code="DG", field_key="custom_alias", label="选项名称", field_type="SELECT",
                       options=[{"value": "custom_alias_01", "label": "custom_alias_02"},
                                {"value": "custom_alias_02", "label": "另一个选项"}],
                       is_custom=True, is_active=True, section="PARTICIPANT"),
        ListCustomColumn(scope="LEDGER", column_key="extra:custom_alias", source_key="custom_alias",
                         label="选项名称", field_type="SELECT",
                         value_labels={"custom_alias_01": "custom_alias_02", "custom_alias_02": "另一个选项"}),
    ])
    seeded_db.flush()
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 1, 1), actor="pytest",
                         form_extra={"business_responsible_ids": [1], "custom_alias": "custom_alias_01"})
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/export.{extension}", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert response.status_code == 200, response.text
    table = parse_order_import(f"订单.{extension}", response.content)["main"]
    record = dict(zip(table.headers, table.rows[0].values))
    assert record["选项名称"] == "custom_alias_02"

def test_deleted_custom_choice_remains_visible_and_can_round_trip_for_existing_order(seeded_client, headers, seeded_db):
    from app.business.orders.creation.create import create_order
    from app.domain.lists import ListCustomColumn

    field = OrderFormField(order_type_code="DG", field_key="custom_discontinued", label="已停售选项",
                           field_type="SELECT", options=[{"value": "custom_discontinued_01", "label": "历史选项"},
                                                        {"value": "custom_discontinued_02", "label": "现有选项"}],
                           is_custom=True, is_active=True, section="PARTICIPANT")
    seeded_db.add_all([field, ListCustomColumn(scope="LEDGER", column_key="extra:custom_discontinued",
                                               source_key="custom_discontinued", label="已停售选项", field_type="SELECT",
                                               value_labels={"custom_discontinued_01": "历史选项", "custom_discontinued_02": "现有选项"})])
    seeded_db.flush()
    order = create_order(seeded_db, order_type="DG", trade_date=date(2026, 1, 1), actor="pytest",
                         form_extra={"business_responsible_ids": [1], "custom_discontinued": "custom_discontinued_01"})
    field.options = [{"value": "custom_discontinued_02", "label": "现有选项"}]
    seeded_db.commit()
    exported = seeded_client.get("/api/orders/export.csv", headers=headers, params={"mode": "full", **{"keyword": order.order_no}})
    assert exported.status_code == 200 and "历史选项" in exported.text
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "update"},
                                  files={"file": ("订单.csv", exported.content, "text/csv")})
    assert imported.status_code == 200, imported.text
    seeded_db.refresh(order)
    assert order.form_extra["custom_discontinued"] == "custom_discontinued_01"
    new_content = "订单号,业务日期,业务类型,已停售选项\nDG0999,2026-01-02,代挂,历史选项\n".encode()
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update"},
                                 files={"file": ("新订单.csv", new_content, "text/csv")})
    assert preview.status_code == 200 and preview.json()["rows"][0]["action"] == "error"
    assert any("选项内" in error for error in preview.json()["rows"][0]["errors"])

def test_order_party_source_keeps_original_option_label(seeded_client, headers, seeded_db):
    from app.business.orders.creation.create import create_order
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.domain.options import OptionSet
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from scripts.test_example_seed import seed_example_catalog

    seed_catalog(seeded_db, actor="pytest")
    seed_example_catalog(seeded_db)
    customer = create_customer(seeded_db, display_name="老客户", source="customer_source_02", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 1, 1), actor="pytest",
                         account_snapshot={"game_account": "history-source-test", "game_type": "game_01",
                                           "channel_region": "fixture-channel", "game_password": "fixture-password"},
                         form_extra={"business_responsible_ids": [1]},
                         customer_roles=[(customer.id, "SELLER")])
    dictionary = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "CUSTOMER_SOURCE"))
    dictionary.options = [{**item, "label": "新微博"} if item["value"] == "customer_source_02" else item
                          for item in dictionary.options]
    seeded_db.commit()
    listing = seeded_client.get("/api/orders", headers=headers)
    assert listing.status_code == 200, listing.text
    row = next(item for item in listing.json()["items"] if item["id"] == order.id)
    assert row["party_source"] == "customer_source_02"
    assert row["party_source_label"] == "微博"
    assert order.option_label_snapshot[f"party_source:customer:{customer.id}"] == "微博"
