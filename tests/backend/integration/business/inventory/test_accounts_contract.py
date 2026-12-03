"""API-01 accounts 账号台账契约测试（ACC-01）。

与 test_installments_finance_integration.py 的分工：后者覆盖跨业务联动；
本文件补空标识/重复建档校验、查询 404 与状态过滤、库存成本汇总
（只统计在库与分期中），以及库存台账服务。
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import event, select
from sqlalchemy.exc import IntegrityError

from app.core.errors import NotFound, Validation
from app.domain.enums import AccountStatus, AuditAction
from app.domain.foundation import AuditLog, Pool
from app.domain.trade_models.account import Account
from app.business.inventory.inventory import in_transit_cost_by_entry_date, list_accounts
from app.business.inventory.account_create import create_account
from app.business.inventory.profile import get_account, update_account_profile
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

TODAY = date(2026, 10, 4)

def _account(seeded_db, game_account: str, **kwargs):
    inventory_type = kwargs.get("inventory_type", "RECOVERY")
    kwargs.setdefault(
        "business_mode",
        "DISTRIBUTION" if inventory_type in {"PICKUP", "CONSIGNMENT"} else "SELF",
    )
    kwargs.setdefault("inventory_type", inventory_type)
    return create_account(
        seeded_db, game_account=game_account, actor="pytest", **kwargs
    )

def _invest_pool(seeded_db) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None
    return pool

def _buy(seeded_db, account, amount="500"):
    order = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal(amount),
        occurred_on=TODAY, actor="pytest",
    )
    return order








class TestCreateAccountGuards:
    def test_execution_detail_can_return_compressed_previews_without_changing_originals(self, seeded_client, seeded_db, headers):
        import base64
        from io import BytesIO
        from PIL import Image

        image = Image.effect_noise((900, 900), 80).convert("RGB")
        buffer = BytesIO()
        image.save(buffer, format="PNG")
        original = "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()
        account = _account(seeded_db, "execution-preview-images")
        account.account_images = [original]
        order = _buy(seeded_db, account)
        seeded_db.flush()

        preview = seeded_client.get(f"/api/orders/{order.id}/execution-detail", params={"image_previews": "true"}, headers=headers)
        assert preview.status_code == 200, preview.text
        data = preview.json()
        assert data["image_previews"] is True
        thumbnail = data["account"]["account_images"][0]
        assert len(thumbnail) < len(original) // 4
        with Image.open(BytesIO(base64.b64decode(thumbnail.split(",", 1)[1]))) as resized:
            assert max(resized.size) <= 320

        version = data["image_versions"]["account_images"][0]
        image_response = seeded_client.get(f"/api/orders/{order.id}/execution-images/account_images/0", params={"version": version}, headers=headers)
        assert image_response.status_code == 200
        assert image_response.json()["image"] == original
        assert seeded_client.get(f"/api/orders/{order.id}/execution-images/not_a_field/0", headers=headers).status_code == 422
        assert seeded_client.get(f"/api/orders/{order.id}/execution-images/account_images/0", params={"version": "outdated"}, headers=headers).status_code == 409

        full = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert full.json()["account"]["account_images"] == [original]
        seeded_db.refresh(account)
        assert account.account_images == [original]

    def test_inventory_light_page_omits_images_without_loading_them_and_detail_keeps_images(self, seeded_client, seeded_db, headers):
        from sqlalchemy import event

        account = _account(seeded_db, "light-inventory-images")
        account.secondary_images = ["data:image/png;base64,secondary"]
        account.wallet_realname_images = ["data:image/png;base64,wallet"]
        account.account_images = ["data:image/png;base64,profile"]
        order = _buy(seeded_db, account)
        account_id, order_id = account.id, order.id
        seeded_db.flush()
        seeded_db.expire_all()
        statements = []

        def record_sql(_conn, _cursor, statement, _parameters, _context, _many):
            statements.append(" ".join(statement.lower().split()))

        connection = seeded_db.connection()
        event.listen(connection, "before_cursor_execute", record_sql)
        try:
            response = seeded_client.get("/api/stocks/inventory/ledger", params={"include_images": "false"}, headers=headers)
        finally:
            event.remove(connection, "before_cursor_execute", record_sql)
        assert response.status_code == 200, response.text
        row = next(item["account"] for item in response.json()["items"] if item["account"]["id"] == account_id)
        assert row["secondary_images"] is None
        assert row["wallet_realname_images"] is None
        assert row["account_images"] is None
        assert not any("where stocks.id =" in sql and any(name in sql for name in ("secondary_images", "wallet_realname_images", "account_images")) for sql in statements)

        detail = seeded_client.get(f"/api/orders/{order_id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        assert detail.json()["account"]["secondary_images"] == ["data:image/png;base64,secondary"]
        assert detail.json()["account"]["wallet_realname_images"] == ["data:image/png;base64,wallet"]
        assert detail.json()["account"]["account_images"] == ["data:image/png;base64,profile"]
        normal = seeded_client.get("/api/stocks/inventory/ledger", headers=headers)
        assert next(item["account"] for item in normal.json()["items"] if item["account"]["id"] == account_id)["account_images"] == ["data:image/png;base64,profile"]






    def test_account_records_inventory_entry_time_to_second(self, seeded_db):
        account = _account(seeded_db, "inventory-entry-time")

        assert account.inventory_entry_at is not None
        assert account.inventory_entry_at.microsecond == 0




    def test_pickup_inventory_type_can_be_created_for_th(self, seeded_db):
        account = create_account(
            seeded_db,
            game_account="pickup-inventory-entity",
            business_mode="DISTRIBUTION",
            inventory_type="PICKUP",
            actor="pytest",
        )
        assert account.inventory_type == "PICKUP"

    def test_unknown_business_mode_is_rejected(self, seeded_db):
        with pytest.raises(Validation, match="业务模式无效"):
            _account(
                seeded_db,
                "invalid-business-mode",
                business_mode="UNKNOWN",
            )

    def test_unknown_inventory_type_is_rejected(self, seeded_db):
        with pytest.raises(Validation, match="业务类型无效"):
            _account(
                seeded_db,
                "invalid-inventory-type",
                inventory_type="UNKNOWN",
            )

    def test_business_mode_and_inventory_type_must_match(self, seeded_db):
        with pytest.raises(Validation, match="业务模式与业务类型不匹配"):
            _account(
                seeded_db,
                "invalid-inventory-context",
                business_mode="SELF",
                inventory_type="CONSIGNMENT",
            )

    def test_description_and_images_only_belong_to_recovery_or_consignment(
        self, seeded_db
    ):
        consignment = _account(
            seeded_db,
            "consignment-profile",
            business_mode="DISTRIBUTION",
            inventory_type="CONSIGNMENT",
            account_description="代挂账号描述",
            account_images=["image-1"],
        )
        assert consignment.account_description == "代挂账号描述"

    def test_database_rejects_invalid_inventory_context(self, seeded_db):
        account = Account(
            game_account="db-invalid-context",
            business_mode="SELF",
            inventory_type="CONSIGNMENT",
            status=AccountStatus.WAITING.value,
        )
        seeded_db.add(account)
        with pytest.raises(IntegrityError):
            seeded_db.flush()
        seeded_db.rollback()

    def test_account_creation_rejects_more_than_nine_images(self, seeded_db):
        with pytest.raises(Validation, match="最多 9 张"):
            _account(
                seeded_db,
                "too-many-images",
                account_images=[f"image-{index}" for index in range(10)],
            )

    def test_account_update_rejects_more_than_nine_images(self, seeded_db):
        account = _account(seeded_db, "too-many-update-images")
        with pytest.raises(Validation, match="最多 9 张"):
            update_account_profile(
                seeded_db,
                account.id,
                actor="pytest",
                account_images=[f"image-{index}" for index in range(10)],
            )

    def test_account_update_validates_profile_scope_before_mutating_identifier(self, seeded_db):
        account = Account(
            game_account="pickup-original",
            business_mode="DISTRIBUTION",
            inventory_type="PICKUP",
            status=AccountStatus.WAITING.value,
            cost_amount=Decimal("0"),
            created_by="pytest",
            updated_by="pytest",
        )
        seeded_db.add(account)
        seeded_db.flush()

        with pytest.raises(Validation, match="仅适用于回收或代挂"):
            update_account_profile(
                seeded_db,
                account.id,
                actor="operator",
                game_account="pickup-should-not-change",
                account_description="不允许的描述",
            )

        seeded_db.commit()
        seeded_db.refresh(account)
        assert account.game_account == "pickup-original"
        assert account.updated_by == "pytest"

    def test_account_images_must_be_an_array(self, seeded_db):
        with pytest.raises(Validation, match="必须为数组"):
            _account(seeded_db, "invalid-image-shape", account_images="image-url")

    def test_has_secondary_must_be_boolean_in_service(self, seeded_db):
        with pytest.raises(Validation, match="has_secondary 必须为布尔值"):
            _account(seeded_db, "invalid-secondary-shape", has_secondary="false")

        account = _account(seeded_db, "invalid-secondary-update")
        with pytest.raises(Validation, match="has_secondary 必须为布尔值"):
            update_account_profile(
                seeded_db, account.id, actor="pytest", has_secondary="false"
            )
        seeded_db.commit()
        seeded_db.refresh(account)
        assert account.has_secondary is None

    def test_wallet_realname_stores_yes_no_codes(self, seeded_db):
        account = _account(seeded_db, "wallet-code", wallet_realname="N")
        assert account.wallet_realname == "N"
        updated = update_account_profile(seeded_db, account.id, actor="pytest", wallet_realname="Y")
        assert updated.wallet_realname == "Y"
        with pytest.raises(Validation, match="钱包实名取值无效"):
            update_account_profile(seeded_db, account.id, actor="pytest", wallet_realname="已注销")

    def test_risk_level_is_not_part_of_account_domain(self, seeded_db):
        account = _account(seeded_db, "no-risk-field")
        assert not hasattr(account, "risk_level")

    def test_sold_account_profile_remains_editable(self, seeded_db):
        account = _account(seeded_db, "sold-editable")
        order = _buy(seeded_db, account, amount="500")
        post_event(
            seeded_db, order.id, event_type="SELL", amount=Decimal("800"),
            occurred_on=TODAY, actor="pytest",
        )

        updated = update_account_profile(
            seeded_db, account.id, actor="pytest", note="售出后补充说明"
        )

        assert updated.note == "售出后补充说明"

    def test_explicit_null_clears_optional_profile_fields(self, seeded_db):
        account = _account(
            seeded_db,
            "clearable-profile",
            account_description="旧说明",
            account_images=["data:image/png;base64,old"],
            note="旧备注",
        )

        updated = update_account_profile(
            seeded_db,
            account.id,
            actor="pytest",
            account_description=None,
            account_images=[],
            note=None,
        )

        assert updated.account_description is None
        assert updated.account_images == []
        assert updated.note is None

    def test_account_profile_update_is_recorded_as_account_audit(self, seeded_db):
        account = _account(seeded_db, "audited-account")
        update_account_profile(
            seeded_db,
            account.id,
            actor="pytest",
            account_description="已补充账号说明",
        )

        actions = list(
            seeded_db.scalars(
                select(AuditLog.action)
                .where(AuditLog.entity_id == account.stock_no)
                .order_by(AuditLog.id)
            )
        )
        assert actions[-1] == AuditAction.ACCOUNT_UPDATE.value
        audit = seeded_db.scalar(select(AuditLog).where(
            AuditLog.entity_type == "account", AuditLog.entity_id == account.stock_no,
            AuditLog.action == AuditAction.ACCOUNT_UPDATE.value,
        ).order_by(AuditLog.id.desc()))
        assert audit.before_json["account_description"] is None
        assert audit.after_json["account_description"] == "已补充账号说明"
        assert audit.before_json.keys() == audit.after_json.keys()

    def test_account_creation_is_recorded_as_account_audit(self, seeded_db):
        account = _account(seeded_db, "created-audited-account", game_type="王者荣耀")

        audit = seeded_db.scalar(
            select(AuditLog)
            .where(
                AuditLog.entity_type == "account",
                AuditLog.entity_id == account.stock_no,
                AuditLog.action == AuditAction.ACCOUNT_CREATE.value,
            )
        )

        assert audit is not None
        assert audit.actor == "pytest"
        assert audit.after_json["game_type"] == "王者荣耀"

    def test_empty_identifier_rejected(self, seeded_db):
        with pytest.raises(Validation) as exc:
            create_account(seeded_db, game_account="  ", actor="pytest")
        assert "库存编号必填" in str(exc.value)

    def test_identifier_must_be_text_in_service(self, seeded_db):
        with pytest.raises(Validation, match="库存编号必填"):
            create_account(seeded_db, game_account=123, actor="pytest")

        account = _account(seeded_db, "update-identifier-type")
        with pytest.raises(Validation, match="库存编号必填"):
            update_account_profile(
                seeded_db, account.id, actor="pytest", game_account=123
            )

    def test_duplicate_identifier_allowed_as_repeat_purchase(self, seeded_db):
        """2026-10-28 口径：game_account 不唯一——复购同号各建独立实体。"""
        first = _account(seeded_db, "dup-acc")
        second = create_account(seeded_db, game_account="dup-acc", actor="pytest")
        assert second.id != first.id
        assert second.stock_no != first.stock_no
        assert second.game_account == first.game_account == "dup-acc"

    def test_consignments_enter_inventory_without_purchase_payment(self, seeded_db):
        account = _account(seeded_db, "consignment-acc", inventory_type="CONSIGNMENT")
        assert account.status == AccountStatus.WAITING.value

class TestAccountQueries:
    def test_get_account_notfound(self, seeded_db):
        with pytest.raises(NotFound):
            get_account(seeded_db, 999999)

    def test_list_accounts_filters_by_status(self, seeded_db):
        first = _account(seeded_db, "first-acc")
        second = _account(seeded_db, "second-acc")

        assert [
            item.id for item in list_accounts(seeded_db)
        ] == [first.id, second.id]
        assert [
            item.id
            for item in list_accounts(
                seeded_db, status=AccountStatus.WAITING.value
            )
        ] == [first.id, second.id]
        assert list_accounts(seeded_db, status="VOID") == []

    def test_inventory_and_total_cost_count_only_occupied(self, seeded_db):
        stocked = _account(seeded_db, "stock-acc")
        _buy(seeded_db, stocked, amount="500")

        inv_rows = list_accounts(seeded_db, inventory_status="IN_STOCK")
        assert [row.id for row in inv_rows] == [stocked.id]
        assert inv_rows[0].cost_amount == Decimal("500.00")
        assert in_transit_cost_by_entry_date(seeded_db) == Decimal("500.00")

    def test_inventory_rejects_removed_for_sale_status(self, seeded_db):
        account = _account(seeded_db, "removed-for-sale-acc")
        account.status = "FOR_SALE"

        with pytest.raises(IntegrityError):
            seeded_db.flush()
        seeded_db.rollback()

    def test_pickup_accounts_are_inventory_assets(self, seeded_db):
        pickup = Account(
            game_account="pickup-not-inventory",
            business_mode="DISTRIBUTION",
            inventory_type="PICKUP",
            status=AccountStatus.WAITING.value,
            cost_amount=Decimal("300.00"),
            created_by="pytest",
            updated_by="pytest",
        )
        seeded_db.add(pickup)
        seeded_db.flush()

        assert pickup in list_accounts(seeded_db)
        assert pickup.id in {row.id for row in list_accounts(seeded_db, inventory_status="IN_STOCK")}
        assert pickup.cost_amount == Decimal("300.00")
        assert in_transit_cost_by_entry_date(seeded_db) == 0

    def test_inventory_cost_does_not_load_every_account(self, seeded_db):
        account = _account(seeded_db, "aggregate-only")
        _buy(seeded_db, account, amount="42.00")
        seeded_db.flush()
        statements = []
        def track(_conn, _cursor, statement, _params, _context, _many):
            if "from stocks" in statement.lower():
                statements.append(statement.lower())
        connection = seeded_db.connection()
        event.listen(connection, "before_cursor_execute", track)
        try:
            assert in_transit_cost_by_entry_date(seeded_db) == Decimal("42.00")
        finally:
            event.remove(connection, "before_cursor_execute", track)
        assert len(statements) == 1 and "sum(" in statements[0]

class TestAccountsApi:
    def test_legacy_account_list_and_profile_routes_are_removed(
        self, seeded_client, seeded_db, headers
    ):
        account = _account(seeded_db, "legacy-route-target")

        listed = seeded_client.get("/api/stocks", headers=headers)
        assert listed.status_code == 404, listed.text

        updated = seeded_client.patch(
            f"/api/stocks/{account.id}",
            json={"note": "不应通过旧接口修改"},
            headers=headers,
        )
        assert updated.status_code in {404, 405}, updated.text

    def test_legacy_inventory_endpoint_is_removed(self, seeded_client, headers):
        response = seeded_client.get("/api/stocks/inventory", headers=headers)

        assert response.status_code == 404

    def test_legacy_inventory_cost_summary_endpoint_is_removed(self, seeded_client, headers):
        response = seeded_client.get(
            "/api/stocks/inventory/cost-summary",
            headers=headers,
        )

        assert response.status_code == 404
