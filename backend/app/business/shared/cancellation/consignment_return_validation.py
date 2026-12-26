"""代挂售出取消回库后，校验本系统出库所需的交易与资金事实。"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from .refund_basis import commission_receipts
from app.domain.cashflow_attributes import accounting_attribute_for_order_event
from app.domain.enums import (
    AccountStatus,
    AuditAction,
    CONSIGNMENT_ORDER_TYPE,
    CashflowLedgerType,
    CashflowSourceType,
    Direction,
    EventType,
    InstallmentStatus,
    InventoryStatus,
    InventoryType,
    OperationType,
    OrderStatus,
)
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.foundation import AuditLog


def _returned_sale_events(
    events: list[OrderEvent], *, allow_recorded_rebate: bool, receipts: dict[int, Decimal],
) -> list[OrderEvent] | None:
    """每笔售出须已全额退款，或已由系统确认取消售出。"""
    sales = {event.id: event for event in events if event.event_type == EventType.SELL.value}
    if not sales:
        return None
    refunded = {event_id: Decimal("0.00") for event_id in sales}
    finalized: set[int] = set()
    financial_events = []
    for event in events:
        if event.event_type == EventType.SELL.value:
            amount = to_money(event.amount)
            if amount < 0 or (amount == 0 and (event.form_extra or {}).get("historical_sale_amount_missing") is not True):
                return None
            financial_events.append(event)
        elif event.event_type == EventType.CANCEL.value:
            if event.offset_event_id not in sales or to_money(event.amount) < 0:
                return None
            refunded[event.offset_event_id] += to_money(event.amount)
            if (event.form_extra or {}).get("sale_cancel_finalized") is True:
                finalized.add(event.offset_event_id)
            financial_events.append(event)
        elif event.event_type == EventType.OPERATE.value:
            if (event.form_extra or {}).get("operation_type") not in {item.value for item in OperationType}:
                return None
        elif event.event_type == EventType.REBATE.value:
            if not allow_recorded_rebate or event.source_type != "REBATE":
                return None
        elif event.event_type != EventType.DELIVER.value:
            return None
    for event_id, event in sales.items():
        amount = receipts[event_id]
        if amount == 0 and event_id not in finalized:
            return None
        if refunded[event_id] > amount or (refunded[event_id] < amount and event_id not in finalized):
            return None
    return financial_events


def _historical_pool_corrections_match(
    session: Session, sale: OrderEvent, flow_no: str, original_pool: int, current_pool: int, after_id: int,
) -> bool:
    """核对历史导入后逐次同步修改交易事件和流水账户的审计。"""
    if sale.pool_id != current_pool:
        return False
    if original_pool == current_pool:
        return True

    def changes(entity_type: str, entity_id: str) -> list[AuditLog] | None:
        kind = and_(AuditLog.entity_type == entity_type, AuditLog.action == AuditAction.ORDER_UPDATE.value)
        if entity_type == "inventory_cashflow_edit":
            # 流水编辑已切换到统一资金审计。新旧记录按同一条时间线逐笔配对。
            kind = or_(kind, and_(AuditLog.entity_type == "cashflow",
                                  AuditLog.action == AuditAction.CASHFLOW_UPDATE.value,
                                  AuditLog.after_json["entry_source"].as_string() == "ORDER_DETAIL"))
        rows = session.scalars(select(AuditLog).where(
            kind, AuditLog.entity_id == entity_id, AuditLog.id > after_id,
        ).order_by(AuditLog.id)).all()
        result = []
        for row in rows:
            before, after = row.before_json, row.after_json
            if not isinstance(before, dict) or not isinstance(after, dict):
                return None
            if "pool_id" not in before and "pool_id" not in after:
                continue
            if "pool_id" not in before or "pool_id" not in after:
                return None
            if before["pool_id"] != after["pool_id"]:
                result.append(row)
        return result

    event_changes = changes("inventory_event_edit", str(sale.id))
    flow_changes = changes("inventory_cashflow_edit", flow_no)
    if not event_changes or flow_changes is None or len(event_changes) != len(flow_changes):
        return False
    previous = original_pool
    for event_edit, flow_edit in zip(event_changes, flow_changes):
        if (not event_edit.request_id or event_edit.request_id != flow_edit.request_id
                or event_edit.id >= flow_edit.id
                or event_edit.before_json["pool_id"] != previous or flow_edit.before_json["pool_id"] != previous
                or event_edit.after_json["pool_id"] != flow_edit.after_json["pool_id"]
                or type(event_edit.after_json["pool_id"]) is not int):
            return False
        previous = event_edit.after_json["pool_id"]
    return previous == current_pool


def _amount_corrections_match(session: Session, identifier: str, start: Decimal, end: Decimal,
                              after_id: int, *, event: bool = False) -> bool:
    """从原始凭证沿明细更正审计逐笔核对，不接受无审计的金额变化。"""
    if start == end:
        return True
    kind = (and_(AuditLog.entity_type == "inventory_event_edit", AuditLog.action == "ORDER_UPDATE") if event
            else and_(AuditLog.entity_type == "cashflow", AuditLog.action == "CASHFLOW_UPDATE",
                      AuditLog.after_json["entry_source"].as_string() == "ORDER_DETAIL"))
    changes = session.scalars(select(AuditLog).where(
        kind, AuditLog.entity_id == identifier, AuditLog.id > after_id,
    ).order_by(AuditLog.id))
    current = start
    for log in changes:
        before, after = log.before_json or {}, log.after_json or {}
        if not isinstance(before, dict) or not isinstance(after, dict):
            return False
        if "amount" not in before and "amount" not in after:
            continue
        if to_money(before.get("amount")) != current:
            return False
        current = to_money(after.get("amount"))
    return current == end


def _corrected_direct_sale(session: Session, sale: OrderEvent, flows: list[tuple]) -> bool:
    if len(flows) != 1 or flows[0][2] != sale.pool_id:
        return False
    audit = session.scalar(select(AuditLog).where(
        AuditLog.entity_type == "order_event", AuditLog.entity_id == sale.event_no,
        AuditLog.action == AuditAction.EVENT_POST.value,
    ).order_by(AuditLog.id.desc()).limit(1))
    data = audit.after_json if audit else None
    if not isinstance(data, dict) or data.get("flow_no") != flows[0][1]:
        return False
    try:
        initial = to_money(data.get("amount"))
        return (_amount_corrections_match(session, str(sale.id), initial, sale.amount, audit.id, event=True)
                and _amount_corrections_match(session, flows[0][1], initial, flows[0][3], audit.id))
    except (TypeError, ValueError):
        return False


def _zero_commission_successor_matches(
    session: Session, order: Order, following: AuditLog, batch: AuditLog, created: dict,
) -> bool:
    """零佣金不会生成售出流水。下一项必须属于该批的附加收支、返点、下一订单或批次结束。"""
    if following.id == batch.id:
        return True
    details = following.after_json
    if not isinstance(details, dict):
        return False
    if following.entity_type == "order" and following.action == AuditAction.ORDER_CREATE.value:
        return (details.get("imported") is True and following.entity_id != order.order_no
                and session.scalar(select(Order.id).where(
                    Order.order_no == following.entity_id, Order.id.in_(created["orders"]),
                )) is not None)
    if following.entity_type == "cashflow" and following.action == AuditAction.CASHFLOW_CREATE.value:
        cash_ids = created.get("cashflow")
        if (not isinstance(cash_ids, list) or details.get("order_id") != order.id
                or details.get("source_type") != "MANUAL" or details.get("entry_source") != "ORDER_CASHFLOW"):
            return False
        flow_id = session.scalar(select(Cashflow.id).where(
            Cashflow.order_id == order.id, Cashflow.flow_no == following.entity_id,
            Cashflow.source_type == "MANUAL", Cashflow.entry_source == "ORDER_CASHFLOW",
            Cashflow.category == "OTHER",
        ))
        return flow_id is not None and flow_id in cash_ids
    if following.entity_type == "order_event" and following.action == AuditAction.EVENT_POST.value:
        if details.get("order_no") != order.order_no or details.get("event_type") != EventType.REBATE.value:
            return False
        event_id = session.scalar(select(OrderEvent.id).where(
            OrderEvent.order_id == order.id, OrderEvent.event_no == following.entity_id,
            OrderEvent.event_type == EventType.REBATE.value, OrderEvent.source_type == "REBATE",
        ))
        return event_id is not None and event_id in created["order_events"]
    return False


def _historical_profit_only_sale_matches(
    session: Session, order: Order, sale: OrderEvent, flows: list[tuple[int, str, int, Decimal]],
) -> bool:
    """仅在导入批次和原始审计可核对时，承认售出金额与利润收入不同。"""
    audit = session.scalar(select(AuditLog).where(
        AuditLog.entity_type == "order_event", AuditLog.entity_id == sale.event_no,
        AuditLog.action == AuditAction.EVENT_POST.value,
    ).order_by(AuditLog.id.desc()).limit(1))
    details = audit.after_json if audit else None
    if (audit is None or not audit.request_id or not isinstance(details, dict)
            or details.get("order_no") != order.order_no or details.get("event_type") != EventType.SELL.value
            or not details.get("historical_sale_at") or "flow_no" not in details or details["flow_no"] is not None
            or type(details.get("pool_id")) is not int):
        return False
    try:
        if not _amount_corrections_match(session, str(sale.id), to_money(details.get("amount")),
                                         sale.amount, audit.id, event=True):
            return False
    except (TypeError, ValueError):
        return False

    batches = session.scalars(select(AuditLog).where(
        AuditLog.entity_type == "order_import_batch", AuditLog.action == AuditAction.ORDER_IMPORT.value,
        AuditLog.request_id == audit.request_id, AuditLog.id > audit.id,
    ).order_by(AuditLog.id)).all()
    batch = None
    created = None
    for entry in batches:
        metadata = entry.after_json
        rows = metadata.get("created_rows") if isinstance(metadata, dict) else None
        if not isinstance(rows, dict):
            continue
        order_ids, event_ids = rows.get("orders"), rows.get("order_events")
        if isinstance(order_ids, list) and isinstance(event_ids, list) and order.id in order_ids and sale.id in event_ids:
            batch, created = entry, rows
            break
    if batch is None or created is None:
        return False
    # 主表导入在售出审计后立即写入正佣金流水，之后才登记其他收支和返点。
    # 限定同一请求和批次，避免把丢失流水误判为零收入。
    following = session.scalar(select(AuditLog).where(
        AuditLog.request_id == audit.request_id, AuditLog.id > audit.id, AuditLog.id <= batch.id,
    ).order_by(AuditLog.id).limit(1))
    if following is None:
        return False
    if not flows:
        return (sale.pool_id == details["pool_id"]
                and _zero_commission_successor_matches(session, order, following, batch, created))
    if len(flows) != 1 or following.entity_type != "cashflow" or following.action != AuditAction.CASHFLOW_CREATE.value:
        return False
    flow_id, flow_no, pool_id, amount = flows[0]
    cash_ids = created.get("cashflow")
    flow_audit = following.after_json
    if not isinstance(cash_ids, list) or not isinstance(flow_audit, dict):
        return False
    try:
        return (flow_id in cash_ids and flow_no == following.entity_id
                and flow_audit.get("direction") == Direction.IN.value
                and flow_audit.get("pool_id") == details["pool_id"]
                and _amount_corrections_match(session, flow_no, to_money(flow_audit.get("amount")), amount, following.id)
                and _historical_pool_corrections_match(session, sale, flow_no, details["pool_id"], pool_id, following.id))
    except (TypeError, ValueError):
        return False


def _cashflows_match_events(session: Session, order: Order, events: list[OrderEvent]) -> bool:
    """交易事件与其有效资金凭证按方向、金额和核算属性逐笔核对。"""
    expected = {event.event_no: event for event in events}
    totals = {event_no: Decimal("0.00") for event_no in expected}
    event_flows: dict[str, list[tuple[int, str, int, Decimal]]] = {event_no: [] for event_no in expected}
    flows = session.execute(select(
        Cashflow.source_id, Cashflow.id, Cashflow.flow_no, Cashflow.pool_id,
        Cashflow.order_id, Cashflow.ledger_type, Cashflow.direction,
        Cashflow.category, Cashflow.accounting_attribute, Cashflow.amount, Cashflow.deleted_at,
    ).where(
        Cashflow.source_type == CashflowSourceType.ORDER_EVENT.value,
        Cashflow.source_id.in_(expected),
    )).all()
    for source_id, flow_id, flow_no, pool_id, order_id, ledger, direction, category, attribute, amount, deleted_at in flows:
        event = expected[source_id]
        is_sale = event.event_type == EventType.SELL.value
        if (order_id != order.id or ledger != CashflowLedgerType.BUSINESS.value or deleted_at is not None
                or direction != (Direction.IN.value if is_sale else Direction.OUT.value)
                or category != ("SELL" if is_sale else "CANCEL")
                or attribute != accounting_attribute_for_order_event(order.order_type, event.event_type)):
            return False
        totals[source_id] += to_money(amount)
        event_flows[source_id].append((flow_id, flow_no, pool_id, to_money(amount)))
    for event_no, event in expected.items():
        # 缺售价的历史代挂不能仅凭 0 == 0 放行，须核对导入批次及原始佣金凭证。
        sale = event.event_type == EventType.SELL.value
        if totals[event_no] == to_money(event.amount) and (not sale or event.amount > 0):
            continue
        if not sale:
            return False
        if _historical_profit_only_sale_matches(session, order, event, event_flows[event_no]):
            continue
        if event.amount <= 0 or not _corrected_direct_sale(session, event, event_flows[event_no]):
            return False
    return True


def can_offsale_after_returned_sales(
    session: Session, order: Order, events: list[OrderEvent], *, allow_recorded_rebate: bool,
    allow_cancelled_order: bool = False,
) -> bool:
    """仅允许已取消售出、账号已回库且凭证一致的代挂从本系统出库。"""
    allowed_statuses = {OrderStatus.ACTIVE.value}
    if allow_cancelled_order:
        allowed_statuses.add(OrderStatus.CANCELLED.value)
    if order.order_type != CONSIGNMENT_ORDER_TYPE or order.status not in allowed_statuses or order.account_id is None:
        return False
    account = session.scalar(select(Account).where(Account.id == order.account_id).with_for_update())
    if (account is None or account.status != AccountStatus.WAITING.value
            or account.inventory_status != InventoryStatus.IN_STOCK.value
            or account.inventory_type != InventoryType.CONSIGNMENT.value):
        return False
    if session.scalar(select(Installment.id).where(
        Installment.order_id == order.id, Installment.status != InstallmentStatus.CANCELLED.value,
    ).limit(1)) is not None:
        return False
    financial_events = _returned_sale_events(events, allow_recorded_rebate=allow_recorded_rebate,
                                             receipts=commission_receipts(session, events))
    return financial_events is not None and _cashflows_match_events(session, order, financial_events)
