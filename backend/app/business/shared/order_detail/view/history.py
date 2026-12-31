"""把已授权的订单流水和审计补入操作明细，保持原业务事件的编辑关联。"""
from collections.abc import Iterable
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy.orm import Session

from app.core.money import to_money
from app.business.shared.installments.reopen import is_settlement_reopen
from app.core.security import CurrentUser
from app.shared.operator_display import OperatorDisplay
from app.domain.foundation import AuditLog

from .events import DetailEventContext
from .execution_schemas import AccountExecutionOrderOut, ExecutionCashflowOut
from .schemas import DetailExecutionRowOut
from ..timestamps import business_timestamp

_FIELDS = {
    "note": "备注", "game_account": "游戏账号", "camp_account": "营地账号",
    "game_type": "游戏", "has_secondary": "二级密码状态",
    "channel_region": "渠道区服", "account_description": "描述",
    "trade_date": "交易日期", "occurred_at": "发生时间", "created_at": "登记时间",
    "operator": "操作人", "inventory_entry_at": "入库时间",
}
_CONTRACT_ACTIONS = {
    "INSTALLMENT_DEFAULT": "登记违约", "INSTALLMENT_EARLY_SETTLE": "提前结清",
    "INSTALLMENT_RECOVER": "分期回收", "INSTALLMENT_CANCEL": "取消分期",
    "INSTALLMENT_WAIVE": "分期减免", "INSTALLMENT_EXTEND": "分期延期",
}


def _flow_action(flow: ExecutionCashflowOut, losses: set[str]) -> tuple[str, str]:
    if flow.source_type == "DEPOSIT":
        if flow.flow_no in losses:
            return "DEPOSIT", "押金损失"
        return "DEPOSIT", "缴纳押金" if flow.direction == "OUT" else "退回押金"
    if flow.source_type == "INSTALLMENT":
        return "INSTALLMENT", "分期还款" if flow.direction == "IN" else "分期退款"
    if flow.category == "REFUND":
        return "CHANGE", "退款收入" if flow.direction == "IN" else "退款支出"
    return "FINANCE", "新增收入" if flow.direction == "IN" else "新增支出"


def _value(value: object) -> str:
    if value is None or value == "":
        return "空"
    if isinstance(value, bool):
        return "是" if value else "否"
    return str(value)


def _diff(before: dict, after: dict, fields: dict[str, str]) -> str:
    # 只返回允许展示的标量，绝不透传审计 JSON、凭证或密码。
    return "；".join(
        f"{label}：{_value(before[key])} → {_value(after[key])}"
        for key, label in fields.items()
        if key in before and key in after and before[key] != after[key]
        and all(isinstance(value, (str, int, type(None))) for value in (before[key], after[key]))
    )


def history_labels(db: Session, audits: Iterable[AuditLog], include_allocations: bool) -> OperatorDisplay:
    def records():
        for log in audits:
            if log.action in _CONTRACT_ACTIONS or log.action in {
                "ACCOUNT_UPDATE", "ORDER_UPDATE", "ORDER_CANCEL", "CASHFLOW_UPDATE",
            }:
                yield None, log.actor
                if log.entity_type in {"cashflow", "inventory_cashflow_edit"}:
                    for snapshot in (log.before_json, log.after_json):
                        ids = (snapshot or {}).get("operator_user_ids")
                        if isinstance(ids, list) and all(type(uid) is int for uid in ids):
                            yield ids, None
            elif include_allocations and log.action in {"PROFIT_ALLOCATION_SET", "ORDER_PROFIT_CHANGE"}:
                yield None, log.actor
                for data in (log.before_json, log.after_json):
                    for item in (data or {}).get("allocations") or []:
                        if isinstance(item, dict) and isinstance(item.get("user_id"), int):
                            yield [item["user_id"]], None
    return OperatorDisplay.load(db, records())


def _allocation_text(items: list, names: dict[int, str]) -> str:
    # 旧审计只有原始配置。比例行的 amount=0 是占位，不能按今天的利润倒算历史。
    totals: dict[int | None, dict[str, Decimal]] = {}
    unknown = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        uid = item.get("user_id")
        if uid is None and item.get("allocation_type") not in (None, "COMPANY"):
            continue
        parts = totals.setdefault(uid, {})
        try:
            if "resolved_amount" in item:
                amount, rate = to_money(item["resolved_amount"]), Decimal(0)
            else:
                amount = to_money(item.get("amount", "0"))
                rate = to_money(item.get("rate") or 0) if not amount else Decimal(0)
                if not rate and "amount" not in item:
                    raise ValueError
            unit, value = ("%", rate) if rate else ("元", amount)
            parts[unit] = parts.get(unit, Decimal(0)) + value
        except ValueError:
            unknown.add(uid)
    result = []
    for uid, parts in totals.items():
        name = "公司" if uid is None else names.get(uid, f"员工 #{uid}")
        values = [f"{value:.2f}{unit}" for unit, value in parts.items() if value or len(parts) == 1]
        result.append(f"{name}：{'—' if uid in unknown else ' + '.join(values)}")
    return "、".join(result) or "-"


def _snapshots(audits: list[AuditLog], user: CurrentUser):
    """同一请求对同一流水的联动修改只显示一次。没有请求号时保留独立记录。"""
    grouped = {}
    for log in sorted(audits, key=lambda item: item.id):
        if log.entity_type not in {"cashflow", "inventory_cashflow_edit"}:
            yield log, log.before_json or {}, log.after_json or {}
        elif log.action in {"CASHFLOW_UPDATE", "ORDER_UPDATE"}:
            key = (log.request_id or log.id, log.actor, log.entity_id)
            grouped.setdefault(key, []).append(log)
    for group in grouped.values():
        before, after = {}, {}
        for log in group:
            old, new = log.before_json or {}, log.after_json or {}
            if any(data.get("pool_id") and not user.can_see_pool(data["pool_id"]) for data in (old, new)):
                break
            before = {**old, **before}
            after.update(new)
        else:
            yield group[-1], before, after


def _profit_text(data, names):
    text = f"{data.get('profit', '—')}元"
    if data.get("suspended"):
        return text + "（暂停分润）"
    if data.get("needs_adjustment"):
        return text + "（分润待调整）"
    if data.get("allocations"):
        status = "工资已锁定，" if data.get("locked") else ""
        saved_names = {r["user_id"]: r["name"] for r in data.get("shares", []) if r.get("name") and r.get("user_id")}
        names = {**names, **saved_names}
        return f"{text}（{status}{_allocation_text(data['allocations'], names)}）"
    return text


def _share_note(after):
    lines = [f"{r['name']} {r['before']}元 → {r['after']}元（{r['delta']}元）"
             for r in after.get("share_changes", [])]
    return "；合计变动：" + "、".join(lines) if lines else ""


def _changes(audits: list[AuditLog], user: CurrentUser, complete: bool, flows: dict, names: dict[int, str]):
    previous = []
    for log, before, after in _snapshots(audits, user):
        if log.action == "ORDER_CANCEL" and log.entity_type == "order":
            yield log, "CHANGE", "取消订单", log.reason or "-"
        elif log.action == "ORDER_PROFIT_CHANGE" and user.can_view_order_allocation() and complete:
            note = f"{_profit_text(before, names)} → {_profit_text(after, names)}"
            note += _share_note(after)
            yield log, "ALLOCATION", "订单利润变化", f"{note}，{log.reason}" if log.reason else note
        elif log.action == "PROFIT_ALLOCATION_SET" and user.can_view_order_allocation() and complete:
            current = after.get("allocations") or []
            action = "取消分润" if not current else "修改分润" if previous else "设置分润"
            if after.get("change_kind") and "allocations" in before:
                old = before["allocations"]
                action = "规则自动重算" if after["change_kind"] == "RESCALE" else (
                    "取消分润" if not current else "修改分润" if old else "设置分润")
                def describe(items):
                    return "、".join(item["detail"] for item in items) if items else "未分润"
                cause = after.get("cause", "")
                note = f"{cause} {describe(old)} → {describe(current)}".strip() + _share_note(after)
            else:
                note = _allocation_text(current, names)
            yield log, "ALLOCATION", action, note
            previous = current
        elif log.entity_type == "installment" and log.action in _CONTRACT_ACTIONS:
            action = "确认追偿结清" if after.get("action") == "CONFIRM_RECOVERY" else _CONTRACT_ACTIONS[log.action]
            yield log, "INSTALLMENT", action, log.entity_id
        elif log.entity_type in {"cashflow", "inventory_cashflow_edit"} and log.entity_id in flows:
            changes = _diff(before, after, {**_FIELDS, "amount": "金额", "pool_id": "资金账户编号"})
            if before.get("operator_user_ids") != after.get("operator_user_ids"):
                old, new = (data.get("operator_user_ids") or [] for data in (before, after))
                if all(isinstance(ids, list) and all(type(i) is int for i in ids) for ids in (old, new)):
                    labels = OperatorDisplay(names, {})
                    changes = f"{changes}；操作人：{labels.label(old) or '空'} → {labels.label(new) or '空'}".lstrip("；")
            yield log, "FINANCE", "修改收支", f"{log.entity_id} {changes}".strip()
        elif log.action in {"ACCOUNT_UPDATE", "ORDER_UPDATE"} and log.entity_type in {
            "account", "order", "inventory_order_edit"
        }:
            changes = _diff(before, after, _FIELDS)
            if after.get("password_changed") is True:
                action = "修改账号密码"
            elif before.get("game_account") != after.get("game_account"):
                action = "修改账号"
            elif before.get("note") != after.get("note"):
                action = "修改备注"
            elif before != after:
                action = "修改账号资料" if log.entity_type == "account" else "修改订单资料"
            else:
                continue
            yield log, "PROFILE", action, changes or "-"


def _contract_history(audits: list[AuditLog], context: DetailEventContext) -> tuple[dict[int, datetime], set[int]]:
    """优先读取跟随订单改期的业务动作；旧单回退到该条审计自身的业务日。"""
    result = {}
    seen = set()
    reopened = set()
    archived = set()
    for log in sorted(audits, key=lambda row: row.id, reverse=True):
        if is_settlement_reopen(log):
            reopened.add(log.entity_id)
            continue
        if log.entity_type != "installment" or log.action not in _CONTRACT_ACTIONS:
            continue
        after = log.after_json or {}
        action = log.action.removeprefix("INSTALLMENT_")
        if action == "EARLY_SETTLE":
            action = "CONFIRM_RECOVERY" if after.get("action") == "CONFIRM_RECOVERY" else "SETTLE"
        key = (log.entity_id, action)
        stamp = context.contract_times.get((log.entity_id, f"{action}:history:{log.id}"))
        if action in {"SETTLE", "CONFIRM_RECOVERY"} and (stamp or key in seen or log.entity_id in reopened):
            archived.add(log.id)
        if not stamp and key not in seen:
            stamp = context.contract_times.get(key)
        seen.add(key)
        day = after.get("paid_on") or after.get("waived_on") or after.get("occurred_on")
        if stamp:
            result[log.id] = stamp
        elif day:
            result[log.id] = business_timestamp(date.fromisoformat(day), log.occurred_at)
    return result, archived


def append_history(rows: list[DetailExecutionRowOut], order: AccountExecutionOrderOut, user: CurrentUser,
                   audits: list[AuditLog], context: DetailEventContext, complete: bool, labels: OperatorDisplay) -> None:
    def add(key, category, action, at, actor, note, amount=None):
        rows.append(DetailExecutionRowOut(
            key=key, order_id=order.order_id, category=category, action=action, occurred_at=at,
            operator=actor or "-", platform="-", note=note or "-", amount=amount,
        ))

    events = {event.id: event for event in order.events}
    refunds = {}
    for event in order.events:
        if event.event_type == "CANCEL" and event.offset_event_id:
            refunds[event.offset_event_id] = max(refunds.get(event.offset_event_id, 0), event.id)
    for row in rows:
        event = events.get(row.event_id)
        if event and event.event_type == "CANCEL" and event.offset_event_id:
            target = events.get(event.offset_event_id)
            finalized = event.form_extra.get("sale_cancel_finalized") is True
            if target and target.event_type == "SELL" and (
                finalized or (complete and not target.cancellable_amount and refunds[target.id] == event.id)
            ):
                row.action = "退款回库" if event.amount else "取消售出回库"
            elif event.amount:
                row.action = "退款"
            if row.note == "-" and event.reason:
                row.note = event.reason

    rebate_events = {context.rebate_no_by_event_no.get(event.event_no): event for event in order.events
                     if event.event_type == "REBATE"}
    for rebate in order.rebates:
        event = rebate_events.get(rebate.rebate_no)
        add(f"rebate-{rebate.id}", "REBATE", "买号返点" if rebate.rebate_type == "BUY" else "售出返点",
            rebate.collected_at, event.operator if event else "-", event.note if event else None, rebate.amount)

    flows = {flow.flow_no: flow for event in order.events for flow in event.cashflows
             if event.event_type != "REBATE" or user.has("rebate.read")}
    # 提前结清会逐期入账，按同一请求与合约合并。仅使用可见流水的金额。
    payments = {}
    down_payments = set()
    for log in audits:
        if log.action != "INSTALLMENT_PAYMENT" or not log.after_json:
            continue
        number = log.after_json.get("flow_no")
        if log.after_json.get("period_no") == 0:
            down_payments.add(number)
        if log.request_id:
            payments.setdefault((log.entity_id, log.request_id), set()).add(number)
    visible = {flow.flow_no: flow for flow in order.cashflows if flow.source_type == "INSTALLMENT"}
    contract_times, archived = _contract_history(audits, context)
    grouped = set()
    for log in audits:
        if log.action == "INSTALLMENT_EARLY_SETTLE":
            numbers = payments.get((log.entity_id, log.request_id), set())
        elif log.action == "INSTALLMENT_CANCEL":
            numbers = {(log.after_json or {}).get("flow_no")}
        else:
            continue
        if numbers and numbers <= visible.keys() and user.has("installment.read"):
            # 同一次结清中有历史冲销时逐笔展示，不让已冲销金额混入汇总。
            if numbers & context.reversed_installment_flows:
                continue
            grouped.update(numbers)
            action = "提前结清" if log.action == "INSTALLMENT_EARLY_SETTLE" else "取消分期退款"
            if log.id in archived:
                action += "（历史）"
            amount = sum((visible[number].amount for number in numbers), Decimal("0.00"))
            add(f"audit-{log.id}", "INSTALLMENT", action, contract_times.get(log.id, log.occurred_at), labels.label(None, log.actor),
                (log.after_json or {}).get("note") or log.reason or log.entity_id, amount)
    recorded = {row.key for row in rows}
    for flow in order.cashflows:
        if flow.flow_no in flows or flow.source_type in {"REBATE", "REVERSAL"} or flow.category == "REBATE":
            continue
        category, action = _flow_action(flow, context.deposit_loss_flow_nos)
        if category == "DEPOSIT" and not user.has("deposit.read"):
            continue
        if category == "INSTALLMENT" and not user.has("installment.read"):
            continue
        flows[flow.flow_no] = flow
        if flow.flow_no in grouped:
            continue
        if flow.flow_no in down_payments:
            action = "分期首付"
        if flow.flow_no in context.reversed_installment_flows:
            action += "（已冲销）"
        add(f"flow-{flow.flow_no}", category, action, flow.occurred_at, flow.operator, flow.note, flow.amount)
    for log, category, action, note in _changes(audits, user, complete, flows, labels.employees):
        if f"audit-{log.id}" not in recorded:
            if log.id in archived:
                action += "（历史）"
            add(f"audit-{log.id}", category, action, contract_times.get(log.id, log.occurred_at), labels.label(None, log.actor), note)
    rows.sort(key=lambda row: row.occurred_at or datetime.min, reverse=True)
