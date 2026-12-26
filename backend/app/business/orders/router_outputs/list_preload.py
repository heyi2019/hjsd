"""订单列表批量读取：集中加载列表摘要所需关联数据。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.business.orders.querying.amount_summaries import order_amount_summaries
from app.business.orders.querying.outbound_time import outbound_time_expression
from app.business.orders.router_outputs._shared import _operator_names
from app.business.profit_allocation.ledger_status import LedgerAllocations, confirmed_allocation_ids
from app.domain.enums import InstallmentStatus
from app.domain.parties import Counterparty, Customer, OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.shared.options.option_snapshots import option_label_maps
from app.shared.orders.amount_scope import restricted_order_ids
from app.shared.orders.installment_overdue import overdue_contract_condition
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.reminder_config import read_reminder_config


@dataclass
class ListBatch:
    restricted: set[int] = field(default_factory=set)
    outbound_times: dict[int, datetime] = field(default_factory=dict)
    basis: LedgerAllocations = field(default_factory=LedgerAllocations)
    amount_summaries: dict = field(default_factory=dict)
    events_by_order: dict[int, list] = field(default_factory=dict)
    recognition_dates: dict[int, date] = field(default_factory=dict)
    accounts_by_id: dict = field(default_factory=dict)
    inventory_operator_names: dict[int, str] = field(default_factory=dict)
    sell_responsible_names: dict[int, str] = field(default_factory=dict)
    operation_field_names: dict[int, str] = field(default_factory=dict)
    parties: dict[int, tuple] = field(default_factory=dict)
    customers_by_order: dict[int, list] = field(default_factory=dict)
    counterparties_by_order: dict[int, list] = field(default_factory=dict)
    supplier_names: dict[int, str] = field(default_factory=dict)
    source_labels: dict = field(default_factory=dict)
    operator_names: dict[int, str] = field(default_factory=dict)
    installments: dict = field(default_factory=dict)


def _form_responsible_names(db: Session, orders: list[Order], keys: tuple[str, ...]) -> dict[int, str]:
    """按 form_extra 中一类或多类负责字段批量翻译用户姓名。"""
    ids = {
        item
        for order in orders
        for key in keys
        for item in ((order.form_extra or {}).get(key) or [])
        if isinstance(item, int) and item > 0
    }
    return {
        user.id: user.display_name or user.username
        for user in db.scalars(select(User).where(User.id.in_(ids))).all()
    } if ids else {}


def _load_parties(db: Session, order_ids: list[int], batch: ListBatch) -> None:
    """载入客户与合作方参与关系，并确定每单的主体展示与来源字典。"""
    for order_id, role, name, source, created_by, created_at, participant_id in db.execute(
        select(OrderCustomerRole.order_id, OrderCustomerRole.role, Customer.display_name,
               Customer.source, Customer.created_by, Customer.created_at, Customer.id)
        .join(Customer, Customer.id == OrderCustomerRole.customer_id)
        .where(OrderCustomerRole.order_id.in_(order_ids))
        .order_by(OrderCustomerRole.id)
    ).all():
        batch.parties.setdefault(order_id, (name, role, source, created_by, created_at, "customer", participant_id))
        batch.customers_by_order.setdefault(order_id, []).append({"id": participant_id, "name": name, "role": role})
    for order_id, role, name, source, created_by, created_at, participant_id in db.execute(
        select(OrderCounterpartyRole.order_id, OrderCounterpartyRole.role, Counterparty.display_name,
               Counterparty.source, Counterparty.created_by, Counterparty.created_at, Counterparty.id)
        .join(Counterparty, Counterparty.id == OrderCounterpartyRole.counterparty_id)
        .where(OrderCounterpartyRole.order_id.in_(order_ids))
        .order_by(OrderCounterpartyRole.id)
    ).all():
        batch.parties.setdefault(order_id, (name, role, source, created_by, created_at, "counterparty", participant_id))
        batch.counterparties_by_order.setdefault(order_id, []).append({"id": participant_id, "name": name, "role": role})
        if role == "PEER":
            batch.supplier_names.setdefault(order_id, name)
    batch.source_labels = option_label_maps(db, {"CUSTOMER_SOURCE", "SUPPLIER_SOURCE"}) if batch.parties else {}


def _load_installments(db: Session, order_ids: list[int]) -> dict:
    """每单取一份分期合约：优先未取消，仅剩取消时取最近一次。"""
    if not order_ids:
        return {}
    return {
        item.order_id: item
        for item in db.execute(
            select(Installment.order_id, Installment.principal, Installment.paid_amount,
                   Installment.down_payment, Installment.per_period, Installment.final_period_adjustment,
                   Installment.waived_amount,
                   Installment.periods, Installment.status, Installment.created_at, Installment.inst_no,
                   overdue_contract_condition(date.today()).label("is_overdue"))
            .where(Installment.order_id.in_(order_ids))
            .ext(distinct_on(Installment.order_id))
            .order_by(Installment.order_id, Installment.status == InstallmentStatus.CANCELLED.value, Installment.id.desc())
        ).all()
    }


def load_list_batch(
    db: Session, orders: list[Order], *, accounts: list[Account] | None = None,
    allocations: LedgerAllocations | None = None, user: CurrentUser | None = None,
) -> ListBatch:
    """一次加载订单列表摘要所需的全部关联数据。"""
    batch = ListBatch()
    batch.restricted = restricted_order_ids(db, orders, user)
    order_ids = [item.id for item in orders]
    batch.outbound_times = dict(db.execute(select(Order.id, outbound_time_expression())
        .outerjoin(Account, Account.id == Order.account_id).where(Order.id.in_(order_ids))).all())
    # 分润筛选后只补本页缺失的依据。工资锁定单也按当前收支显示利润，人员分润沿用快照。
    basis = allocations if allocations is not None else LedgerAllocations()
    basis.load_basis(db, orders)
    if allocations is None:
        basis.confirmed = confirmed_allocation_ids(db, orders, basis=basis)
        basis.profit_start = read_reminder_config(db)["profit_start_date"]
    batch.basis = basis
    batch.amount_summaries, batch.events_by_order = order_amount_summaries(db, orders, profits=basis.profits)
    consignment_ids = [item.id for item in orders if item.order_type == "DG"]
    batch.recognition_dates = dict(db.execute(
        select(Order.id, recognized_profit_date_expression()).where(Order.id.in_(consignment_ids))
    ).all()) if consignment_ids else {}
    account_ids = [item.account_id for item in orders if item.account_id is not None]
    batch.accounts_by_id = (
        {item.id: item for item in accounts}
        if accounts is not None
        else {
            item.id: item for item in db.execute(
                select(Account.id, Account.stock_no, Account.game_type, Account.game_account,
                       Account.channel_region, Account.business_mode, Account.status, Account.inventory_entry_at,
                       Account.form_extra)
                .where(Account.id.in_(account_ids))
            ).all()
        }
        if account_ids else {}
    )
    batch.inventory_operator_names = _form_responsible_names(db, orders, ("business_responsible_ids",))
    # 售出覆盖字段 sell_responsible_ids：台账「售卖操作人」优先显示分润售出收益人，
    # 无覆盖值回退售出事件操作人（与入库「一起改」的对称口径）。
    batch.sell_responsible_names = _form_responsible_names(db, orders, ("sell_responsible_ids",))
    # 运营操作人（含交付）可能涉及的全部 user id，用于名字翻译；OPERATE 事件操作人
    # 已包含在下方 operator_names 中，这里只补 form_extra 的三类负责字段。
    batch.operation_field_names = _form_responsible_names(
        db, orders, ("operation_responsible_ids", "delivery_responsible_ids", "sell_delivery_responsible_ids"),
    )
    if order_ids:
        _load_parties(db, order_ids, batch)
    batch.operator_names = _operator_names(
        db, [event for events in batch.events_by_order.values() for event in events],
    )
    batch.installments = _load_installments(db, order_ids)
    return batch
