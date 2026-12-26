"""installments.router：分期合约的可见范围、回执与版本校验（HS-01-06）。"""
from __future__ import annotations


from collections.abc import Sequence
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import Integer, any_, cast, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.business.installments._shared import get_installment
from app.business.installments.operation_schema import DeliverIn
from app.core.errors import Conflict, ErrorCode
from app.core.write_revision import check_revision
from app.core.security import CurrentUser
from app.business.shared.installment_revision import installment_revision
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.domain.parties import Customer
from app.business.installments.output_schema import DispositionOut, InstallmentOut, OperationOperatorOut, ScheduleOut
from app.business.installments import queries as inst_queries
from app.business.installments import action_availability as actions
from app.shared.orders.installment_amounts import total_receivable
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES, overdue_contract_condition, period_is_overdue
from app.shared.operation_operators import (
    list_operation_operators_bulk,
)
from app.shared.user_identity import actor_display_names

from .operation_details import populate_operation_details
from .operation_access import filter_replayed_settlements, without_mirrored_fields


def check_installment_revision(
    db: Session, installment_id: int, user: CurrentUser, expected: str | None,
    *, from_order: bool = False, delivery: DeliverIn | None = None,
) -> None:
    if expected is None and delivery is None:
        return
    item = get_installment(db, installment_id, user, for_update=True)
    context = None
    if not from_order and item.status == "SETTLED":
        order = db.get_one(Order, item.order_id)
        if order.account_id is not None:
            # 手机号可能取自库存，锁定后再按列表相同口径读取。
            db.get(Account, order.account_id, with_for_update=True, populate_existing=True)
        context = inst_queries.installment_order_context(db, [order], [item], user=user)[item.id]
    if expected is None:
        # 旧客户端可首次补录或原样提交，改写已有换绑资料需要刷新后确认。
        if context and delivery is not None:
            for key in ("bound_phone", "bound_phone_owner"):
                value = (getattr(delivery, key) or "").strip()
                if value and context[key] and value != context[key]:
                    raise Conflict("换绑资料与当前记录不一致，请刷新后重新核对。", code=ErrorCode.VERSION_CONFLICT)
        return
    rows = [] if from_order else db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == installment_id,
    ).execution_options(populate_existing=True)).all()
    check_revision(expected, installment_revision(item, rows, order_context=context),
                   "分期合约或换绑资料" if context else "分期合约或收款计划")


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


def _installment_outputs(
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
    order_context = inst_queries.installment_order_context(db, list(orders.values()), items, user=user)
    today = date.today()
    item_ids = [item.id for item in items]
    schedules: dict[int, list[ScheduleOut]] = {}
    dispositions_by_installment: dict[int, list] = {}
    overdue_periods: dict[int, list[ScheduleOut]] = {}
    if include_details:
        schedule_rows, dispositions_by_installment = inst_queries.list_installment_export_details(db, item_ids)
        schedules = {
            item.id: [_schedule_output(row, item.status, as_of=today) for row in schedule_rows.get(item.id, ())]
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
    rows = _installment_outputs(db, items, include_details=True, user=user)
    populate_operation_details(db, rows, user)
    last_pools = inst_queries.last_payment_pools(db, [item.inst_no for item in items])
    for row in rows:
        previous = last_pools.get(row.inst_no)
        if previous is not None and user.can_see_pool(previous):
            row.last_payment_pool_id = previous
    return rows


def _installment_output(db: Session, item: Installment, user: CurrentUser) -> InstallmentOut:
    db.flush()
    return installment_details(db, [item], user)[0]


def visible_replay(db: Session, item: InstallmentOut, user: CurrentUser) -> InstallmentOut:
    """保留幂等快照，并按当前档案及资金账户权限过滤客户和逐笔动作。"""
    if item.order and (item.order.party_customers or item.order.party_name):
        scope = inst_queries.visible_customer_condition(db, user)
        if scope is not None:
            ids = [party.id for party in item.order.party_customers]
            visible = set(db.scalars(select(Customer.id).where(Customer.id.in_(ids), scope))) if ids else set()
            item.order.party_customers = [party for party in item.order.party_customers if party.id in visible]
            item.order.party_name = "、".join(party.name for party in item.order.party_customers) or None
    if item.last_payment_pool_id is not None and not user.can_see_pool(item.last_payment_pool_id):
        item.last_payment_pool_id = None
    numbers = {op.flow_no for op in item.operation_operators if op.flow_no}
    pools = dict(db.execute(select(Cashflow.flow_no, Cashflow.pool_id).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == item.inst_no,
        Cashflow.order_id == item.order_id, Cashflow.deleted_at.is_(None), Cashflow.flow_no.in_(numbers),
    )).all()) if numbers else {}
    filter_replayed_settlements(db, item, user, pools)
    allowed = {number for number, pool_id in pools.items() if user.can_see_pool(pool_id)}
    for op in item.operation_operators:
        if op.flow_no and op.flow_no not in allowed:
            item.form_extra = without_mirrored_fields(item.form_extra, op.form_extra)
    item.operation_operators = [op for op in item.operation_operators if not op.flow_no or op.flow_no in allowed]
    return item
