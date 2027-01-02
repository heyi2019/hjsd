"""押金及其资金动作的响应装配。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import CashflowSourceType
from app.domain.foundation import BusinessOperationOperator
from app.domain.parties import Counterparty, Customer
from app.core.security import PERM_ORDER_READ, CurrentUser
from app.domain.trade_models.order import Order
from app.shared.scope import order_scope_filter, owner_scope_filter
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.finance.deposits.deposit_schemas import DepositActionOut, DepositOut
from app.shared.operation_operators import list_operation_operators
from app.shared.user_identity import actor_display_names


def deposit_order_numbers(db: Session, items: list[Deposit], user: CurrentUser) -> dict[int, str]:
    ids = {item.source_order_id for item in items if item.source_order_id is not None}
    if not ids or not user.has(PERM_ORDER_READ):
        return {}
    stmt = select(Order.id, Order.order_no).where(Order.id.in_(ids))
    scope = order_scope_filter(user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    return dict(db.execute(stmt).all())


def _deposit_counterparty_labels(db: Session, items: list[Deposit]) -> dict[int, tuple[str, str]]:
    ids = {item.counterparty_id for item in items if item.counterparty_id is not None}
    if not ids:
        return {}
    rows = db.execute(select(Counterparty.id, Counterparty.counterparty_no, Counterparty.display_name)
                      .where(Counterparty.id.in_(ids)))
    return {key: (number, name) for key, number, name in rows}


def _deposit_customer_numbers(db: Session, items: list[Deposit], user: CurrentUser | None) -> dict[int, tuple[str, str]]:
    ids = {item.customer_id for item in items if item.customer_id is not None}
    return _visible_deposit_customers(db, ids, user)


def _visible_deposit_customers(db: Session, ids: set[int], user: CurrentUser | None) -> dict[int, tuple[str, str]]:
    if not ids:
        return {}
    stmt = select(Customer.id, Customer.customer_no, Customer.display_name).where(Customer.id.in_(ids))
    scope = owner_scope_filter(Customer.owner_id, user, db) if user is not None else None
    if scope is not None:
        stmt = stmt.where(scope)
    return {customer_id: (number, name) for customer_id, number, name in db.execute(stmt).all()}


def _deposit_replay_out(data: dict, db: Session, user: CurrentUser) -> DepositOut:
    response = DepositOut.model_validate(data)
    if response.customer_id is not None and not _visible_deposit_customers(db, {response.customer_id}, user):
        return response.model_copy(update={"customer_no": None, "customer_name": None})
    return response


def _deposit_histories_and_creators(
    db: Session, items: list[Deposit],
) -> tuple[dict[str, list[DepositActionOut]], dict[str, str]]:
    if not items:
        return {}, {}
    rows = db.scalars(select(Cashflow).where(
        Cashflow.source_type == CashflowSourceType.DEPOSIT.value,
        Cashflow.source_id.in_([str(item.id) for item in items]),
    ).order_by(Cashflow.id)).all()
    histories: dict[str, list[DepositActionOut]] = {}
    names = [item.created_by for item in items if item.created_by]
    names.extend(flow.created_by for flow in rows if flow.created_by)
    creators = actor_display_names(db, names)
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
            form_extra=flow.form_extra if action == "RETURN" else None,
            amount=flow.amount, operator_user_ids=flow.operator_user_ids or [], operator=creators.get(flow.created_by, flow.created_by),
        ))
    return histories, creators


def _deposit_out(
    item: Deposit, db: Session, *,
    operation_operators: list[BusinessOperationOperator] | None = None,
    action_history: list[DepositActionOut] | None = None,
    creator_names: dict[str, str] | None = None,
    counterparty_labels: dict[int, tuple[str, str]] | None = None,
    customer_numbers: dict[int, tuple[str, str]] | None = None,
    user: CurrentUser | None = None,
) -> DepositOut:
    if operation_operators is None:
        operation_operators = list_operation_operators(
            db, entity_type="deposit", entity_id=item.id
        )
    if action_history is None:
        histories, creators = _deposit_histories_and_creators(db, [item])
        action_history = histories.get(str(item.id), [])
        if creator_names is None:
            creator_names = creators
    if creator_names is None:
        creator_names = actor_display_names(db, [item.created_by] if item.created_by else [])
    if counterparty_labels is None:
        counterparty_labels = _deposit_counterparty_labels(db, [item])
    if customer_numbers is None:
        customer_numbers = _deposit_customer_numbers(db, [item], user)
    return DepositOut.model_validate(
        {
            **vars(item),
            "counterparty_no": counterparty_labels[item.counterparty_id][0] if item.counterparty_id in counterparty_labels else None,
            "counterparty_name": counterparty_labels[item.counterparty_id][1] if item.counterparty_id in counterparty_labels else None,
            "customer_no": customer_numbers[item.customer_id][0] if item.customer_id in customer_numbers else None,
            "customer_name": customer_numbers[item.customer_id][1] if item.customer_id in customer_numbers else None,
            "created_at": item.created_at,
            "operator": creator_names.get(item.created_by, item.created_by),
            "operation_operators": operation_operators,
            "action_history": action_history,
        }
    )


