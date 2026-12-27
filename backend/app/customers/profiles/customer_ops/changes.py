"""客户编辑与状态变更共用的行锁、版本检查和审计。"""
from typing import Any

from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.core.write_revision import check_revision
from app.customers.profiles.customer_schemas import CustomerOut
from app.customers.shared.party_fields import to_customer_out
from app.domain.enums import AuditAction, EntityType
from app.domain.parties import Customer
from app.shared.audit import record_audit
from app.shared.forms.form_values import set_extra_values
from .queries import get_customer


def lock_customer_for_change(
    session: Session, customer_id: int, user: CurrentUser | None, expected_revision: str | None,
) -> Customer:
    customer = get_customer(session, customer_id, user, for_update=True)
    if expected_revision is not None:
        revision = CustomerOut.model_validate(to_customer_out(customer)).revision
        check_revision(expected_revision, revision, "客户资料")
    return customer


def save_customer_change(
    session: Session, customer: Customer, *, actor: str, action: AuditAction,
    before: dict[str, Any], extras: dict[str, Any],
) -> Customer:
    customer.updated_by = actor
    session.flush()

    saved_extras: dict[str, Any] = {}
    if extras:
        saved_extras = set_extra_values(
            session,
            entity_type=EntityType.CUSTOMER.value,
            entity_id=customer.id,
            values=extras.items(),
        )

    record_audit(
        session,
        action=action,
        entity_type="customer",
        entity_id=customer.customer_no,
        actor=actor,
        before=before,
        after={
            **{name: getattr(customer, name) for name in before if name != "extra_values"},
            **({"extra_values": saved_extras} if saved_extras else {}),
        },
    )
    return customer
