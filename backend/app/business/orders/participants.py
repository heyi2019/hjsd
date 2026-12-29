"""建单与售出在订单事务中核对、关联或新建参与方。"""
from __future__ import annotations

from hashlib import sha256
from typing import Never

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.orders.participant_schema import ContactSnapshot, CounterpartyIdentityInput, CustomerDraftInput
from app.core.errors import Conflict, ErrorCode, PermissionDenied
from app.core.security import (
    CurrentUser, PERM_COUNTERPARTY_READ, PERM_COUNTERPARTY_UPDATE,
    PERM_CUSTOMER_CREATE, PERM_CUSTOMER_READ, PERM_CUSTOMER_UPDATE,
)
from app.customers.counterparty.counterparties import create_counterparty, update_counterparty
from app.customers.profiles.customer_ops.writes import create_customer, update_customer
from app.domain.parties import Counterparty, Customer
from app.shared.scope import owner_scope_filter


def require_party_read(user: CurrentUser | None, *, customer: bool, counterparty: bool) -> None:
    """引用已有档案须能查看对应档案，随业务新建不额外要求查看权。"""
    if user is None:
        return
    if customer and not user.has(PERM_CUSTOMER_READ):
        raise PermissionDenied("选择已有客户需要客户查看权限")
    if counterparty and not user.has(PERM_COUNTERPARTY_READ):
        raise PermissionDenied("选择已有合作方需要合作方查看权限")


def _choose[T: (Customer, Counterparty)](
    session: Session, model: type[T], draft: CustomerDraftInput | CounterpartyIdentityInput, *,
    user: CurrentUser, allow_new: bool, allow_update: bool, fill_contacts: bool,
) -> tuple[T | None, dict[str, str]]:
    kind = "customer" if model is Customer else "counterparty"
    lock_key = int.from_bytes(sha256(f"order-{kind}:{draft.display_name}".encode()).digest()[:8], "big", signed=True)
    session.execute(select(func.pg_advisory_xact_lock(lock_key)))
    stmt = select(model).where(model.display_name == draft.display_name)
    if isinstance(draft, CounterpartyIdentityInput):
        if not (getattr(draft, "role", None) and draft.resolution and draft.resolution.action == "USE"):
            stmt = stmt.where(Counterparty.type == draft.type)
    else:
        scope = owner_scope_filter(Customer.owner_id, user, session)
        if scope is not None:
            stmt = stmt.where(scope)
    candidates = session.scalars(stmt.order_by(model.id).with_for_update().execution_options(populate_existing=True)).all()
    resolution = draft.resolution
    if resolution and resolution.action == "NEW":
        if not allow_new:
            raise PermissionDenied("当前角色无权新建档案")
        return None, {}

    # 自动匹配同名档案与明确点选使用同一权限，确认冲突也不能返回不可查看的候选。
    if candidates or resolution is not None:
        require_party_read(user, customer=model is Customer, counterparty=model is Counterparty)

    def require_choice() -> Never:
        raise Conflict("请核对同名档案并选择处理方式", code=ErrorCode.PARTICIPANT_CHOICE_REQUIRED, details={
            "kind": kind, "allow_new": allow_new, "allow_update": allow_update,
            "candidates": [{"id": row.id, "number": row.customer_no if isinstance(row, Customer) else row.counterparty_no,
                            "status": row.status} for row in candidates],
        })

    supplied = {key: value for key in ContactSnapshot.model_fields if (value := getattr(draft, key, None))}
    if resolution:
        row = next((item for item in candidates if item.id == resolution.record_id), None)
        if row is None:
            require_choice()
        if resolution.action == "USE":
            return row, {}
        if not allow_update:
            raise PermissionDenied("当前角色无权在此操作中更新档案")
        if resolution.expected_contacts.model_dump() != {key: getattr(row, key) for key in ContactSnapshot.model_fields}:
            require_choice()
    elif not candidates:
        if not allow_new:
            raise PermissionDenied("当前角色无权新建客户")
        return None, {}
    else:
        matches = [item for item in candidates if any(
            key in supplied and getattr(item, key) == supplied[key] for key in ("phone", "wechat", "qq")
        )]
        if len(candidates) == 1:
            row = candidates[0]
        elif len(matches) == 1:
            row = matches[0]
        else:
            require_choice()
        # 同名或联系方式唯一命中已拉黑、已合并的档案时，允许核对后另建或改选。
        if row.status != "ACTIVE" and (allow_new or any(item.status == "ACTIVE" for item in candidates)):
            require_choice()
        if any(getattr(row, key) and getattr(row, key) != value for key, value in supplied.items()):
            require_choice()
    changes = {key: value for key, value in supplied.items() if value != getattr(row, key)} if fill_contacts else {}
    if changes and not allow_update:
        require_choice()
    return row, changes


def resolve_customer_role(
    session: Session, draft: CustomerDraftInput | None, user: CurrentUser, *, require_create_permission: bool = False,
    update_existing: bool = False,
) -> tuple[int, str] | None:
    if draft is None:
        return None
    if not user.can_write_customer_contacts() and (
        any(getattr(draft, key) for key in ("contact_name", "phone", "wechat", "qq"))
        or (draft.resolution and draft.resolution.action == "UPDATE")
    ):
        raise PermissionDenied("无权录入客户联系方式")
    customer, changes = _choose(
        session, Customer, draft, user=user, allow_new=not require_create_permission or user.has(PERM_CUSTOMER_CREATE),
        allow_update=update_existing and user.has(PERM_CUSTOMER_UPDATE) and user.can_write_customer_contacts(),
        fill_contacts=update_existing,
    )
    if customer is None:
        customer = create_customer(
            session, **draft.model_dump(exclude={"role", "resolution"}),
            owner_id=None if user.is_admin or user.owner_scope == "ALL" else user.id, actor=user.username,
        )
    elif changes:
        update_customer(session, customer.id, actor=user.username, user=user, **changes)
    return customer.id, draft.role


def resolve_counterparty(
    session: Session, draft: CounterpartyIdentityInput, user: CurrentUser, *, update_contacts: bool,
) -> int:
    counterparty, changes = _choose(
        session, Counterparty, draft, user=user, allow_new=True,
        allow_update=update_contacts and user.has(PERM_COUNTERPARTY_UPDATE), fill_contacts=update_contacts,
    )
    if counterparty is None:
        counterparty = create_counterparty(session, **draft.model_dump(exclude={"role", "resolution"}), actor=user.username)
    elif changes:
        update_counterparty(session, counterparty.id, actor=user.username, **changes)
    return counterparty.id
