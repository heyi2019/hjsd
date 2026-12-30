"""business.orders.router_outputs.list_payload：订单列表摘要装配。"""
from __future__ import annotations

from app.core.security import CurrentUser, PERM_INSTALLMENT_READ
from app.business.orders.router_outputs.list_preload import ListBatch, load_list_batch
from app.business.orders.router_outputs.output_labels import _elapsed_label, _form_responsible_label, _selected_operator_label
from app.business.profit_allocation.candidates import operation_operator_ids
from app.shared.orders.order_sale import latest_sale_event
from app.shared.orders.profit_allocation import allocation_block_reason
from app.shared.orders.order_extra_values import merged_order_extra_values
from app.business.shared.cancellation.installment_cancellation import installment_cancel_block_reason
from app.business.shared.order_detail.timestamps import sale_timestamp
from app.settings.field_definitions.classification import classification_for_order_type
from app.shared.orders.installment_overdue import installment_display_status
from sqlalchemy.orm import Session

from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.business.profit_allocation.ledger_status import LedgerAllocations


def _allocation_status(order: Order, batch: ListBatch, installment, block_reason: str | None) -> str | None:
    """按分润阻断原因、已确认集合与起算日期判定展示状态。"""
    if block_reason is not None:
        return None
    if order.id in batch.basis.confirmed:
        return "allocated"
    allocation_day = (batch.basis.sale_dates or {}).get(order.id)
    if not batch.basis.profit_start or not allocation_day or allocation_day >= batch.basis.profit_start:
        return "pending"
    return None


def _operator_labels(order: Order, batch: ListBatch, events: list, sale_event) -> tuple[str | None, str | None]:
    """计算售卖操作人与运营操作人（含交付），优先取表单覆盖值。"""
    sale_operator = (
        _form_responsible_label(order.form_extra, batch.operator_names, None, key="sell_responsible_ids")
        or ((_selected_operator_label(sale_event, batch.operator_names) or None) if sale_event else None)
    )
    # 运营操作人 = 覆盖回写 operation_responsible_ids 优先，否则运营动作 + 交付合并。
    operation_operator = (
        "、".join(
            uid_name
            for uid in operation_operator_ids(events, order.form_extra)
            if (uid_name := batch.operator_names.get(uid))
        ) or None
    )
    return sale_operator, operation_operator


def _order_summary(order: Order, batch: ListBatch, *, show_installment: bool) -> dict:
    """按单行订单装配列表摘要字段。"""
    account = batch.accounts_by_id.get(order.account_id)
    snapshot = order.account_snapshot or {}
    extra_values, option_snapshot = merged_order_extra_values(
        order.form_extra, account.form_extra if account else None,
        snapshot.get("extra_values"), order.option_label_snapshot, has_account=account is not None,
    )
    events = batch.events_by_order.get(order.id, [])
    # 未授权时仍按真实合约判断利润与分润，不能返回合约详情或含编号的取消提示。
    contract = batch.installments.get(order.id)
    installment = contract if show_installment else None
    amounts = batch.amount_summaries[order.id]
    profit_rules = batch.basis.rules
    # 分页已查出最终取消日。持平仍核算，但不能据此开放分润。
    cancellation_day = (batch.basis.sale_dates or {}).get(order.id) if order.status == "CANCELLED" else None
    block_reason = allocation_block_reason(
        order.status, contract.status if contract else None,
        final_with_profit=bool(cancellation_day and batch.basis.profits.get(order.id)),
    )
    latest = events[0] if events else None
    sale_event = latest_sale_event(order.order_type, events)
    sale_at = (
        sale_timestamp(sale_event)
        if sale_event
        else contract.created_at if contract else None
    )
    sale_operator, operation_operator = _operator_labels(order, batch, events, sale_event)
    inventory_entry_at = account.inventory_entry_at if account else None
    classification = classification_for_order_type(order.order_type) or {}
    business_operator = _form_responsible_label(order.form_extra, batch.operator_names, None)
    party = batch.parties.get(order.id)
    return {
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
        "customers": batch.customers_by_order.get(order.id, []),
        "counterparties": batch.counterparties_by_order.get(order.id, []),
        "supplier_linked": order.id in batch.supplier_names if order.order_type == "TH" else None,
        "supplier_name": batch.supplier_names.get(order.id) if order.order_type == "TH" else None,
        "party_name": party[0] if party else None,
        "party_type": party[5] if party else None,
        "party_role": party[1] if party else None,
        "party_source": party[2] if party else None,
        "party_source_label": (
            (order.option_label_snapshot or {}).get(f"party_source:{party[5]}:{party[6]}")
            or batch.source_labels.get(("CUSTOMER_SOURCE" if party[5] == "customer" else "SUPPLIER_SOURCE", party[2]), party[2])
        ) if party and party[2] else None,
        "party_created_by": party[3] if party else None,
        "party_created_at": party[4] if party else None,
        "inventory_entry_at": inventory_entry_at,
        "business_operator": business_operator,
        "inventory_operator": business_operator if account else None,
        "sale_at": sale_at,
        "outbound_at": batch.outbound_times.get(order.id),
        "sale_operator": sale_operator,
        "operation_operator": operation_operator,
        "in_hand_time": _elapsed_label(inventory_entry_at, sale_at),
        "sale_amount": amounts.sale_amount,
        "cost_amount": None if order.id in batch.restricted else amounts.cost_amount,
        # 台账利润与利润分配、报表共用现金流口径：所有收入 − 所有支出，
        # 收入含返点，支出含非现金回收成本；不能用 SELL/BUY/COST 事件推导。
        "profit_base": None if order.id in batch.restricted else amounts.profit_base,
        "cancellation_profit_date": cancellation_day if order.id not in batch.restricted and (
            contract is None or contract.status in {"CANCELLED", "SETTLED", "DELIVERED", "CLOSED"}
        ) else None,
        "system_offsale_profit_date": batch.recognition_dates.get(order.id) if order.status == "CANCELLED" else None,
        "consignment_profit_recognition_date": batch.recognition_dates.get(order.id),
        "last_event_type": latest.event_type if latest else None,
        "last_event_amount": latest.amount if latest and order.id not in batch.restricted else None,
        "last_event_on": latest.occurred_on if latest else None,
        "installment_principal": installment.principal if installment else None,
        "installment_paid": installment.paid_amount if installment else None,
        "installment_periods": installment.periods if installment else None,
        "installment_status": installment.status if installment else None,
        "installment_cancel_block_reason": installment_cancel_block_reason(
            order.status, installment.status if installment else None, installment.inst_no if installment else None,
        ),
        "installment_display_status": installment_display_status(
            installment, is_overdue=installment.is_overdue,
        ) if installment else None,
        "allocation_status": _allocation_status(order, batch, installment, block_reason),
        "profit_allocation_allowed": block_reason is None,
        "profit_allocation_block_reason": block_reason,
    }


def order_list_payload(
    db: Session, orders: list[Order], *, accounts: list[Account] | None = None,
    allocations: LedgerAllocations | None = None, user: CurrentUser | None = None,
) -> list[dict]:
    """组装工作台摘要，避免列表页为每一行再请求详情。"""
    if not orders:
        return []
    batch = load_list_batch(db, orders, accounts=accounts, allocations=allocations, user=user)
    return order_rows_from_batch(orders, batch, user)


def order_rows_from_batch(orders: list[Order], batch: ListBatch, user: CurrentUser | None) -> list[dict]:
    """库存台账可将同一次加载的人员姓名同时用于账号和订单。"""
    show_installment = user is None or user.has(PERM_INSTALLMENT_READ)
    return [_order_summary(order, batch, show_installment=show_installment) for order in orders]
