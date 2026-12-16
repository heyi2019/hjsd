"""installments.router：分期合约、收款、交付与逾期标记（HS-01-06）。"""
from __future__ import annotations


from collections.abc import Sequence
from datetime import date
from typing import Any

from sqlalchemy import Integer, any_, cast, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.domain.trade_models.installment import Installment, InstallmentSchedule, PendingInstallmentPayment, PendingInstallmentCancellation
from app.domain.trade_models.order import Order
from app.business.installments.output_schema import DispositionOut, InstallmentOut, OperationOperatorOut, ScheduleOut
from app.business.installments import queries as inst_queries
from app.business.installments import action_availability as actions
from app.shared.orders.installment_overdue import COLLECTIBLE_STATUSES, overdue_contract_condition, period_is_overdue
from app.shared.operation_operators import (
    list_operation_operators_bulk,
)
from app.shared.user_identity import actor_display_names


INSTALLMENT_DETAIL_EXPORT_COLUMNS = [
    ("installment_note", "备注", True),
    ("installment_delivered_on", "交付时间", True),
    ("installment_first_due_on", "首期到期日", True),
    ("installment_form_extra", "操作扩展字段", True),
    ("installment_schedule", "期次明细", True),
    ("installment_dispositions", "处置记录", True),
]

def _schedule_output(row: InstallmentSchedule, contract_status: str, *, as_of: date | None = None) -> ScheduleOut:
    display_status = row.status
    if contract_status in COLLECTIBLE_STATUSES:
        if period_is_overdue(row, as_of or date.today()):
            display_status = "OVERDUE"
        elif row.status == "OVERDUE":
            if row.received_amount + row.waived_amount >= row.due_amount:
                display_status = "PAID" if row.received_amount else "WAIVED"
            else:
                display_status = "PARTIAL" if row.received_amount else "PENDING"
    return ScheduleOut.model_validate({
        "display_status": display_status,
        **row.__dict__,
        "available_actions": actions.available_schedule_actions(
            row.status, contract_status, due_amount=row.due_amount,
            received_amount=row.received_amount, waived_amount=row.waived_amount,
        ),
    })


def _operation_output(row: Any, installment_id: int, historical_periods: dict[tuple[int, int], int]) -> OperationOperatorOut:
    parts = row.operation_key.split(":")
    period_no = None
    flow_no = None
    historical_summary = False
    if parts[0] == "PAY" and len(parts) == 3 and parts[1].isdigit():
        period_no, flow_no = int(parts[1]), parts[2]
    elif parts[0] == "PAY" and len(parts) == 2 and parts[1].isdigit():
        period_no = historical_periods.get((installment_id, int(parts[1])))
        historical_summary = True
    return OperationOperatorOut.model_validate({
        **row.__dict__, "period_no": period_no, "flow_no": flow_no,
        "historical_summary": historical_summary,
    })


def _installment_outputs(
    db: Session,
    items: Sequence[Installment],
    *,
    include_details: bool = False,
) -> list[InstallmentOut]:
    if not items:
        return []
    creators = actor_display_names(db, [item.created_by for item in items if item.created_by])
    order_ids = {item.order_id for item in items}
    orders = {
        order.id: order
        for order in db.scalars(select(Order).where(Order.id == any_(cast(list(order_ids), ARRAY(Integer))))).all()
    }
    order_context = inst_queries.installment_order_context(db, list(orders.values()))
    today = date.today()
    item_ids = [item.id for item in items]
    cancellations_by_installment: dict[int, list[dict[str, Any]]] = {}
    for pending in db.scalars(select(PendingInstallmentCancellation).where(PendingInstallmentCancellation.installment_id.in_(item_ids), PendingInstallmentCancellation.completed_result.is_(None), PendingInstallmentCancellation.cancelled.is_(False)).order_by(PendingInstallmentCancellation.id)):
        cancellations_by_installment.setdefault(pending.installment_id, []).append({"id": pending.id, "scope": pending.scope, "cancelled_on": pending.cancelled_on, "refund_amount": pending.refund_amount, "refund_pool_id": pending.refund_pool_id, "form_extra": pending.form_extra})
    pending_by_installment: dict[int, list[dict[str, Any]]] = {}
    pending_rows = db.execute(select(PendingInstallmentPayment, InstallmentSchedule.period_no).outerjoin(
        InstallmentSchedule, InstallmentSchedule.id == PendingInstallmentPayment.schedule_id,
    ).where(PendingInstallmentPayment.installment_id.in_(item_ids), PendingInstallmentPayment.pool_id.is_(None), PendingInstallmentPayment.cancelled.is_(False)).order_by(PendingInstallmentPayment.id)).all()
    for pending, period_no in pending_rows:
        pending_by_installment.setdefault(pending.installment_id, []).append({
            "id": pending.id, "amount": pending.amount, "paid_on": pending.paid_on, "period_no": period_no,
            "form_extra": pending.form_extra,
            "scope": pending.scope,
        })
    schedules: dict[int, list[ScheduleOut]] = {}
    dispositions_by_installment: dict[int, list] = {}
    if include_details:
        schedule_rows, dispositions_by_installment = inst_queries.list_installment_export_details(db, item_ids)
        schedules = {
            item.id: [_schedule_output(row, item.status, as_of=today) for row in schedule_rows.get(item.id, ())]
            for item in items
        }
        overdue_ids = {
            item.id for item in items if item.status in COLLECTIBLE_STATUSES
            and any(row.display_status == "OVERDUE" for row in schedules[item.id])
        }
    else:
        overdue_ids = set(db.scalars(select(Installment.id).where(
            Installment.id.in_(item_ids), overdue_contract_condition(today),
        )))
    operator_rows_by_installment = list_operation_operators_bulk(
        db,
        entity_type="installment",
        entity_ids=[item.inst_no for item in items],
    )
    historical_schedule_ids = {
        int(parts[1])
        for rows in operator_rows_by_installment.values()
        for row in rows
        if len(parts := row.operation_key.split(":")) == 2 and parts[0] == "PAY" and parts[1].isdigit()
    }
    historical_periods = {
        (installment_id, schedule_id): period_no
        for installment_id, schedule_id, period_no in db.execute(
            select(InstallmentSchedule.installment_id, InstallmentSchedule.id, InstallmentSchedule.period_no)
            .where(InstallmentSchedule.id == any_(cast(list(historical_schedule_ids), ARRAY(Integer))))
        ).all()
    } if historical_schedule_ids else {}
    return [
        InstallmentOut.model_validate({
            **item.__dict__,
            "operator": creators.get(item.created_by, item.created_by),
            "is_overdue": item.id in overdue_ids,
            "pending_payments": pending_by_installment.get(item.id, []),
            "pending_cancellations": cancellations_by_installment.get(item.id, []),
            "order": order_context[item.order_id],
            "schedules": schedules.get(item.id, []),
            "dispositions": [DispositionOut.model_validate(row) for row in dispositions_by_installment.get(item.id, [])],
            "operation_operators": [
                _operation_output(row, item.id, historical_periods)
                for row in operator_rows_by_installment.get(item.inst_no, [])
            ],
            "available_actions": actions.available_installment_actions(
                "OVERDUE" if item.id in overdue_ids else item.status,
                [row.action for row in dispositions_by_installment.get(item.id, [])],
            ),
        })
        for item in items
    ]

def _installment_output(db: Session, item: Installment) -> InstallmentOut:
    return _installment_outputs(db, [item])[0]
