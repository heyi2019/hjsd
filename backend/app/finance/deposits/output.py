"""押金及其资金动作的响应装配。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import CashflowSourceType
from app.domain.foundation import BusinessOperationOperator
from app.domain.parties import Counterparty
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.finance.deposit_schemas import DepositActionOut, DepositOut
from app.shared.operation_operators import list_operation_operators
from app.shared.user_identity import actor_display_names


def _deposit_counterparty_numbers(db: Session, items: list[Deposit]) -> dict[int, str]:
    ids = {item.counterparty_id for item in items if item.counterparty_id is not None}
    if not ids:
        return {}
    return dict(db.execute(
        select(Counterparty.id, Counterparty.counterparty_no).where(Counterparty.id.in_(ids))
    ).all())


def _deposit_action_histories(db: Session, deposit_ids: list[int]) -> dict[str, list[DepositActionOut]]:
    if not deposit_ids:
        return {}
    rows = db.scalars(select(Cashflow).where(
        Cashflow.source_type == CashflowSourceType.DEPOSIT.value,
        Cashflow.source_id.in_([str(deposit_id) for deposit_id in deposit_ids]),
    ).order_by(Cashflow.id)).all()
    histories: dict[str, list[DepositActionOut]] = {}
    creators = actor_display_names(db, [flow.created_by for flow in rows if flow.created_by])
    for flow in rows:
        if flow.direction == "OUT":
            action = "HOLD" if flow.category == "DEPOSIT_HOLD" else "LOSS"
        elif flow.direction == "IN":
            action = {"DEPOSIT_RELEASE": "RETURN", "DEPOSIT_CANCEL": "CANCEL"}.get(flow.category)
        else:
            continue
        if action is None:
            continue
        histories.setdefault(flow.source_id, []).append(DepositActionOut(
            flow_no=flow.flow_no, action=action, occurred_on=flow.occurred_on,
            amount=flow.amount, operator_user_ids=flow.operator_user_ids or [], operator=creators.get(flow.created_by, flow.created_by),
        ))
    return histories


def _deposit_out(
    item: Deposit, db: Session, *,
    operation_operators: list[BusinessOperationOperator] | None = None,
    action_history: list[DepositActionOut] | None = None,
    creator_names: dict[str, str] | None = None,
    counterparty_numbers: dict[int, str] | None = None,
) -> DepositOut:
    if operation_operators is None:
        operation_operators = list_operation_operators(
            db, entity_type="deposit", entity_id=item.id
        )
    if action_history is None:
        action_history = _deposit_action_histories(db, [item.id]).get(str(item.id), [])
    if creator_names is None:
        creator_names = actor_display_names(db, [item.created_by] if item.created_by else [])
    if counterparty_numbers is None:
        counterparty_numbers = _deposit_counterparty_numbers(db, [item])
    return DepositOut.model_validate(
        {
            **vars(item),
            "counterparty_no": counterparty_numbers.get(item.counterparty_id) if item.counterparty_id is not None else None,
            "created_at": item.created_at,
            "operator": creator_names.get(item.created_by, item.created_by),
            "operation_operators": operation_operators,
            "action_history": action_history,
        }
    )


