"""business.orders.create：订单建档与参与方写入（ORD-01）。

建单只落订单主档与参与关系，金额一律由后续事件派生，不在建档时写汇总。
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date
from typing import Any

from app.shared.numbering import ORDER_NUMBER_PATTERN, match_sequence_number
from app.shared.audit import record_audit
from app.shared.games.game_references import game_reference_labels
from app.shared.options.option_snapshots import option_label_maps, update_option_label_snapshot
from app.core.security import CurrentUser
from app.domain.users import User
from app.settings.field_definitions.order_types import get_order_type_by_code
from app.settings.field_definitions.sequences import next_order_no
from app.customers.counterparty.counterparties import assert_counterparty_usable
from app.customers.profiles.customer_merge import assert_customer_usable
from app.business.inventory.profile import get_account
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import ErrorCode, Validation
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.enums import AuditAction, OrderStatus, OrderType
from app.domain.parties import OrderCounterpartyRole, OrderCustomerRole

from app.business.orders._shared import _validate_participant_roles
from app.business.orders.creation.create_inventory import _create_inline_inventory_account, _validate_existing_account_context
from app.business.orders.creation.create_inputs import prepare_order_inputs
from app.business.orders.creation.create_roles.guards import (
    _assert_no_duplicate_inventory_account,
)


def _resolve_order_type_definition(session: Session, order_type: str):
    """解析并校验建单业务类型定义。"""
    definition = get_order_type_by_code(session, order_type)
    if definition is None:
        raise Validation(
            f"业务类型 {order_type} 不存在", details={"order_type": order_type}
        )
    if definition.code not in OrderType.values():
        raise Validation("仅支持回收、提号和代挂", details={"order_type": order_type})
    if not definition.is_active:
        raise Validation(
            f"业务类型 {order_type} 已停用，禁止新建单",
            code=ErrorCode.ORDER_TYPE_DISABLED,
            details={"order_type": order_type},
        )
    return definition


def _assert_account_bindable(session: Session, account_id: int, user: CurrentUser | None, order_type: str) -> None:
    """校验已有库存账号可绑定且尚未被其他订单占用。"""
    account = get_account(session, account_id, user)
    _validate_existing_account_context(order_type, account)
    bound_order = session.execute(
        select(Order.id, Order.order_no).where(Order.account_id == account_id)
    ).one_or_none()
    if bound_order is not None:
        raise Validation(
            "库存账号已绑定订单，不能重复建单",
            details={
                "account_id": account_id,
                "bound_order_id": bound_order.id,
                "bound_order_no": bound_order.order_no,
            },
        )


def _validate_participants(
    session: Session, order_type: str,
    customer_roles: Sequence[tuple[int, str]], counterparty_roles: Sequence[tuple[int, str]],
    user: CurrentUser | None,
) -> tuple[list[tuple[int, str, Any]], list[tuple[int, str, Any]]]:
    """校验并解析客户与合作方参与关系。"""
    _validate_participant_roles(order_type, customer_roles, counterparty_roles)
    customers_by_id = {
        customer_id: assert_customer_usable(session, customer_id, user=user)
        for customer_id in sorted({customer_id for customer_id, _role in customer_roles})
    }
    customer_participants = [
        (customer_id, role, customers_by_id[customer_id])
        for customer_id, role in customer_roles
    ]
    counterparty_participants = [
        (counterparty_id, role, assert_counterparty_usable(session, counterparty_id))
        for counterparty_id, role in counterparty_roles
    ]
    return customer_participants, counterparty_participants


def _resolve_owner_id(session: Session, owner_id: int | None, user: CurrentUser | None) -> int | None:
    """按数据范围与操作人确定并校验订单负责人。"""
    if user is not None and not user.is_admin and user.owner_scope != "ALL":
        owner_id = user.id
    # 管理员或 ALL 范围建单未指定负责人时，负责人明确归属为操作人本人，
    # 这样订单不会因 owner_id 为空而脱离 SELF 用户的数据范围。
    if owner_id is None and user is not None:
        owner_id = user.id
    if owner_id is None:
        return None
    if isinstance(owner_id, bool) or not isinstance(owner_id, int) or owner_id <= 0:
        raise Validation(
            "订单负责人 ID 必须为正整数", details={"field": "owner_id", "value": owner_id}
        )
    owner = session.get(User, owner_id, with_for_update={"read": True}, populate_existing=True)
    if owner is None:
        raise Validation(
            "订单负责人不存在", details={"field": "owner_id", "owner_id": owner_id}
        )
    if not owner.is_active:
        raise Validation(
            "订单负责人必须是启用用户",
            details={"field": "owner_id", "owner_id": owner_id},
        )
    return owner_id


def _bind_or_create_inventory(
    session: Session, *, order_type: str, snap: Mapping[str, Any],
    actor: str, confirm_repurchase: bool,
) -> int | None:
    """内联创建库存账号或复用已绑定账号，返回账号 ID。"""
    game_account = snap.get("game_account")
    game_type = snap.get("game_type")
    if game_account:
        _assert_no_duplicate_inventory_account(
            session,
            game_account=game_account,
            game_type=game_type,
            confirm_repurchase=confirm_repurchase,
        )
    return _create_inline_inventory_account(
        session, order_type=order_type, game_account=game_account, actor=actor,
        game_type=game_type, game_password=snap.get("game_password"), channel_region=snap.get("channel_region"),
        bound_phone=snap.get("bound_phone"), has_secondary=snap.get("has_secondary"), account_note=snap.get("note"),
        account_description=snap.get("account_description"),
        wallet_realname=snap.get("wallet_realname"), camp_account=snap.get("camp_account"),
        secondary_images=snap.get("secondary_images"),
        wallet_realname_images=snap.get("wallet_realname_images"),
        extra_values=snap.get("extra_values"),
    ).id


def _build_order_account_snapshot(
    session: Session, account_snapshot: dict[str, Any] | None, account_id: int | None,
) -> dict[str, Any] | None:
    """生成订单快照：关联账号时补标签，并剔除账号私有的二次/实名图片。"""
    order_account_snapshot = account_snapshot
    if order_account_snapshot is None and account_id is not None:
        linked_account = session.get(Account, account_id)
        if linked_account is not None:
            games, channels = game_reference_labels(session)
            snapshot = {}
            for key, value, labels in (
                ("game_type", linked_account.game_type, games),
                ("channel_region", linked_account.channel_region, channels),
            ):
                if value:
                    snapshot[key] = value
                    if value in labels:
                        snapshot[f"{key}_label"] = labels[value]
            order_account_snapshot = snapshot or None
    if account_snapshot is not None and (
        "secondary_images" in account_snapshot or "wallet_realname_images" in account_snapshot
    ):
        order_account_snapshot = {
            key: value
            for key, value in account_snapshot.items()
            if key not in {"secondary_images", "wallet_realname_images"}
        }
    return order_account_snapshot


def _participant_option_snapshots(
    session: Session, order_type: str, form_extra: Mapping[str, Any] | None,
    customer_participants: Sequence[tuple[int, str, Any]],
    counterparty_participants: Sequence[tuple[int, str, Any]],
) -> dict[str, str]:
    """汇总表单字段与参与方来源的选项标签快照。"""
    option_snapshots = update_option_label_snapshot(session, None, None, form_extra, scopes=(order_type,))
    if customer_participants or counterparty_participants:
        source_labels = option_label_maps(session, {"CUSTOMER_SOURCE", "SUPPLIER_SOURCE"})
        for kind, group, participants in (
            ("customer", "CUSTOMER_SOURCE", customer_participants),
            ("counterparty", "SUPPLIER_SOURCE", counterparty_participants),
        ):
            for participant_id, _role, participant in participants:
                if participant.source:
                    option_snapshots[f"party_source:{kind}:{participant_id}"] = source_labels.get(
                        (group, participant.source), participant.source,
                    )
    return option_snapshots


def _write_roles_and_audit(
    session: Session, order: Order,
    customer_participants: Sequence[tuple[int, str, Any]],
    counterparty_participants: Sequence[tuple[int, str, Any]],
    *, actor: str, imported_order_no: str | None,
    historical_import_reference: Mapping[str, str] | None,
) -> None:
    """写入参与关系与建单审计。"""
    role_records: list[dict[str, Any]] = []
    for customer_id, role, customer in customer_participants:
        role_records.append({"kind": "customer", "id": customer.customer_no, "role": role})
        session.add(OrderCustomerRole(order_id=order.id, customer_id=customer_id, role=role))
    for counterparty_id, role, counterparty in counterparty_participants:
        role_records.append(
            {"kind": "counterparty", "id": counterparty.counterparty_no, "role": role}
        )
        session.add(OrderCounterpartyRole(order_id=order.id, counterparty_id=counterparty_id, role=role))
    session.flush()
    audit_after: dict[str, Any] = {
        "order_type": order.order_type, "status": order.status, "roles": role_records,
        "imported": imported_order_no is not None,
    }
    if historical_import_reference:
        audit_after["historical_import_reference"] = dict(historical_import_reference)
    record_audit(
        session,
        action=AuditAction.ORDER_CREATE,
        entity_type="order",
        entity_id=order.order_no,
        actor=actor,
        after=audit_after,
    )


def create_order(
    session: Session,
    *,
    order_type: str,
    trade_date: date,
    account_snapshot: dict[str, Any] | None = None,
    actor: str,
    account_id: int | None = None,
    confirm_repurchase: bool = False,
    owner_id: int | None = None,
    note: str | None = None,
    customer_roles: Sequence[tuple[int, str]] = (),
    counterparty_roles: Sequence[tuple[int, str]] = (),
    form_extra: Mapping[str, Any] | None = None,
    form_context: Mapping[str, Any] | None = None,
    user: CurrentUser | None = None,
    imported_order_no: str | None = None,
    historical_import_reference: Mapping[str, str] | None = None,
    bind_inventory: bool = True,
) -> Order:
    if historical_import_reference and imported_order_no is None:
        raise Validation("历史导入参考资料仅适用于导入订单")
    if imported_order_no is not None:
        if bind_inventory or account_id is not None or not match_sequence_number(ORDER_NUMBER_PATTERN, imported_order_no) or not imported_order_no.startswith(order_type):
            raise Validation("导入订单编号或库存关联无效")
    elif not bind_inventory:
        raise Validation("只有导入订单可以跳过库存关联")
    definition = _resolve_order_type_definition(session, order_type)
    existing_account = get_account(session, account_id, user) if account_id is not None and account_snapshot is None else None
    account_snapshot, form_extra = prepare_order_inputs(
        session, order_type=definition.code, account_snapshot=account_snapshot, account_id=account_id,
        form_context=form_context, form_extra=form_extra, trade_date=trade_date, note=note,
        historical_import=imported_order_no is not None, existing_account=existing_account,
    )
    if account_id is not None:
        _assert_account_bindable(session, account_id, user, definition.code)

    customer_participants, counterparty_participants = _validate_participants(
        session, definition.code, customer_roles, counterparty_roles, user,
    )
    owner_id = _resolve_owner_id(session, owner_id, user)

    # 快照是建单和内联建库的单一事实源；订单行只落快照，不再写平铺列。
    snap = account_snapshot or {}
    if bind_inventory and account_id is None:
        account_id = _bind_or_create_inventory(
            session, order_type=definition.code, snap=snap, actor=actor,
            confirm_repurchase=confirm_repurchase,
        )
    order_account_snapshot = _build_order_account_snapshot(session, account_snapshot, account_id)
    option_snapshots = _participant_option_snapshots(
        session, definition.code, form_extra, customer_participants, counterparty_participants,
    )
    order = Order(
        order_no=imported_order_no or next_order_no(session, definition),
        order_type=definition.code,
        trade_date=trade_date,
        account_snapshot=order_account_snapshot,
        account_id=account_id,
        status=OrderStatus.ACTIVE.value,
        owner_id=owner_id,
        note=note,
        form_extra=dict(form_extra) if form_extra else None,
        option_label_snapshot=option_snapshots or None,
        created_by=actor,
        updated_by=actor,
    )
    session.add(order)
    session.flush()
    # 建单时先用建单时间。买入过账后按买入业务日确定入库时间，历史导入保留明确填写的时间。
    # 数据库存储精确到秒，前端展示时再收敛到分钟；若后续建单流程失败，外层事务会整体回滚。
    if order.account_id is not None:
        account = session.get(Account, order.account_id)
        if account is not None:
            account.inventory_entry_at = order.created_at.replace(microsecond=0)

    _write_roles_and_audit(
        session, order, customer_participants, counterparty_participants,
        actor=actor, imported_order_no=imported_order_no,
        historical_import_reference=historical_import_reference,
    )
    return order


__all__ = ["create_order"]
