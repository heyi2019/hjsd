"""分期导出字段白名单、字典翻译与关联订单可见范围。"""
from sqlalchemy import Integer, any_, cast, select
from sqlalchemy.dialects.postgresql import ARRAY

from app.business.shared.installments.operation_keys import operation_action
from app.domain.enums import OrderType
from app.domain.trade_models.order import Order
from app.settings.lists.export_values import extra_field_value_labels, translate_details
from app.shared.games.game_references import game_reference_labels
from app.shared.orders.installment_amounts import display_period
from app.shared.scope import owner_scope_filter
from ..queries.operation_access import without_mirrored_fields


def related_orders(db, outputs, user):
    ids = {row.related_order_id for output in outputs for row in output.dispositions if row.related_order_id is not None}
    if not ids:
        return {}
    stmt = select(Order.id, Order.order_no).where(Order.id == any_(cast(list(ids), ARRAY(Integer))))
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    return dict(db.execute(stmt).all())


def contract_rows(db, outputs, value_labels, status_options):
    # 主表不展开子表，期次、处置和动作仅在各自的导出路径序列化。
    nested = {"order", "schedules", "dispositions", "operation_operators", "available_actions", "next_payment", "revision"}
    rows = [output.model_dump(mode="python", exclude=nested) for output in outputs]
    extra_labels = extra_field_value_labels(value_labels)
    games, _channels = game_reference_labels(db)
    contract_status = {"ACTIVE": "还款中", "PENDING": "还款中", "OVERDUE": "逾期", "SETTLED": "已结清", "DELIVERED": "已交付", "DEFAULTED": "违约", "CLOSED": "已关闭", "CANCELLED": "已取消", **status_options.get("INSTALLMENT_STATUS", {})}
    for row, output in zip(rows, outputs, strict=True):
        order = output.order
        row["periods"] = display_period(output.periods, output.down_payment)
        row["order"] = order.order_no
        row["business"] = {"SELF": "自营", "DISTRIBUTION": "分销"}.get(order.account_business_mode, order.account_business_mode or "-")
        row["order_type"] = {
            OrderType.HS.value: "回收", OrderType.TH.value: "提号", OrderType.DG.value: "代挂",
        }.get(order.order_type, order.order_type)
        row["product"] = " / ".join(filter(None, (games.get(order.account_game_type, order.account_game_type), order.account_game_account))) or "-"
        row["party"] = order.party_name or "-"
        row["receivable"] = row["total_receivable"]
        row["bad_debt"] = output.bad_debt_amount
        row["status"] = ("待确认结清" if output.display_status == "RECOVERY_PENDING"
                         else contract_status.get(output.display_status, output.display_status))
        # 列表列注册表里「剩余」的列 key 是 remaining，而响应字段是 remaining_receivable；
        # 直接读取输出模型的计算字段，保证导出与列表接口使用同一服务端口径。
        row["remaining"] = row["remaining_receivable"]
        row["installment_note"] = row.get("note")
        row["installment_delivered_on"] = row.get("delivered_on")
        row["installment_first_due_on"] = next((term.due_on for term in output.schedules if term.period_no == 0 and output.down_payment > 0), output.first_due_on)
        snapshot = output.form_extra
        extras = {}
        for index, operation in enumerate(output.operation_operators, 1):
            if not operation.form_extra:
                continue
            snapshot = without_mirrored_fields(snapshot, operation.form_extra)
            action = operation_action(operation.operation_key)
            label = {"PAY": "收款", "SETTLE": "提前结清", "CONFIRM_RECOVERY": "确认追偿结清",
                     "WAIVE": "减免", "EXTEND": "延期", "DEFAULT": "登记违约",
                     "RECOVER": "回收", "CANCEL": "终止", "DELIVER": "交付"}.get(action, action)
            suffix = "（已冲销）" if operation.is_reversed else ""
            if operation.historical_action and action in {"SETTLE", "CONFIRM_RECOVERY"}:
                suffix = "（历史）"
            extras[f"{label} {operation.flow_no or index}{suffix}"] = operation.form_extra
        row["installment_form_extra"] = translate_details({**(snapshot or {}), **extras}, extra_labels)
    return rows


SCHEDULE_COLUMNS = [
    ("period_no", "期次", True), ("due_on", "到期日", True), ("due_amount", "应收金额", True),
    ("received_amount", "已收金额", True), ("waived_amount", "减免金额", True), ("status", "状态", True),
    ("remaining_amount", "本期未收", True), ("service_fee_rate", "服务费率", True),
]
DISPOSITION_COLUMNS = [
    ("action", "动作", True), ("occurred_on", "日期", True),
    ("related_order_no", "关联订单号", True), ("note", "备注", True),
]


def schedule_rows(output, statuses):
    for row in output.schedules:
        if row.period_no == 0 and output.down_payment == 0:
            continue
        yield {
            "period_no": display_period(row.period_no, output.down_payment), "due_on": row.due_on, "due_amount": row.due_amount,
            "received_amount": row.received_amount, "waived_amount": row.waived_amount,
            "status": statuses.get(row.display_status, row.display_status),
            "remaining_amount": row.remaining_amount, "service_fee_rate": f"{row.service_fee_rate}%",
        }


def disposition_rows(output, orders):
    for row in output.dispositions:
        yield {
            "action": {"RECOVER": "回收", "RESELL": "出售"}.get(row.action, row.action),
            "occurred_on": row.occurred_on, "related_order_no": orders.get(row.related_order_id),
            "note": row.note,
        }
