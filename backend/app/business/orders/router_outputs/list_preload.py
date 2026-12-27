"""订单列表批量读取：集中加载列表摘要所需关联数据。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from functools import cache
from itertools import chain

from sqlalchemy import Date, bindparam, literal, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Bundle, Session

from app.core.security import CurrentUser
from app.business.orders.querying.amount_summaries import order_amount_summaries
from app.business.orders.querying.outbound_time import outbound_time_expression
from app.business.orders.router_outputs._shared import _operator_names
from app.business.profit_allocation.ledger_status import LedgerAllocations, confirmed_allocation_ids
from app.domain.enums import InstallmentStatus, OrderStatus
from app.domain.parties import Counterparty, Customer, OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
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
    parties: dict[int, tuple] = field(default_factory=dict)
    customers_by_order: dict[int, list] = field(default_factory=dict)
    counterparties_by_order: dict[int, list] = field(default_factory=dict)
    supplier_names: dict[int, str] = field(default_factory=dict)
    source_labels: dict = field(default_factory=dict)
    operator_names: dict[int, str] = field(default_factory=dict)
    installments: dict = field(default_factory=dict)


_RESPONSIBLE_KEYS = (
    "business_responsible_ids", "sell_responsible_ids", "operation_responsible_ids",
    "delivery_responsible_ids", "sell_delivery_responsible_ids",
)


def _party_rows():
    """合并客户与合作方，保留角色及原始登记顺序。"""
    # 客户优先，同类按关系登记顺序展示。两类关联纵向合并，避免多对多相乘。
    customers = (
        select(OrderCustomerRole.order_id, OrderCustomerRole.role, Customer.display_name,
               Customer.source, Customer.created_by, Customer.created_at, Customer.id,
               literal(0).label("kind"), OrderCustomerRole.id.label("link_id"))
        .join(Customer, Customer.id == OrderCustomerRole.customer_id)
        .where(OrderCustomerRole.order_id.in_(bindparam("page_ids", expanding=True)))
    )
    counterparties = (
        select(OrderCounterpartyRole.order_id, OrderCounterpartyRole.role, Counterparty.display_name,
               Counterparty.source, Counterparty.created_by, Counterparty.created_at, Counterparty.id,
               literal(1), OrderCounterpartyRole.id)
        .join(Counterparty, Counterparty.id == OrderCounterpartyRole.counterparty_id)
        .where(OrderCounterpartyRole.order_id.in_(bindparam("page_ids", expanding=True)))
    )
    return customers.union_all(counterparties).subquery()


def _contract_rows():
    """每单取一份分期合约：优先未取消，仅剩取消时取最近一次。"""
    return (
        select(Installment.order_id, Installment.principal, Installment.paid_amount,
               Installment.down_payment, Installment.per_period, Installment.final_period_adjustment,
               Installment.waived_amount,
               Installment.periods, Installment.status, Installment.created_at, Installment.inst_no,
               overdue_contract_condition(bindparam("as_of", type_=Date)).label("is_overdue"))
        .where(Installment.order_id.in_(bindparam("page_ids", expanding=True)))
        .ext(distinct_on(Installment.order_id))
        .order_by(Installment.order_id, Installment.status == InstallmentStatus.CANCELLED.value, Installment.id.desc())
    ).subquery()


@cache
def _relation_query():
    """只复用语句结构，日期和订单按请求绑定，团队条件由 Session 注入。"""
    parties = _party_rows()
    contracts = _contract_rows()
    # 两侧都可能缺失。合约已按订单去重，不会将同一参与关系重复装配。
    return (
        select(Bundle("party", *parties.c), Bundle("contract", *contracts.c))
        .select_from(parties.join(contracts, parties.c.order_id == contracts.c.order_id, full=True))
        .order_by(parties.c.kind, parties.c.link_id)
    )


def _load_relations(db: Session, order_ids: list[int], batch: ListBatch) -> None:
    params = {"page_ids": order_ids, "as_of": date.today()}
    for party, contract in db.execute(_relation_query(), params):
        if contract.order_id is not None:
            batch.installments.setdefault(contract.order_id, contract)
        if party.order_id is None:
            continue
        order_id, role, name, source, created_by, created_at, participant_id, kind, _ = party
        party_type = "counterparty" if kind else "customer"
        relations = batch.counterparties_by_order if kind else batch.customers_by_order
        batch.parties.setdefault(order_id, (name, role, source, created_by, created_at, party_type, participant_id))
        relations.setdefault(order_id, []).append({"id": participant_id, "name": name, "role": role})
        if kind and role == "PEER":
            batch.supplier_names.setdefault(order_id, name)
    batch.source_labels = option_label_maps(db, {"CUSTOMER_SOURCE", "SUPPLIER_SOURCE"}) if batch.parties else {}


def load_list_batch(
    db: Session, orders: list[Order], *, accounts: list[Account] | None = None,
    allocations: LedgerAllocations | None = None, user: CurrentUser | None = None,
) -> ListBatch:
    """一次加载订单列表摘要所需的全部关联数据。"""
    batch = ListBatch()
    batch.restricted = restricted_order_ids(db, orders, user)
    order_ids = [item.id for item in orders]
    # 进行中订单尚无出库时间，分润状态也必定被阻断。利润和历史绑定规则仍需展示。
    candidates = [order for order in orders if order.status != OrderStatus.ACTIVE.value]
    if candidates:
        batch.outbound_times = dict(db.execute(
            select(Order.id, outbound_time_expression())
            .outerjoin(Account, Account.id == Order.account_id)
            .where(Order.id.in_([order.id for order in candidates]))
        ).all())
    # 分润筛选后只补本页缺失的依据。工资锁定单也按当前收支显示利润，人员分润沿用快照。
    basis = allocations if allocations is not None else LedgerAllocations()
    basis.load_basis(db, orders)
    if allocations is None and candidates:
        basis.confirmed = confirmed_allocation_ids(db, candidates, basis=basis)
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
    responsible_ids = (
        uid for order in orders for key in _RESPONSIBLE_KEYS
        if isinstance(values := (order.form_extra or {}).get(key), list)
        for uid in values if isinstance(uid, int) and uid > 0
    )
    batch.operator_names = _operator_names(
        db, chain.from_iterable(batch.events_by_order.values()), responsible_ids=responsible_ids,
    )
    if order_ids:
        _load_relations(db, order_ids, batch)
    return batch
