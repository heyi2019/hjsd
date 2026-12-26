"""分期建档事务：登记合约及期次、更新订单和库存、记录操作人和审计。"""
from __future__ import annotations

from datetime import date
from typing import Any

from sqlalchemy import select
from app.shared.orders.order_access import assert_orders_visible
from sqlalchemy.orm import Session

from app.core.money import ZERO
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.domain.enums import (
    AccountStatus, AuditAction, InstallmentContractType, InstallmentStatus, ScheduleStatus,
)
from app.domain.payroll import PayrollOrderLock
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit
from app.shared.business_numbering import installment_no as order_installment_no
from app.shared.orders.installment_amounts import total_receivable
from app.shared.orders.installment_customers import REPAYMENT_ROLES, customer_snapshot, repeated_sale_condition
from app.shared.operation_operators import upsert_operation_operators
from app.shared.orders.order_access import get_order
from app.shared.user_identity import user_id_for_actor

from app.business.shared.recovered_sale import link_recovered_sale
from app.business.shared.installment_sale_dates import validate_installment_sale_dates
from .create_details.plan import build_installment_plan
from .create_details.validation import validate_contract_input, validate_contract_order


def create_installment(
    session: Session,
    *,
    order_id: int,
    contract_type: str,
    principal: Any = 0,
    down_payment: Any = 0,
    service_fee: Any = None,
    periods: int,
    per_period_service_fee: Any = 0,
    per_period: Any = 0,
    first_due_on: date,
    sold_on: date | None = None,
    buyer_id: int | None = None,
    actor: str,
    note: str | None = None,
    schedule: list[dict[str, Any]] | None = None,
    user: CurrentUser | None = None,
    adjust_final_period: bool = False,
    operator_user_ids: list[int] | None = None,
) -> Installment:
    validate_contract_input(contract_type, first_due_on)
    order = get_order(session, order_id, user)
    order = session.execute(
        select(Order).where(Order.id == order.id).with_for_update().execution_options(populate_existing=True)
    ).scalar_one()
    assert_orders_visible(session, [order], user)
    account = validate_contract_order(session, order, contract_type)

    plan = build_installment_plan(
        principal=principal, down_payment=down_payment, service_fee=service_fee,
        periods=periods, per_period_service_fee=per_period_service_fee, per_period=per_period,
        first_due_on=first_due_on, schedule=schedule, adjust_final_period=adjust_final_period,
    )
    installment = Installment(
        inst_no=order_installment_no(session, order_no=order.order_no, order_id=order.id),
        order_id=order.id,
        contract_type=contract_type,
        principal=plan.principal,
        down_payment=plan.down_payment,
        service_fee=plan.service_fee,
        periods=plan.periods,
        per_period_service_fee=plan.per_period_service_fee,
        per_period=plan.per_period,
        final_period_adjustment=plan.final_period_adjustment,
        paid_amount=ZERO,
        waived_amount=ZERO,
        bad_debt_amount=ZERO,
        status=InstallmentStatus.PENDING.value,
        first_due_on=plan.first_due_on,
        note=note,
        created_by=actor,
        updated_by=actor,
    )
    if contract_type == InstallmentContractType.STOCK_SALE.value and total_receivable(installment) <= ZERO:
        raise Validation("分期总应收必须大于 0", details={"field": "principal"})
    session.add(installment)
    session.flush()
    resale = False
    if sold_on is not None:
        contracts = session.scalars(select(Installment).where(
            Installment.order_id == order.id,
        ).order_by(Installment.id)).all()
        validate_installment_sale_dates(session, order.id, contracts, {installment.id: sold_on})
        resale = len(contracts) > 1 or session.scalar(select(repeated_sale_condition(order.id)))
    # 再售沿用已确认分润，办理分期的经办人不替换原销售人员。
    if not resale and contract_type == InstallmentContractType.STOCK_SALE.value and not session.scalar(
        select(PayrollOrderLock.id).where(PayrollOrderLock.order_id == order.id)
    ):
        actor_id = user_id_for_actor(session, actor)
        if actor_id is not None:
            sale_allocations = select(OrderProfitAllocation).where(
                OrderProfitAllocation.order_id == order.id, OrderProfitAllocation.allocation_type == "SELL",
            )
            for allocation in session.scalars(sale_allocations):
                allocation.user_id = actor_id
                allocation.updated_by = actor

    for period_no, due_on, fee_rate, due_amount in plan.dues():
        session.add(InstallmentSchedule(
            installment_id=installment.id,
            period_no=period_no,
            due_on=due_on,
            service_fee_rate=fee_rate,
            due_amount=due_amount,
            received_amount=ZERO,
            waived_amount=ZERO,
            status=ScheduleStatus.PENDING.value,
        ))
    session.flush()
    if account is not None and account.status == AccountStatus.WAITING.value:
        # 分期状态归 installments.status；账号一旦签约即视为已售，库存归属由
        # stock.inventory_status 独立标记为出库。
        account.status = transition(
            ACCOUNT_TRANSITIONS, account.status, "SELL", entity="账号"
        )
        account.updated_by = actor
    order.status = transition(
        ORDER_TRANSITIONS, order.status, "INSTALLMENT", entity="订单"
    )
    link_recovered_sale(
        session,
        order,
        occurred_on=sold_on or order.trade_date,
        actor=actor,
        note=note,
    )

    # 买家角色属于整单，终止后仍保留。再次售出时只能关联本次选择的买家。
    if resale:
        customers = customer_snapshot([(buyer_id, "BUYER")] if buyer_id else [])
    else:
        customers = customer_snapshot(session.execute(select(OrderCustomerRole.customer_id, OrderCustomerRole.role).where(
            OrderCustomerRole.order_id == order.id, OrderCustomerRole.role.in_(REPAYMENT_ROLES),
        )))
    record_audit(
        session,
        action=AuditAction.INSTALLMENT_CREATE,
        entity_type="installment",
        entity_id=installment.inst_no,
        actor=actor,
        after={
            "order_no": order.order_no,
            "contract_type": contract_type,
            **customers,
            "bound_phone": (order.form_extra or {}).get("sell_bound_phone"),
            "bound_phone_owner": (order.form_extra or {}).get("sell_bound_phone_owner"),
            "total_receivable": str(total_receivable(installment)),
        },
    )
    upsert_operation_operators(
        session,
        entity_type="installment",
        entity_id=installment.inst_no,
        operation_key="CREATE",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=installment.created_at,
    )
    return installment


__all__ = ["create_installment"]
