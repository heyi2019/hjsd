"""查询、统计及筛选候选共用的审计访问范围。保持原始快照不变。"""
from sqlalchemy import String, and_, cast, false, func, or_, select
from sqlalchemy.orm import Session

from app.core.security import (
    PERM_COUNTERPARTY_READ, PERM_CUSTOMER_READ, PERM_FINANCE_READ, PERM_ORDER_READ,
    PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_WECHAT_READ, CurrentUser,
)
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.parties import Customer, CustomerLead
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.domain.trade_models.deposit_rebate import Deposit, RebateRecord
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.rebate_links import rebate_pool_filter
from app.shared.scope import owner_scope_ids, visible_customer_ids, wechat_owner_ids
from app.shared.user_identity import own_actor_names
from app.domain.wechat import WechatConversation, WechatFollowup, WechatSyncTask


def visible_audit(db: Session, stmt, user: CurrentUser):
    if user.is_admin:
        return stmt
    owners = owner_scope_ids(db, user)
    entity, key = AuditLog.entity_type, AuditLog.entity_id
    finance = user.has(PERM_FINANCE_READ)
    pools = user.pool_ids if finance else frozenset()
    orders = select(Order.id)
    if owners is not None:
        orders = orders.where(Order.owner_id.in_(owners))
    if not user.has(PERM_ORDER_READ):
        orders = orders.where(false())

    def restrict(kinds, query, identifier=key):
        return or_(entity.not_in(kinds), identifier.in_(query))

    for kind, model, number, permission in (
        ("customer", Customer, Customer.customer_no, PERM_CUSTOMER_READ),
        ("lead", CustomerLead, CustomerLead.lead_no, "lead.read"),
        ("lead_followup", CustomerLead, cast(CustomerLead.id, String), "lead.read"),
    ):
        allowed = select(number)
        if owners is not None:
            allowed = allowed.where(model.owner_id.in_(owners))
        if not user.has(permission):
            allowed = allowed.where(false())
        stmt = stmt.where(restrict((kind,), allowed))

    if not user.has(PERM_COUNTERPARTY_READ):
        stmt = stmt.where(entity != "counterparty")
    if not user.has(PERM_WECHAT_READ):
        stmt = stmt.where(entity.not_in(("wechat_conversation", "wechat_followup", "wechat_sync_task", "wechat_sync_task_list")))
    else:
        chats = select(WechatConversation.id)
        chat_owners = wechat_owner_ids(db, user)
        if chat_owners is not None:
            tasks = select(cast(WechatSyncTask.id, String)).where(WechatSyncTask.owner_id.in_(chat_owners))
            stmt = stmt.where(restrict(("wechat_sync_task",), tasks))
            chats = chats.where(WechatConversation.owner_id.in_(chat_owners))
            stmt = stmt.where(restrict(("wechat_conversation",), chats.with_only_columns(cast(WechatConversation.id, String))))
        followups = select(cast(WechatFollowup.id, String)).where(
            WechatFollowup.conversation_id.in_(chats),
            or_(WechatFollowup.customer_id.is_(None), WechatFollowup.customer_id.in_(visible_customer_ids(db, user))),
        )
        stmt = stmt.where(restrict(("wechat_followup",), followups))
    for kind, permission in (("stock", "inventory.read"), ("account", "inventory.read"),
                             ("installment_followup", "installment.read"),
                             ("installment", "installment.read"), ("installment_operation_operators", "installment.read"),
                             ("rebate_record", "rebate.read"),
                             ("reconciliation", "reconciliation.read")):
        if not user.has(permission):
            stmt = stmt.where(entity != kind)
    rebates = select(RebateRecord.rebate_no).where(
        RebateRecord.source_order_id.in_(orders), rebate_pool_filter(pools),
    )
    events = (
        OrderEvent.order_id.in_(orders),
        or_(OrderEvent.pool_id.is_(None), OrderEvent.pool_id.in_(pools)),
        or_(OrderEvent.source_type.is_distinct_from("REBATE"), OrderEvent.source_id.in_(rebates)),
    )
    accounts = select(Account.stock_no).where(Account.id.in_(select(Order.account_id).where(Order.id.in_(orders))))
    flows = select(Cashflow.flow_no).where(
        Cashflow.pool_id.in_(pools), or_(Cashflow.order_id.is_(None), Cashflow.order_id.in_(orders)),
    )
    flow_ledgers = [kind for kind, code in (("BUSINESS", "cashflow.read"), ("STUDIO", "cashflow.read.studio"))
                    if user.has(code)]
    deposit_ledgers = [kind for kind, code in (("BUSINESS", "deposit.read"), ("STUDIO", "deposit.read.studio"))
                       if user.has(code)]
    flows = flows.where(Cashflow.ledger_type.in_(flow_ledgers))
    if not (user.has(PERM_PAYROLL_READ) and user.has(PERM_PAYROLL_READ_ALL)):
        flows = flows.where(Cashflow.entry_source.is_distinct_from("PAYROLL"))
        stmt = stmt.where(~entity.startswith("payroll_", autoescape=True))

    # 划转快照只保存账户编码。按同一划转编号核对两侧实际账户。
    transfers = select(Cashflow.source_id).where(
        Cashflow.source_type == "TRANSFER", Cashflow.source_id.is_not(None),
    ).group_by(Cashflow.source_id).having(
        func.count() >= 2, func.bool_and(Cashflow.pool_id.in_(pools)),
    )
    allowed_ids = [str(value) for value in pools]
    stmt = stmt.where(
        or_(entity != "Pool", key.in_(allowed_ids)),
        restrict(("transfer",), transfers),
        restrict(("reconciliation",), select(cast(Reconciliation.id, String)).where(Reconciliation.pool_id.in_(pools))),
        restrict(("account", "stock"), accounts),
        restrict(("order", "order_participant", "sale_cancel", "inventory_cancel", "inventory_order_edit"),
                 select(Order.order_no).where(Order.id.in_(orders))),
        restrict(("order_event",), select(OrderEvent.event_no).where(*events)),
        restrict(("inventory_event_edit",), select(cast(OrderEvent.id, String)).where(*events)),
        restrict(("cashflow", "inventory_cashflow_edit"), flows),
        restrict(("rebate_record",), rebates),
        restrict(("deposit",), select(cast(Deposit.id, String)).where(Deposit.pool_id.in_(pools), Deposit.ledger_type.in_(deposit_ledgers),
                 or_(Deposit.source_order_id.is_(None), Deposit.source_order_id.in_(orders)))),
        restrict(("installment_followup",), select(cast(Installment.id, String)).where(Installment.order_id.in_(orders))),
        restrict(("installment", "installment_operation_operators"),
                 select(Installment.inst_no).where(Installment.order_id.in_(orders)), func.split_part(key, ":", 1)),
        or_(entity != "order_import_batch", AuditLog.actor.in_(own_actor_names(db, user))),
    )
    if not user.can_view_order_allocation():
        stmt = stmt.where(AuditLog.action.not_in((AuditAction.PROFIT_ALLOCATION_SET.value, AuditAction.ORDER_PROFIT_CHANGE.value)))
    elif not (finance and user.has("finance.detail.read") and pools):
        stmt = stmt.where(AuditLog.action != AuditAction.ORDER_PROFIT_CHANGE.value)
    else:
        hidden_orders = select(Order.order_no).join(Cashflow, Cashflow.order_id == Order.id).where(
            Cashflow.pool_id.not_in(pools))
        stmt = stmt.where(or_(AuditLog.action != AuditAction.ORDER_PROFIT_CHANGE.value, key.not_in(hidden_orders)))
    for kind, source in (("deposit", "DEPOSIT"), ("installment", "INSTALLMENT")):
        blocked = select(Cashflow.source_id).where(Cashflow.source_type == source,
            Cashflow.source_id.is_not(None), Cashflow.pool_id.not_in(pools))
        stmt = stmt.where(~and_(entity == kind, key.in_(blocked)))
    for snapshot in (AuditLog.before_json, AuditLog.after_json):
        for field in ("pool_id", "refund_pool_id", "from_pool_id", "to_pool_id", "counterpart_pool_id"):
            pool = snapshot[field].as_string()
            stmt = stmt.where(or_(pool.is_(None), pool.in_(allowed_ids)))
    return stmt


def visible_link_customers(db: Session, user: CurrentUser, rows: list[AuditLog]) -> set[int]:
    """按页一次读取微信关联快照中仍可查看的档案，不改写历史记录。"""
    if user.is_admin or not user.has(PERM_CUSTOMER_READ):
        return set()
    ids = {cid for row in rows if row.entity_type == "wechat_conversation"
           for snapshot in (row.before_json, row.after_json)
           for cid in ((snapshot or {}).get("customer_ids") or []) if isinstance(cid, int)}
    return set(db.scalars(visible_customer_ids(db, user).where(Customer.id.in_(ids)))) if ids else set()


def audit_snapshot(user: CurrentUser, row: AuditLog, snapshot: dict | None,
                   link_customers: set[int] | None = None) -> dict | None:
    if snapshot is None or user.is_admin:
        return snapshot
    if row.entity_type == "wechat_conversation" and "customer_ids" in snapshot:
        snapshot = {**snapshot, "customer_ids": [cid for cid in snapshot["customer_ids"] or []
                                                 if link_customers and cid in link_customers]}
    if row.entity_type == "order_import_batch":
        return {key: snapshot[key] for key in ("created", "updated", "skipped", "inventories_created") if key in snapshot}
    if row.entity_type in {"user", "role"}:
        return None
    hidden = {"game_password", "secondary_images", "wallet_realname_images", "account_images"}
    if not user.has(PERM_CUSTOMER_READ):
        hidden.update({"contact_name", "phone", "wechat", "qq", "bound_phone", "customer_input"})
    if not user.can_read_customer_contacts() and row.entity_type != "counterparty":
        hidden.update({"contact_name", "phone", "wechat", "qq", "wechat_uids", "customer_input",
                       "customer_contact_name", "customer_phone", "customer_wechat", "customer_qq",
                       "dg_customer_contact", "dg_customer_phone", "dg_customer_wechat", "dg_customer_qq"})
    if not user.can_view_order_allocation():
        hidden.add("allocations")

    def clean(value):
        if isinstance(value, dict):
            return {k: clean(v) for k, v in value.items() if k not in hidden}
        if isinstance(value, list):
            return [clean(item) for item in value]
        return value

    return clean(snapshot)
