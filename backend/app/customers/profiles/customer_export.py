from __future__ import annotations

from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.core.security import CurrentUser
from app.domain.enums import AuditAction
from app.settings.lists.export import build_list_csv
from app.customers.profiles.customer_ops.queries import list_customers as parties_list_customers
from .customer_output import customer_list_rows


def export_customer_rows(db: Session, filters: dict, sort_desc: bool, user: CurrentUser) -> str:
    customers = parties_list_customers(
        db, **filters, user=user, limit=None, offset=0, sort_desc=sort_desc
    )
    rows = customer_list_rows(db, customers, user)
    csv_text, meta = build_list_csv(db, "CUSTOMER", rows, readable_values=True)
    record_audit(
        db,
        action=AuditAction.LIST_EXPORT,
        entity_type="list_export",
        entity_id="CUSTOMER",
        actor=user.username,
        after={
            "rows": meta["row_count"],
            "column_count": meta["column_count"],
            "truncated": meta["truncated"],
        },
    )
    return csv_text
