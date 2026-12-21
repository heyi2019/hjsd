"""business.orders.router_outputs.list_payload：订单列表摘要装配。"""
from __future__ import annotations

from datetime import date, datetime

from app.core.security import CurrentUser
from app.shared.orders.amount_scope import restricted_order_ids
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.orders.order_sale import latest_sale_event
from app.shared.reminder_config import read_reminder_config
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from app.domain.enums import InstallmentStatus
from app.domain.parties import (
    Counterparty,
    Customer,
    OrderCounterpartyRole,
    OrderCustomerRole,
)
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.shared.orders.installment_overdue import installment_display_status, overdue_contract_condition
from app.shared.options.option_snapshots import option_label_maps
from app.shared.orders.order_extra_values import merged_order_extra_values
from app.business.orders.router_outputs.output_labels import _elapsed_label, _form_responsible_label, _selected_operator_label
from app.business.orders.querying.amount_summaries import order_amount_summaries
from app.business.profit_allocation.candidates import operation_operator_ids
from app.business.profit_allocation.ledger_status import LedgerAllocations, confirmed_allocation_ids
from app.shared.orders.profit_allocation import allocation_block_reason
from app.business.orders.router_outputs._shared import _operator_names
from app.business.orders.querying.outbound_time import outbound_time_expression
from app.business.shared.cancellation.installment_cancellation import installment_cancel_block_reason
from app.business.shared.order_detail.timestamps import sale_timestamp
from app.settings.field_definitions.classification import classification_for_order_type


def order_list_payload(
    db: Session, orders: list[Order], *, accounts: list[Account] | None = None,
    allocations: LedgerAllocations | None = None, user: CurrentUser | None = None,
) -> list[dict]:
    """组装工作台摘要，避免列表页为每一行再请求详情。"""
    if not orders:
        return []
    restricted = restricted_order_ids(db, orders, user)
    order_ids = [item.id for item in orders]
    outbound_times = dict(db.execute(select(Order.id, outbound_time_expression())
        .outerjoin(Account, Account.id == Order.account_id).where(Order.id.in_(order_ids))).all())
    # 分润筛选后只补本页缺失的依据。工资锁定单也按当前收支显示利润，人员分润沿用快照。
    basis = allocations if allocations is not None else LedgerAllocations()
    basis.load_basis(db, orders)
    if allocations is None:
        basis.confirmed = confirmed_allocation_ids(db, orders, basis=basis)
        basis.profit_start = read_reminder_config(db)["profit_start_date"]
    amount_summaries, events_by_order = order_amount_summaries(db, orders, profits=basis.profits)
    profit_rules = basis.rules
    consignment_ids = [item.id for item in orders if item.order_type == "DG"]
    recognition_dates = dict(db.execute(
        select(Order.id, recognized_profit_date_expression()).where(Order.id.in_(consignment_ids))
    ).all()) if consignment_ids else {}
    account_ids = [item.account_id for item in orders if item.account_id is not None]
    accounts_by_id = (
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
    inventory_responsible_ids = {
        item
        for source_order in orders
        for item in ((source_order.form_extra or {}).get("business_responsible_ids") or [])
        if isinstance(item, int) and item > 0
    }
    inventory_operator_names = {
        item.id: item.display_name or item.username
        for item in db.scalars(select(User).where(User.id.in_(inventory_responsible_ids))).all()
    } if inventory_responsible_ids else {}
    # 售出覆盖字段 sell_responsible_ids：台账「售卖操作人」优先显示分润售出收益人，
    # 无覆盖值回退售出事件操作人（与入库「一起改」的对称口径）。
    sell_responsible_ids = {
        item
        for source_order in orders
        for item in ((source_order.form_extra or {}).get("sell_responsible_ids") or [])
        if isinstance(item, int) and item > 0
    }
    sell_responsible_names = {
        item.id: item.display_name or item.username
        for item in db.scalars(select(User).where(User.id.in_(sell_responsible_ids))).all()
    } if sell_responsible_ids else {}
    # 运营操作人（含交付）可能涉及的全部 user id，用于名字翻译；OPERATE 事件操作人
    # 已包含在下方 operator_names 中，这里只补 form_extra 的三类负责字段。
    operation_field_ids = {
        item
        for source_order in orders
        for key in ("operation_responsible_ids", "delivery_responsible_ids", "sell_delivery_responsible_ids")
        for item in ((source_order.form_extra or {}).get(key) or [])
        if isinstance(item, int) and item > 0
    }
    operation_field_names = {
        item.id: item.display_name or item.username
        for item in db.scalars(select(User).where(User.id.in_(operation_field_ids))).all()
    } if operation_field_ids else {}

    parties: dict[int, tuple[str, str, str | None, str, datetime, str, int]] = {}
    customers_by_order: dict[int, list[dict[str, str | int]]] = {}
    counterparties_by_order: dict[int, list[dict[str, str | int]]] = {}
    supplier_names: dict[int, str] = {}
    if order_ids:
        for order_id, role, name, source, created_by, created_at, participant_id in db.execute(
            select(OrderCustomerRole.order_id, OrderCustomerRole.role, Customer.display_name,
                   Customer.source, Customer.created_by, Customer.created_at, Customer.id)
            .join(Customer, Customer.id == OrderCustomerRole.customer_id)
            .where(OrderCustomerRole.order_id.in_(order_ids))
            .order_by(OrderCustomerRole.id)
        ).all():
            parties.setdefault(order_id, (name, role, source, created_by, created_at, "customer", participant_id))
            customers_by_order.setdefault(order_id, []).append({"id": participant_id, "name": name, "role": role})
        for order_id, role, name, source, created_by, created_at, participant_id in db.execute(
            select(OrderCounterpartyRole.order_id, OrderCounterpartyRole.role, Counterparty.display_name,
                   Counterparty.source, Counterparty.created_by, Counterparty.created_at, Counterparty.id)
            .join(Counterparty, Counterparty.id == OrderCounterpartyRole.counterparty_id)
            .where(OrderCounterpartyRole.order_id.in_(order_ids))
            .order_by(OrderCounterpartyRole.id)
        ).all():
            parties.setdefault(order_id, (name, role, source, created_by, created_at, "counterparty", participant_id))
            counterparties_by_order.setdefault(order_id, []).append({"id": participant_id, "name": name, "role": role})
            if role == "PEER":
                supplier_names.setdefault(order_id, name)
    source_labels = option_label_maps(db, {"CUSTOMER_SOURCE", "SUPPLIER_SOURCE"}) if parties else {}

    operator_names = _operator_names(
        db,
        [event for events in events_by_order.values() for event in events],
    )

    installments = {
        item.order_id: item
        for item in db.execute(
            select(Installment.order_id, Installment.principal, Installment.paid_amount,
                   Installment.periods, Installment.status, Installment.created_at, Installment.inst_no,
                   overdue_contract_condition(date.today()).label("is_overdue"))
            .where(Installment.order_id.in_(order_ids))
            # 优先选未取消的合约。仅剩取消记录时继续展示最近一次取消。
            .ext(distinct_on(Installment.order_id))
            .order_by(Installment.order_id, Installment.status == InstallmentStatus.CANCELLED.value, Installment.id.desc())
        ).all()
    } if order_ids else {}

    payloads: list[dict] = []
    for order in orders:
        account = accounts_by_id.get(order.account_id)
        snapshot = order.account_snapshot or {}
        extra_values, option_snapshot = merged_order_extra_values(
            order.form_extra, account.form_extra if account else None,
            snapshot.get("extra_values"), order.option_label_snapshot, has_account=account is not None,
        )
        events = events_by_order.get(order.id, [])
        installment = installments.get(order.id)
        amounts = amount_summaries[order.id]
        allocation_day = (basis.sale_dates or {}).get(order.id)
        block_reason = allocation_block_reason(
            order.status, installment.status if installment else None,
            final_with_profit=bool(allocation_day and basis.profits.get(order.id)),
        )
        latest = events[0] if events else None
        sale_event = latest_sale_event(order.order_type, events)
        allocation_status = None
        if block_reason is None:
            if order.id in basis.confirmed:
                allocation_status = "allocated"
            elif not basis.profit_start or not allocation_day or allocation_day >= basis.profit_start:
                allocation_status = "pending"
        party = parties.get(order.id)
        sale_at = (
            sale_timestamp(sale_event)
            if sale_event
            else installment.created_at if installment else None
        )
        sale_operator = (
            _form_responsible_label(order.form_extra, sell_responsible_names, None, key="sell_responsible_ids")
            or ((_selected_operator_label(sale_event, operator_names) or None) if sale_event else None)
        )
        # 运营操作人 = 覆盖回写 operation_responsible_ids 优先，否则运营动作 + 交付合并。
        operation_operator = (
            "、".join(
                operator_names.get(uid) or operation_field_names.get(uid)
                for uid in operation_operator_ids(events, order.form_extra)
                if operator_names.get(uid) or operation_field_names.get(uid)
            ) or None
        )
        inventory_entry_at = account.inventory_entry_at if account else None
        classification = classification_for_order_type(order.order_type) or {}
        business_operator = _form_responsible_label(order.form_extra, inventory_operator_names, None)
        payloads.append({
            "id": order.id,
            "order_no": order.order_no,
            "order_type": order.order_type,
            "business_mode": classification.get("business_mode"),
            "business_type": classification.get("business_type"),
            "value_added_service": classification.get("value_added_service"),
            "trade_date": order.trade_date,
            "profit_rule_id": profit_rules[order.id].id if order.id in profit_rules else None,
            "profit_rule": profit_rules[order.id].rule_type if order.id in profit_rules else None,
            "account_id": order.account_id,
            "status": order.status,
            "owner_id": order.owner_id,
            "note": order.note,
            "extra_values": extra_values,
            "option_label_snapshot": option_snapshot or None,
            "created_at": order.created_at,
            # HS / TH / DG 从库存实体展示安全的业务字段，
            # 不把快照中的 game_password 原样带入列表响应。
            "stock_no": account.stock_no if account else None,
            "account_game_type": (account.game_type if account else None) or snapshot.get("game_type"),
            "account_game_type_label": snapshot.get("game_type_label") if not account or not account.game_type or account.game_type == snapshot.get("game_type") else None,
            "account_game_account": (account.game_account if account else None) or snapshot.get("game_account"),
            "account_channel_region": (account.channel_region if account else None) or snapshot.get("channel_region"),
            "account_channel_region_label": snapshot.get("channel_region_label") if not account or not account.channel_region or account.channel_region == snapshot.get("channel_region") else None,
            "account_business_mode": account.business_mode if account else None,
            "account_status": account.status if account else None,
            "customers": customers_by_order.get(order.id, []),
            "counterparties": counterparties_by_order.get(order.id, []),
            "supplier_linked": order.id in supplier_names if order.order_type == "TH" else None,
            "supplier_name": supplier_names.get(order.id) if order.order_type == "TH" else None,
            "party_name": party[0] if party else None,
            "party_type": party[5] if party else None,
            "party_role": party[1] if party else None,
            "party_source": party[2] if party else None,
            "party_source_label": (
                (order.option_label_snapshot or {}).get(f"party_source:{party[5]}:{party[6]}")
                or source_labels.get(("CUSTOMER_SOURCE" if party[5] == "customer" else "SUPPLIER_SOURCE", party[2]), party[2])
            ) if party and party[2] else None,
            "party_created_by": party[3] if party else None,
            "party_created_at": party[4] if party else None,
            "inventory_entry_at": inventory_entry_at,
            "business_operator": business_operator,
            "inventory_operator": business_operator if account else None,
            "sale_at": sale_at,
            "outbound_at": outbound_times.get(order.id),
            "sale_operator": sale_operator,
            "operation_operator": operation_operator,
            "in_hand_time": _elapsed_label(inventory_entry_at, sale_at),
            "sale_amount": amounts.sale_amount,
            "cost_amount": None if order.id in restricted else amounts.cost_amount,
            # 台账利润与利润分配、报表共用现金流口径：所有收入 − 所有支出，
            # 收入含返点，支出含非现金回收成本；不能用 SELL/BUY/COST 事件推导。
            "profit_base": None if order.id in restricted else amounts.profit_base,
            "system_offsale_profit_date": recognition_dates.get(order.id) if order.status == "CANCELLED" else None,
            "consignment_profit_recognition_date": recognition_dates.get(order.id),
            "last_event_type": latest.event_type if latest else None,
            "last_event_amount": latest.amount if latest and order.id not in restricted else None,
            "last_event_on": latest.occurred_on if latest else None,
            "installment_principal": installment.principal if installment else None,
            "installment_paid": installment.paid_amount if installment else None,
            "installment_periods": installment.periods if installment else None,
            "installment_status": installment.status if installment else None,
            "installment_cancel_block_reason": installment_cancel_block_reason(
                order.status, installment.status if installment else None, installment.inst_no if installment else None,
            ),
            "installment_display_status": installment_display_status(
                installment.status, is_overdue=installment.is_overdue,
            ) if installment else None,
            "allocation_status": allocation_status,
            "profit_allocation_allowed": block_reason is None,
            "profit_allocation_block_reason": block_reason,
        })
    return payloads
