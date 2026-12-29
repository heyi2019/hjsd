from __future__ import annotations

from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.core.security import CurrentUser
from app.domain.enums import AuditAction
from app.settings.lists.export import build_list_csv
from app.customers.profiles.customer_ops.queries import list_customers as parties_list_customers
from app.customers.shared.party_fields import CUSTOMER_CONTACT_FIELDS
from .customer_output import customer_list_rows


def export_customer_rows(db: Session, filters: dict, sort_desc: bool, user: CurrentUser) -> str:
    customers = parties_list_customers(
        db, **filters, user=user, limit=None, offset=0, sort_desc=sort_desc
    )
    rows = customer_list_rows(db, customers, user)
    excluded = () if user.can_export_customer_contacts() else CUSTOMER_CONTACT_FIELDS
    for row in rows:
        for key in excluded:
            row.pop(key, None)
    csv_text, meta = build_list_csv(db, "CUSTOMER", rows, readable_values=True, excluded_keys=excluded)
    record_audit(
        db,
        action=AuditAction.LIST_EXPORT,
        entity_type="list_export",
        entity_id="CUSTOMER",
        actor=user.username,
        after={
            "rows": meta["row_count"],
            "contact_export_allowed": not excluded,
            "column_count": meta["column_count"],
            "truncated": meta["truncated"],
        },
    )
    return csv_text
