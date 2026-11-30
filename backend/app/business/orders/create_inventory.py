"""建单时校验或创建关联库存账号。"""
from collections.abc import Mapping
from typing import Any

from sqlalchemy.orm import Session

from app.business.inventory.profile import create_account
from app.core.errors import Validation
from app.domain.enums import BusinessMode, InventoryType
from app.domain.trade_models.account import Account


def _validate_existing_account_context(
    order_type: str,
    account: Account,
) -> None:
    """新建订单必须与已引用库存账号的业务类型匹配。"""
    expected = {
        "HS": (BusinessMode.SELF.value, InventoryType.RECOVERY.value),
        "TH": (BusinessMode.DISTRIBUTION.value, InventoryType.PICKUP.value),
        "DG": (BusinessMode.DISTRIBUTION.value, InventoryType.CONSIGNMENT.value),
    }.get(order_type)
    if expected is None:
        return
    expected_mode, expected_inventory = expected
    if (
        account.business_mode != expected_mode
    ) or (
        account.inventory_type != expected_inventory
    ):
        raise Validation(
            "库存账号业务类型与订单类型不匹配",
            details={
                "order_type": order_type,
                "account_id": account.id,
                "business_mode": account.business_mode,
                "inventory_type": account.inventory_type,
                "expected_business_mode": expected_mode,
                "expected_inventory_type": expected_inventory,
            },
        )


def _create_inline_inventory_account(session: Session, *, order_type: str, game_account: str, actor: str, game_type: str | None, game_password: str | None, channel_region: str | None, bound_phone: str | None, has_secondary: bool | None, account_note: str | None, account_description: str | None = None, wallet_realname: str | None = None, camp_account: str | None = None, secondary_images: list[str] | None = None, wallet_realname_images: list[str] | None = None, extra_values: Mapping[str, Any] | None = None) -> Account:
    mode, inventory_type = {
        "HS": ("SELF", "RECOVERY"),
        "TH": ("DISTRIBUTION", "PICKUP"),
        "DG": ("DISTRIBUTION", "CONSIGNMENT"),
    }[order_type]
    return create_account(
        session, game_account=game_account, actor=actor, game_type=game_type,
        business_mode=mode, inventory_type=inventory_type, game_password=game_password,
        channel_region=channel_region, bound_phone=bound_phone,
        has_secondary=has_secondary, note=account_note,
        account_description=account_description,
        wallet_realname=wallet_realname,
        camp_account=camp_account,
        secondary_images=secondary_images,
        wallet_realname_images=wallet_realname_images,
        extra_values=extra_values,
    )
