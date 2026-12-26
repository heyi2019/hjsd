from app.customers.leads.followups.queries import customer_followup_query, followup_output
from sqlalchemy import select, union_all

from app.core.errors import PermissionDenied
from app.core.security import PERM_WECHAT_READ
from app.customers.profiles.customer_ops.queries import get_customer
from app.domain.foundation import AuditLog
from app.domain.wechat import WechatFollowup
from app.customers.shared.merged_sources import visible_merged_customers, mark_merged_sources
from app.customers.wechat.contacts.followup_queries import wechat_output, wechat_history_query


def customer_history_keys(db, customer_id, user):
    get_customer(db, customer_id, user)
    customer_ids = visible_merged_customers(db, customer_id, user)
    sources = []
    if user.has("lead.read"):
        sources.append(customer_followup_query(db, customer_ids, user))
    if user.has(PERM_WECHAT_READ):
        sources.append(wechat_history_query(db, customer_ids, user))
    if not sources:
        raise PermissionDenied("缺少跟进记录查看权限")
    return union_all(*sources).subquery()


def customer_history_page(db, keys, offset, limit, customer_id):
    page = db.execute(select(keys).order_by(keys.c.at.desc(), keys.c.is_lead.desc(), keys.c.id.desc())
                      .offset(offset).limit(limit)).all()
    records = {}
    for source, model, output in ((1, AuditLog, followup_output), (0, WechatFollowup, wechat_output)):
        ids = [row.id for row in page if row.is_lead == source]
        if ids:
            records.update({(source, record.id): output(record) for record in
                            db.scalars(select(model).where(model.id.in_(ids)))})
    return mark_merged_sources(db, [records[(row.is_lead, row.id)] for row in page], customer_id,
                                [row.source_id for row in page])
