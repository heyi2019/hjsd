"""API-01 库存账号、关联订单和凭据读取范围。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.business.inventory.stock_scope import inventory_ledger_query
from app.business.inventory.visibility import account_visibility_filter
from app.business.inventory.account_create import create_account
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
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal(amount),
        occurred_on=TODAY, actor="pytest",
    )
    return order


class TestAccountsApi:
    def test_account_endpoints_follow_order_owner_scope(
        self, seeded_client, seeded_db
    ):
        mine = _account(seeded_db, "scoped-mine")
        mine_order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="operator",
            account_id=mine.id,
            form_extra={"business_responsible_ids": [9]},
        )
        post_event(
            seeded_db, mine_order.id, pool_id=1, event_type="BUY", amount="300",
            occurred_on=TODAY, actor="operator",
        )

        other = _account(seeded_db, "scoped-other")
        other_order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="other",
            account_id=other.id,
            form_extra={"business_responsible_ids": [8]},
        )
        post_event(
            seeded_db, other_order.id, pool_id=1, event_type="BUY", amount="400",
            occurred_on=TODAY, actor="other",
        )

        user = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )
        headers = {"Authorization": f"Bearer {build_access_token(user)}"}

        hidden_detail = seeded_client.get(
            f"/api/orders/{other_order.id}/execution-detail", headers=headers
        )
        assert hidden_detail.status_code == 404
        hidden_image = seeded_client.get(
            f"/api/orders/{other_order.id}/execution-images/account_images/0", headers=headers
        )
        assert hidden_image.status_code == 404

        inventory = seeded_client.get(
            "/api/stocks/inventory/ledger",
            params={"limit": 10, "offset": 0},
            headers=headers,
        )
        assert inventory.status_code == 200, inventory.text
        assert [row["account"]["id"] for row in inventory.json()["items"]] == [mine.id]
        assert all("risk_level" not in row["account"] for row in inventory.json()["items"])

        created = _account(seeded_db, "scoped-created")
        created.created_by = "operator"
        seeded_db.flush()
        visible_ids = set(seeded_db.scalars(select(Account.id).where(account_visibility_filter(seeded_db, user))))
        assert {mine.id, created.id} <= visible_ids
        assert other.id not in visible_ids
        ledger_ids = {account.id for account, _ in seeded_db.execute(inventory_ledger_query(seeded_db, user)).all()}
        assert mine.id in ledger_ids
        assert created.id not in ledger_ids
        assert other.id not in ledger_ids
        admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
        assert account_visibility_filter(seeded_db, admin) is None

        mine_order.status = "COMPLETED"
        seeded_db.flush()
        assert mine.id in set(seeded_db.scalars(select(Account.id).where(account_visibility_filter(seeded_db, user))))
        assert mine.id not in {account.id for account, _ in seeded_db.execute(inventory_ledger_query(seeded_db, user)).all()}


    def test_visible_account_does_not_leak_foreign_source_order(
        self, seeded_client, seeded_db
    ):
        account = create_account(
            seeded_db,
            game_account="scope-source-account",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="operator",
        )
        foreign_order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="other",
            account_id=account.id,
            form_extra={"business_responsible_ids": [8]},
        )
        post_event(
            seeded_db,
            foreign_order.id,
            pool_id=1, event_type="BUY",
            amount="300",
            occurred_on=TODAY,
            actor="other",
        )

        user = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )
        headers = {"Authorization": f"Bearer {build_access_token(user)}"}

        visible = select(Account.id).where(Account.id == account.id, account_visibility_filter(seeded_db, user))
        assert seeded_db.scalar(visible) == account.id
        response = seeded_client.get(
            f"/api/orders/{foreign_order.id}/execution-detail", headers=headers
        )
        assert response.status_code == 404


    def test_game_password_requires_explicit_grant(
        self, seeded_client, seeded_db
    ):
        account = _account(seeded_db, "credential-scope-account", game_password="secret")
        order = _buy(seeded_db, account, amount="300")
        viewer = CurrentUser.build(
            id=9, username="finance-reader", roles=["VIEWER"], owner_scope="ALL"
        )
        viewer_headers = {"Authorization": f"Bearer {build_access_token(viewer)}"}

        detail = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail",
            headers=viewer_headers,
        )
        assert detail.status_code == 200, detail.text
        assert "game_password" not in detail.json()["account"]
        assert "secret" not in detail.text

        from dataclasses import replace
        from app.settings.auth.session import get_current_user

        editor = CurrentUser.build(id=9, username="editor", roles=["OPERATOR"], owner_scope="ALL")
        overrides = seeded_client.app.dependency_overrides
        overrides[get_current_user] = lambda: editor
        try:
            url = f"/api/orders/{order.id}/execution-edit"
            patch = {"events": [], "profile": {"game_password": "updated"},
                     "expected_profile": {"game_password": "secret"}}
            assert seeded_client.patch(url, json=patch).status_code == 403
            editor = replace(editor, permissions=editor.permissions | {"order.password.read"})
            response = seeded_client.get(f"/api/orders/{order.id}/execution-detail")
            assert response.json()["account"]["game_password"] == "secret"
            ledger = seeded_client.get("/api/stocks/inventory/ledger")
            assert ledger.status_code == 200 and ledger.json()["items"]
            assert "game_password" not in ledger.text and "secret" not in ledger.text
            preview = seeded_client.get(f"/api/orders/{order.id}/execution-detail?image_previews=true&defer_images=true")
            assert preview.json()["account"]["game_password"] == "secret"
            assert seeded_client.patch(url, json=patch).status_code == 200
            assert seeded_client.get(f"/api/orders/{order.id}/execution-detail").json()["account"]["game_password"] == "updated"
        finally:
            overrides.pop(get_current_user, None)
