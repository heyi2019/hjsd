"""组装合约、期次及操作记录的接口响应。"""
from __future__ import annotations

from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import Integer, any_, cast, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.business.installments import action_availability as actions
from app.business.installments.output_schema import DispositionOut, InstallmentOut, OperationOperatorOut, ScheduleOut
from app.business.installments.queries.details import last_payment_pools, list_installment_details
from app.business.installments.queries.order_context import installment_order_context
from app.business.shared.installment_revision import installment_revision
from app.core.security import CurrentUser
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.operation_operators import list_operation_operators_bulk
from app.shared.orders.installment_amounts import total_receivable
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES, overdue_contract_condition, period_is_overdue
from app.shared.user_identity import actor_display_names

from .operation_details import populate_operation_details


def schedule_output(row: InstallmentSchedule, contract_status: str, *, as_of: date | None = None) -> ScheduleOut:
    display_status = row.status
    if contract_status in FOLLOWUP_STATUSES:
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


def installment_outputs(
    db: Session,
    items: Sequence[Installment],
    *,
    include_details: bool = False,
    user: CurrentUser | None = None,
) -> list[InstallmentOut]:
    if not items:
        return []
    creators = actor_display_names(db, [item.created_by for item in items if item.created_by])
    order_ids = {item.order_id for item in items}
    orders = {
        order.id: order
        for order in db.scalars(select(Order).where(Order.id == any_(cast(list(order_ids), ARRAY(Integer))))).all()
    }
    order_context = installment_order_context(db, list(orders.values()), items, user=user)
    today = date.today()
    item_ids = [item.id for item in items]
    schedules: dict[int, list[ScheduleOut]] = {}
    dispositions_by_installment: dict[int, list] = {}
    overdue_periods: dict[int, list[ScheduleOut]] = {}
    if include_details:
        schedule_rows, dispositions_by_installment = list_installment_details(db, item_ids)
        schedules = {
            item.id: [schedule_output(row, item.status, as_of=today) for row in schedule_rows.get(item.id, ())]
            for item in items
        }
        for item in items:
            if item.status in FOLLOWUP_STATUSES:
                late = [row for row in schedules[item.id] if row.display_status == "OVERDUE"]
                if late:
                    overdue_periods[item.id] = late
        overdue_ids = set(overdue_periods)
    else:
        overdue_ids = set(db.scalars(select(Installment.id).where(
            Installment.id.in_(item_ids), overdue_contract_condition(today, include_defaulted=True),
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
            # 旧合约延期后可能只更新了期次表。
            "first_due_on": next((row.due_on for row in schedules.get(item.id, ()) if row.period_no == 1),
                                 item.first_due_on),
            "revision": installment_revision(item, schedules.get(item.id, []), order_context=order_context[item.id]),
            "operator": creators.get(item.created_by, item.created_by),
            "is_overdue": item.id in overdue_ids,
            "overdue_days": (
                (today - min(row.due_on for row in overdue_periods[item.id])).days
                if item.id in overdue_periods else None
            ),
            "overdue_remaining": (
                sum((row.remaining_amount for row in overdue_periods[item.id]), Decimal("0.00"))
                if item.id in overdue_periods else None
            ),
            "order": order_context[item.id],
            "schedules": schedules.get(item.id, []),
            "dispositions": [DispositionOut.model_validate(row) for row in dispositions_by_installment.get(item.id, [])],
            "operation_operators": [
                _operation_output(row, item.id, historical_periods)
                for row in operator_rows_by_installment.get(item.inst_no, [])
            ],
            "available_actions": actions.available_installment_actions(
                "OVERDUE" if item.id in overdue_ids and item.status != "DEFAULTED" else item.status,
                [row.action for row in dispositions_by_installment.get(item.id, [])],
                has_overdue_period=item.id in overdue_ids,
                fully_collected=item.paid_amount >= total_receivable(item),
            ),
        })
        for item in items
    ]


def installment_details(db: Session, items: Sequence[Installment], user: CurrentUser) -> list[InstallmentOut]:
    rows = installment_outputs(db, items, include_details=True, user=user)
    populate_operation_details(db, rows, user)
    last_pools = last_payment_pools(db, [item.inst_no for item in items])
    for row in rows:
        previous = last_pools.get(row.inst_no)
        if previous is not None and user.can_see_pool(previous):
            row.last_payment_pool_id = previous
    return rows


def installment_output(db: Session, item: Installment, user: CurrentUser) -> InstallmentOut:
    db.flush()
    return installment_details(db, [item], user)[0]
