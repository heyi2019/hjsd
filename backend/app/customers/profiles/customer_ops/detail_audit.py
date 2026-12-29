from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.foundation import AuditLog
from app.core.security import CurrentUser
from app.settings.audit.visibility import audit_snapshot


def load_audit_items(session: Session, customer: Any, user: CurrentUser | None) -> list[dict[str, Any]]:
    audit_rows = session.scalars(
        select(AuditLog)
        .where(
            AuditLog.entity_type == "customer",
            AuditLog.entity_id == customer.customer_no,
        )
        .order_by(AuditLog.id.desc())
    ).all()
    return [
        {
            "id": row.id,
            "action": row.action,
            "entity_type": row.entity_type,
            "entity_id": row.entity_id,
            "actor": row.actor,
            "before": audit_snapshot(user, row, row.before_json) if user else row.before_json,
            "after": audit_snapshot(user, row, row.after_json) if user else row.after_json,
            "reason": row.reason,
            "request_id": row.request_id,
            "occurred_at": row.occurred_at,
        }
        for row in audit_rows
    ]
