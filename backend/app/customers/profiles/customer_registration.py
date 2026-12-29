from __future__ import annotations

from app.shared.idempotency import reserve_idempotency
from sqlalchemy.orm import Session

from app.core.actor import actor_name as _actor
from app.core.security import CurrentUser
from app.core.errors import PermissionDenied
from app.customers.shared.party_fields import CUSTOMER_CONTACT_FIELDS
from app.customers.profiles.customer_schemas import CustomerCreate, CustomerWithCandidates
from app.customers.profiles.customer_merge import duplicate_candidates
from app.customers.profiles.customer_ops.queries import get_customer as parties_get_customer
from app.customers.profiles.customer_ops.writes import create_customer as parties_create_customer
from .customer_output import customer_output


def register_customer(db: Session, payload: CustomerCreate, user: CurrentUser, idempotency_key: str | None) -> CustomerWithCandidates:
    if not user.can_write_customer_contacts() and any(getattr(payload, key) for key in CUSTOMER_CONTACT_FIELDS):
        raise PermissionDenied("无权新增客户联系方式")
    record = replay = None
    if idempotency_key:
        record, replay = reserve_idempotency(db, user_id=user.id, scope="customers/create",
                                             key=idempotency_key, payload=payload)
    if replay is not None:
        customer = parties_get_customer(db, replay["id"], user)
    else:
        customer = parties_create_customer(
            db,
            display_name=payload.display_name,
            actor=_actor(user),
            contact_name=payload.contact_name,
            phone=payload.phone,
            wechat=payload.wechat,
            qq=payload.qq,
            source=payload.source,
            owner_id=(
                user.id
                if not user.is_admin and user.owner_scope != "ALL"
                else payload.owner_id
            ),
            tags=payload.tags,
            note=payload.note,
            extra_values=payload.extra_values,
        )
        if record is not None:
            record.response = {"id": customer.id}
    candidates = duplicate_candidates(
        db,
        phone=payload.phone,
        wechat=payload.wechat,
        qq=payload.qq,
        exclude_customer_id=customer.id,
        user=user,
    )
    return CustomerWithCandidates(
        customer=customer_output(db, customer, user),
        duplicate_candidates=candidates,
    )
