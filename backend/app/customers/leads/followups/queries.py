from sqlalchemy import String, case, cast, func, literal, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session, aliased

from app.core.errors import PermissionDenied
from app.core.security import CurrentUser, PERM_CUSTOMER_READ
from app.customers.profiles.customer_ops.queries import get_customer
from app.domain.foundation import AuditLog
from app.domain.parties import Customer, CustomerLead
from app.shared.scope import owner_scope_filter
from ..leads_queries import get_lead

ACTION = "LEAD_FOLLOWUP"


def _records():
    return select(AuditLog).where(AuditLog.entity_type == "lead_followup", AuditLog.action == ACTION)


def followup_output(row):
    return {"id": row.id, "lead_id": int(row.entity_id), "created_by": row.after_json["employee"],
            "created_at": row.occurred_at.isoformat(), "note": row.after_json["note"],
            "next_followup_date": row.after_json["next_followup_date"]}


def _customer_after_merges(previous):
    """只沿登记前已发生的合并追溯，按审计编号区分同秒操作。"""
    merge = aliased(AuditLog)
    chain = select(previous.label("customer_id"), literal(0).label("merge_id")).cte(recursive=True, nesting=True)
    chain = chain.union_all(
        select(Customer.merged_into_id, merge.id)
        .join_from(Customer, chain, Customer.id == chain.c.customer_id)
        .join(merge, merge.entity_id == Customer.customer_no)
        .where(Customer.merged_into_id.is_not(None), merge.entity_type == "customer",
               merge.action == "CUSTOMER_MERGE", merge.team_id.is_not_distinct_from(Customer.team_id),
               merge.id > chain.c.merge_id, merge.id < AuditLog.id)
        .correlate(AuditLog)
    )
    return select(chain.c.customer_id).order_by(chain.c.merge_id.desc()).limit(1).scalar_subquery()


def _followup_customer_id():
    """新记录只认登记快照。旧记录取最近一次客户写入，缺失时再取下一次变更前值。"""
    change = aliased(AuditLog)
    before = cast(change.before_json, JSONB)
    after = cast(change.after_json, JSONB)
    changes = (
        change.entity_type == "lead", change.entity_id == CustomerLead.lead_no,
        change.action.in_(["LEAD_CREATE", "LEAD_UPDATE", "LEAD_CONVERT"]),
        before.has_key("customer_id") | after.has_key("customer_id") | after.has_key("filled_customer_id"),
    )
    # 0 区分「已知为空或变更前值缺失」和「从未变更」，前者仅留在原需求时间线。
    previous = select(func.coalesce(after["customer_id"].as_integer(), after["filled_customer_id"].as_integer(), 0)).where(
        *changes, change.id < AuditLog.id,
    ).correlate(CustomerLead, AuditLog).order_by(change.id.desc()).limit(1).scalar_subquery()
    following = select(func.coalesce(before["customer_id"].as_integer(), 0)).where(
        *changes, change.id > AuditLog.id,
    ).correlate(CustomerLead, AuditLog).order_by(change.id).limit(1).scalar_subquery()
    snapshot = cast(AuditLog.after_json, JSONB)
    return case((snapshot.has_key("customer_id"), snapshot["customer_id"].as_integer()),
                else_=func.coalesce(_customer_after_merges(previous), following, CustomerLead.customer_id))


def customer_followup_query(db, customer_ids, user):
    stmt = _records().join(CustomerLead, cast(CustomerLead.id, String) == AuditLog.entity_id)
    scope = owner_scope_filter(CustomerLead.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    keys = stmt.with_only_columns(AuditLog.id.label("id"), AuditLog.occurred_at.label("at"),
                                  literal(1).label("is_lead"), _followup_customer_id().label("source_id"),
                                  maintain_column_froms=True).subquery()
    return select(keys).where(keys.c.source_id.in_(customer_ids))


def list_history(db: Session, lead_id: int, customer_id: int | None, user: CurrentUser):
    get_lead(db, lead_id, user)
    stmt = _records().where(AuditLog.entity_id == str(lead_id))
    if customer_id is not None:
        if not user.has(PERM_CUSTOMER_READ):
            raise PermissionDenied("缺少客户查看权限")
        get_customer(db, customer_id, user)
        stmt = stmt.join(CustomerLead, cast(CustomerLead.id, String) == AuditLog.entity_id).where(
            _followup_customer_id() == customer_id)
    return [followup_output(row) for row in db.scalars(stmt.order_by(AuditLog.occurred_at.desc(), AuditLog.id.desc()))]
