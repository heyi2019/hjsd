"""API-01 请求模型字段契约：未知字段必须显式拒绝，不再静默兼容旧结构。"""
from __future__ import annotations

from datetime import date

import pytest
from pydantic import BaseModel, ValidationError

from app.business.inventory.schemas import AccountProfileUpdate
from app.settings.auth.schemas import LoginRequest, PasswordChange
from app.settings.users.schemas import (
    PasswordResetRequest,
    TeamCreate,
    TeamUpdate,
    UserCreate,
    UserUpdate,
)
from app.finance.deposit_schemas import DepositCreate, DepositLoss, DepositReturn
from app.finance.cashflow_schemas import CashflowCreate, CashflowReverse
from app.finance.reconciliation_schemas import ReconciliationCreate, ReconciliationResolve
from app.finance.transfer_schemas import TransferCreate, TransferRepair
from app.finance.rebate_schemas import RebateCreate
from app.settings.field_definitions.schemas import (
    OrderTypeCreate,
    OrderTypeUpdate,
    PoolCreate,
    PoolStatusUpdate,
    PoolUpdate,
)
from app.business.installments.create_schema import InstallmentCreate, ScheduleCreate
from app.business.installments.operation_schema import DefaultIn, DeliverIn, EarlySettlementIn, PaymentIn, ScheduleExtendIn, ScheduleWaiveIn
from app.business.orders.event_schema import EventCreate
from app.business.shared.order_detail.editing.schemas import ExecutionEditRequest
from app.customers.customer_schemas import CustomerCreate, CustomerStatusUpdate, CustomerUpdate, MergeRequest
from app.customers.counterparty_schemas import CounterpartyCreate, CounterpartyUpdate


@pytest.mark.parametrize(("field", "item", "count"), [
    ("events", {"id": 1, "expected_amount": "0", "amount": "0"}, 101),
    ("new_events", {"operation_type": "DESCRIPTION", "occurred_at": "2026-11-20T10:00:00"}, 21),
    ("cashflows", {"flow_no": "CF0001", "expected": {}}, 101),
    ("orders", {"order_id": 1, "expected": {}}, 21),
    ("parties", {"order_id": 1, "entity_type": "customer", "entity_id": 1, "role": "BUYER"}, 51),
])
def test_execution_edit_does_not_limit_batch_record_count(field, item, count):
    payload = {"events": [], field: [item] * count}
    assert len(getattr(ExecutionEditRequest.model_validate(payload), field)) == count


@pytest.mark.parametrize(
    ("model", "payload"),
    [
        (LoginRequest, {"username": "alice", "password": "password123"}),
        (PasswordChange, {"old_password": "oldpass1", "new_password": "newpass1"}),
        (PasswordResetRequest, {"password": "newpass1"}),
        (
            UserCreate,
            {"username": "alice", "display_name": "Alice", "password": "password123"},
        ),
        (UserUpdate, {}),
        (TeamCreate, {"name": "一组"}),
        (TeamUpdate, {}),
        (ScheduleCreate, {"period_no": 1, "due_on": date(2026, 10, 1)}),
        (
            InstallmentCreate,
            {"order_id": 1, "contract_type": "STOCK_SALE", "periods": 1, "first_due_on": date(2026, 10, 1)},
        ),
        (PaymentIn, {"amount": "1.00", "paid_on": date(2026, 10, 1)}),
        (EarlySettlementIn, {"paid_on": date(2026, 10, 1)}),
        (DefaultIn, {"reason": "风险处置"}),
        (
            ScheduleWaiveIn,
            {"amount": "1.00", "waived_on": date(2026, 10, 1), "reason": "授权减免"},
        ),
        (ScheduleExtendIn, {"new_due_on": date(2026, 10, 2), "reason": "客户申请"}),
        (
            DeliverIn,
            {"delivered_on": date(2026, 10, 1), "note": "已确认"},
        ),
        (CustomerCreate, {"display_name": "客户"}),
        (CustomerUpdate, {}),
        (CustomerStatusUpdate, {"status": "ACTIVE"}),
        (MergeRequest, {"target_customer_id": 1, "reason": "重复建档"}),
        (CounterpartyCreate, {"display_name": "平台", "type": "PLATFORM"}),
        (CounterpartyUpdate, {}),
        (DepositCreate, {"pool_id": 1, "amount": "1.00", "paid_on": date(2026, 10, 1)}),
        (DepositReturn, {"amount": "1.00", "released_on": date(2026, 10, 1)}),
        (
            DepositLoss,
            {"amount": "1.00", "lost_on": date(2026, 10, 1), "category": "OTHER", "reason": "损失"},
        ),
        (
            CashflowCreate,
            {"pool_id": 1, "occurred_on": date(2026, 10, 1), "direction": "IN", "category": "OTHER", "amount": "1.00"},
        ),
        (CashflowReverse, {"reversed_on": date(2026, 10, 1), "reason": "重复"}),
        (
            ReconciliationCreate,
            {"pool_id": 1, "reconciled_on": date(2026, 10, 1), "account_label": "银行卡", "statement_balance": "1.00"},
        ),
        (ReconciliationResolve, {"reason": "已核实"}),
        (
            TransferCreate,
            {"source_pool_id": 1, "target_pool_id": 2, "amount": "1.00", "occurred_on": date(2026, 10, 1)},
        ),
        (TransferRepair, {"counterpart_pool_id": 2, "reason": "补齐"}),
        (RebateCreate, {"source_order_id": 1, "amount": "1.00", "collected_on": date(2026, 10, 1)}),
        (AccountProfileUpdate, {}),
        (PoolCreate, {"name": "资金账户"}),
        (PoolUpdate, {}),
        (PoolStatusUpdate, {"status": "ACTIVE"}),
        (OrderTypeCreate, {"code": "TB", "name": "测试业务"}),
        (OrderTypeUpdate, {}),
        (EventCreate, {"event_type": "SELL", "occurred_on": date(2026, 10, 1)}),
    ],
)
def test_request_models_reject_unknown_fields(
    model: type[BaseModel], payload: dict[str, object]
):
    with pytest.raises(ValidationError):
        model.model_validate({**payload, "legacy_field": "must not be ignored"})


def test_sell_event_accepts_sale_mode_attribute():
    payload = EventCreate(
        event_type="SELL",
        sale_mode="INSTALLMENT",
        amount="1000.00",
        occurred_on=date(2026, 10, 1),
    )

    assert payload.sale_mode == "INSTALLMENT"


def test_operate_event_accepts_operation_type_attribute():
    payload = EventCreate(
        event_type="OPERATE",
        operation_type="CONSIGNMENT",
        occurred_on=date(2026, 10, 1),
        note="已上架寄售平台",
    )

    assert payload.operation_type == "CONSIGNMENT"
