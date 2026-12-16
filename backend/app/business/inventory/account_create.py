"""库存账号建档。"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.enums import AccountStatus, AuditAction, InstallmentContractType, SequenceKey
from app.domain.trade_models.account import Account
from app.shared.audit import record_audit
from app.shared.forms.form_values import set_extra_values
from app.shared.numbering import STOCK_NUMBER_PATTERN, allocate_number, match_sequence_number
from ._common import (
    ACCOUNT_FORM_SCOPE,
    validate_account_images, validate_account_profile_scope, validate_camp_account,
    validate_inventory_context, validate_optional_bool, validate_secondary_images, validate_wallet_realname,
)


def create_account(
    session: Session,
    *,
    game_account: str | None,
    actor: str,
    game_type: str | None = None,
    business_mode: str | None = None,
    inventory_type: str | None = None,
    value_added_service: str | None = None,
    game_password: str | None = None,
    camp_account: str | None = None,
    channel_region: str | None = None,
    bound_phone: str | None = None,
    has_secondary: bool | None = None,
    secondary_images: list[str] | None = None,
    wallet_realname: str | None = None,
    wallet_realname_images: list[str] | None = None,
    account_description: str | None = None,
    account_images: list[str] | None = None,
    note: str | None = None,
    extra_values: Mapping[str, Any] | None = None,
    historical_import: bool = False,
    imported_stock_no: str | None = None,
    allow_missing_game_account: bool = False,
) -> Account:
    identifier = game_account.strip() if isinstance(game_account, str) else ""
    if not identifier and not historical_import and not allow_missing_game_account:
        raise Validation("库存编号必填", details={"field": "game_account"})
    if imported_stock_no is not None and (
        not historical_import or not match_sequence_number(STOCK_NUMBER_PATTERN, imported_stock_no)
    ):
        raise Validation("导入库存编号应为 KU_ 加至少五位数字，且编号不能为零", details={"field": "stock_no"})
    # 2026-10-28 口径：game_account 不唯一——同一游戏账号可反复回购，
    # 每次收购都是独立库存实体（各自成本与生命周期），不做查重限制。
    validate_inventory_context(business_mode, inventory_type)
    if value_added_service is not None and value_added_service != InstallmentContractType.STOCK_SALE.value:
        raise Validation(
            "增值服务无效",
            details={"field": "value_added_service", "value": value_added_service},
        )
    stock_no = imported_stock_no or allocate_number(session, SequenceKey.STOCK_NO)
    has_secondary = validate_optional_bool(has_secondary, field="has_secondary")
    camp_account = validate_camp_account(camp_account)
    validated_secondary_images = validate_secondary_images(secondary_images)
    wallet_realname = validate_wallet_realname(wallet_realname)
    validated_wallet_images = validate_secondary_images(wallet_realname_images)
    validated_images = validate_account_images(account_images)
    validate_account_profile_scope(inventory_type, account_description, validated_images)
    account = Account(
        game_type=game_type,
        business_mode=business_mode,
        inventory_type=inventory_type,
        value_added_service=value_added_service,
        stock_no=stock_no,
        game_account=identifier or None,
        camp_account=camp_account,
        game_password=game_password,
        channel_region=channel_region,
        bound_phone=bound_phone,
        has_secondary=has_secondary,
        secondary_images=validated_secondary_images,
        wallet_realname=wallet_realname,
        wallet_realname_images=validated_wallet_images,
        status=AccountStatus.WAITING.value,
        account_description=account_description,
        account_images=validated_images or [],
        note=note,
        created_by=actor,
        updated_by=actor,
    )
    session.add(account)
    session.flush()
    set_extra_values(
        session,
        entity_type="account",
        entity_id=account.id,
        values=(extra_values or {}).items(),
        require_all=not historical_import,
        scope=ACCOUNT_FORM_SCOPE.get(inventory_type),
    )
    record_audit(
        session,
        action=AuditAction.ACCOUNT_CREATE,
        entity_type="account",
        entity_id=account.stock_no,
        actor=actor,
        after={
            "game_account": account.game_account,
            "camp_account": account.camp_account,
            "stock_no": account.stock_no,
            "game_type": account.game_type,
            "business_mode": account.business_mode,
            "inventory_type": account.inventory_type,
            "value_added_service": account.value_added_service,
            "wallet_realname": account.wallet_realname,
            "wallet_realname_images": account.wallet_realname_images or [],
            "status": account.status,
            "account_description": account.account_description,
            "secondary_images": account.secondary_images or [],
            "account_images": account.account_images or [],
        },
    )
    return account


