"""订单列表批量读取：集中加载列表摘要所需关联数据。"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from functools import cache
from itertools import chain

from sqlalchemy import Date, bindparam, case, literal, select, true
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Bundle, Session

from app.core.security import CurrentUser
from app.business.orders.querying.amount_summaries import order_amount_summaries
from app.business.orders.querying.outbound_time import ledger_sale, outbound_time_expression
from app.business.orders.router_outputs._shared import _operator_names
from app.business.profit_allocation.ledger_status import LedgerAllocations, confirmed_allocation_ids
from app.domain.enums import InstallmentStatus, OrderStatus
from app.domain.parties import Counterparty, Customer, OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.domain.options import OptionSet
from app.shared.options.fixed_option_codes import REMINDER_CODE
from app.shared.options.option_archive import OPTION_ITEM_ARCHIVE
from app.shared.options.option_snapshots import option_labels_from_rows
from app.shared.orders.amount_scope import restricted_order_ids
from app.shared.orders.installment_overdue import overdue_contract_condition
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.orders.order_sale import recognized_sale_date_expression
from app.shared.orders.profit_allocation import allocation_date_expression
from app.shared.reminder_config import parse_reminder_config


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
    source_labels: dict[int, str] = field(default_factory=dict)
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


def _load_page_options(db: Session, orders: list[Order], batch: ListBatch, *, need_reminder: bool) -> None:
    """优先沿用下单时的来源名称，缺失的字典与分润起算配置一次读取。"""
    missing = {}
    for order in orders:
        party = batch.parties.get(order.id)
        if not party or not party[2]:
            continue
        source, kind, participant_id = party[2], party[5], party[6]
        label = (order.option_label_snapshot or {}).get(f"party_source:{kind}:{participant_id}")
        if label:
            batch.source_labels[order.id] = label
        else:
            group = "CUSTOMER_SOURCE" if kind == "customer" else "SUPPLIER_SOURCE"
            missing[order.id] = (group, source)

    groups = {group for group, _ in missing.values()}
    codes = groups | {OPTION_ITEM_ARCHIVE} if groups else set()
    if need_reminder:
        codes.add(REMINDER_CODE)
    if not codes:
        return
    rows = db.scalars(select(OptionSet).where(OptionSet.code.in_(codes))).all()
    if need_reminder:
        reminder = next((row for row in rows if row.code == REMINDER_CODE), None)
        batch.basis.profit_start = parse_reminder_config(reminder)["profit_start_date"]
    if missing:
        labels = option_labels_from_rows(rows, groups)
        for order_id, key in missing.items():
            batch.source_labels[order_id] = labels.get(key, key[1])


@cache
def _page_metadata_query(with_accounts: bool, with_outbound: bool, with_recognition: bool,
                         with_cancellation: bool):
    """缓存列组合和表达式，订单编号由本次已授权的分页提供。"""
    query = select(Order.id.label("order_id")).outerjoin(Account, Account.id == Order.account_id)
    if with_accounts:
        query = query.add_columns(Bundle(
            "account", Account.id, Account.stock_no, Account.game_type, Account.game_account,
            Account.channel_region, Account.business_mode, Account.status, Account.inventory_entry_at,
            Account.form_extra,
        ))
    if with_outbound:
        # 同一条售出事件同时提供出库时刻与归期日，最终取消和代挂下架仍分别判定。
        sale = ledger_sale()
        allocation_day = allocation_date_expression if with_cancellation else recognized_sale_date_expression
        query = query.outerjoin(sale, true()).add_columns(
            outbound_time_expression(sale_time=sale.c.sold_at).label("outbound_at"),
            allocation_day(sale_date=sale.c.occurred_on).label("allocation_day"),
        )
        if with_recognition:
            recognition = case((Order.order_type == "DG", recognized_profit_date_expression(sale_date=sale.c.occurred_on)))
            query = query.add_columns(recognition.label("recognition_date"))
    return query.where(Order.id.in_(bindparam("page_ids", expanding=True)))


def _load_page_metadata(db: Session, orders: list[Order], accounts: list[Account] | None,
                        candidates: list[Order], batch: ListBatch) -> None:
    if accounts is not None:
        batch.accounts_by_id = {item.id: item for item in accounts}
    need_accounts = accounts is None and any(order.account_id is not None for order in orders)
    # ACTIVE 既没有出库时刻，也不满足售出、最终取消或代挂系统下架的核算条件。
    targets = orders if need_accounts else candidates
    if not targets:
        return
    recognize = any(order.order_type == "DG" for order in candidates)
    cancelled = any(order.status == OrderStatus.CANCELLED.value for order in candidates)
    query = _page_metadata_query(need_accounts, bool(candidates), recognize, cancelled)
    if candidates:
        batch.basis.sale_dates = {}
    for row in db.execute(query, {"page_ids": [order.id for order in targets]}):
        if need_accounts and row.account.id is not None:
            batch.accounts_by_id[row.account.id] = row.account
        if batch.basis.sale_dates is not None and row.allocation_day is not None:
            batch.basis.sale_dates[row.order_id] = row.allocation_day
        if candidates and row.outbound_at is not None:
            batch.outbound_times[row.order_id] = row.outbound_at
        if recognize and row.recognition_date is not None:
            batch.recognition_dates[row.order_id] = row.recognition_date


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
    _load_page_metadata(db, orders, accounts, candidates, batch)
    # 分润筛选后只补本页缺失的依据。工资锁定单也按当前收支显示利润，人员分润沿用快照。
    basis = allocations if allocations is not None else batch.basis
    # 库存页只延迟加载图片。部分投影缺字段时仍走批量查询，避免逐行加载。
    entries = None
    if accounts is None or all(
        order.account_id in batch.accounts_by_id
        and "inventory_entry_at" in vars(batch.accounts_by_id[order.account_id])
        for order in candidates
    ):
        entries = {
            order.id: account.inventory_entry_at.date() for order in candidates
            if (account := batch.accounts_by_id.get(order.account_id)) and account.inventory_entry_at is not None
        }
    basis.load_basis(db, orders, entry_dates=entries)
    if allocations is None and candidates:
        basis.confirmed = confirmed_allocation_ids(db, candidates, basis=basis)
    batch.basis = basis
    batch.amount_summaries, batch.events_by_order = order_amount_summaries(db, orders, profits=basis.profits)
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
        _load_page_options(db, orders, batch, need_reminder=allocations is None and bool(candidates))
    return batch
