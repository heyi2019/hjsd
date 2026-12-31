"""组装合约、期次及操作记录的接口响应。"""
from __future__ import annotations

from collections.abc import Sequence
from datetime import date

from sqlalchemy import Integer, Row, any_, cast, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.business.installments import action_availability as actions
from app.business.installments.schemas.outputs import DispositionOut, InstallmentOut, OperationOperatorOut, ScheduleOut
from app.business.installments.queries.details import list_installment_details
from app.business.installments.queries.order_context import installment_order_context
from app.business.shared.installments.revision import installment_revision
from app.core.security import CurrentUser
from app.domain.foundation import AuditLog, BusinessOperationOperator
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.domain.trade_models.account import Account
from app.shared.operation_operators import list_operation_operators_bulk
from app.shared.orders.installment_amounts import period_unpaid, total_receivable
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES, period_is_overdue
from app.shared.user_identity import actor_display_names

from app.business.shared.installments.operation_keys import payment_key
from ..queries.operation_details import load_operation_audits, populate_operation_details
from ..queries.operation_history import AUDIT_ONLY


def schedule_output(row: InstallmentSchedule | Row, contract_status: str, *, as_of: date | None = None, for_export: bool = False) -> ScheduleOut:
    display_status = row.status
    if contract_status in FOLLOWUP_STATUSES:
        if period_is_overdue(row, as_of or date.today()):
            display_status = "OVERDUE"
        elif row.status == "OVERDUE":
            if not period_unpaid(row):
                display_status = "PAID" if row.received_amount else "WAIVED"
            else:
                display_status = "PARTIAL" if row.received_amount else "PENDING"
    return ScheduleOut.model_validate({
        "display_status": display_status,
        **(row._mapping if isinstance(row, Row) else row.__dict__),
        "available_actions": [] if for_export else actions.available_schedule_actions(row, contract_status),
    })


def _operation_outputs(rows: Sequence[BusinessOperationOperator], schedules: Sequence[ScheduleOut]) -> list[OperationOperatorOut]:
    result = []
    historical_periods = None
    for row in rows:
        key = payment_key(row.operation_key)
        period_no = key.period_no
        if key.schedule_id is not None:
            # 老版 PAY:<期次主键> 只从本合约反查；新合约无需建立索引。
            if historical_periods is None:
                historical_periods = {plan.id: plan.period_no for plan in schedules}
            period_no = historical_periods.get(key.schedule_id)
        result.append(OperationOperatorOut.model_validate({
            **row.__dict__, "period_no": period_no, "flow_no": key.flow_no,
            "historical_summary": key.schedule_id is not None,
        }))
    return result


def installment_outputs(
    db: Session,
    items: Sequence[Installment],
    *,
    user: CurrentUser | None = None,
    audits: dict[str, list[AuditLog]] | None = None,
    related: dict[int, tuple[Order, Account | None]] | None = None,
    for_export: bool = False,
    as_of: date | None = None,
) -> list[InstallmentOut]:
    if not items:
        return []
    actors = {item.created_by for item in items if item.created_by}
    if audits is not None:
        actors.update(log.actor for logs in audits.values() for log in logs
                      if log.action in AUDIT_ONLY or log.action == "INSTALLMENT_EARLY_SETTLE")
    names = actor_display_names(db, list(actors))
    accounts = None
    if related is None:
        order_ids = list({item.order_id for item in items})
        orders = list(db.scalars(select(Order).where(Order.id == any_(cast(order_ids, ARRAY(Integer))))))
    else:
        orders = [order for order, _ in related.values()]
        accounts = {account.id: account for _, account in related.values() if account is not None}
    order_context = installment_order_context(db, orders, items, accounts=accounts, user=user, audits=audits)
    today = as_of or date.today()
    item_ids = [item.id for item in items]
    schedule_rows, dispositions_by_installment = list_installment_details(db, item_ids)
    operator_rows_by_installment = list_operation_operators_bulk(
        db,
        entity_type="installment",
        entity_ids=[item.inst_no for item in items],
    )
    outputs = []
    for item in items:
        schedules = [schedule_output(row, item.status, as_of=today, for_export=for_export) for row in schedule_rows.get(item.id, ())]
        context = order_context[item.id]
        output = InstallmentOut.model_validate({
            **item.__dict__,
            "revision": None if for_export else installment_revision(item, schedules, order_context=context),
            "operator": names.get(item.created_by, item.created_by),
            "order": context,
            "schedules": schedules,
            "dispositions": [DispositionOut.model_validate(row) for row in dispositions_by_installment.get(item.id, [])],
            "operation_operators": _operation_outputs(operator_rows_by_installment.get(item.inst_no, []), schedules),
        })
        summary = output.schedule_summary
        output.first_due_on = summary.first_due_on
        output.overdue_remaining = summary.overdue_remaining
        output.is_overdue = summary.overdue_remaining is not None
        if output.is_overdue and summary.next_payment:
            output.overdue_days = (today - summary.next_payment.due_on).days
        if not for_export:
            output.available_actions = actions.available_installment_actions(
                "OVERDUE" if output.is_overdue and item.status != "DEFAULTED" else item.status,
                [row.action for row in output.dispositions],
                has_overdue_period=output.is_overdue,
                fully_collected=item.paid_amount >= total_receivable(item),
            )
        outputs.append(output)
    if audits is not None and user is not None:
        populate_operation_details(db, outputs, user, audits=audits, names=names)
    return outputs


def installment_details(db: Session, items: Sequence[Installment], user: CurrentUser, *,
                        audits: dict[str, list[AuditLog]] | None = None,
                        related: dict[int, tuple[Order, Account | None]] | None = None,
                        for_export: bool = False, as_of: date | None = None) -> list[InstallmentOut]:
    if items and audits is None:
        audits = load_operation_audits(db, [item.inst_no for item in items], user)
    return installment_outputs(db, items, user=user, audits=audits, related=related, for_export=for_export, as_of=as_of)


def installment_output(db: Session, item: Installment, user: CurrentUser, *,
                      audits: dict[str, list[AuditLog]] | None = None) -> InstallmentOut:
    db.flush()
    return installment_details(db, [item], user, audits=audits)[0]
