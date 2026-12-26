"""资金总览响应模型。"""
from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict


class FinanceOverviewPoolOut(BaseModel):
    pool_id: int
    pool_code: str
    pool_name: str
    status: str
    is_default: bool
    note: str | None = None
    income: Decimal
    expense: Decimal
    transfer_in: Decimal
    transfer_out: Decimal
    adjustment: Decimal
    cash_balance: Decimal
    deposit_held: Decimal
    available: Decimal


class DailyAccountBalanceOut(BaseModel):
    pool_id: int
    balance: Decimal
    adjustment: Decimal
    calibrated: bool


class DailyBalanceOut(BaseModel):
    day: date
    balance: Decimal
    accounts: list[DailyAccountBalanceOut]


class BalanceTrendOut(BaseModel):
    days: list[DailyBalanceOut]


class DailyFundsOut(BaseModel):
    day: date
    inflow: Decimal
    outflow: Decimal


class FinancePeriodOut(BaseModel):
    daily: list[DailyFundsOut]
    start: date
    end: date
    as_of: date
    opening: Decimal
    inflow: Decimal
    outflow: Decimal
    net: Decimal
    transfer_in: Decimal
    transfer_out: Decimal
    adjustment: Decimal


class OccupiedOrderOut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    order_id: int
    order_no: str
    amount: Decimal


class OccupiedOrdersOut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[OccupiedOrderOut]
    total_amount: Decimal


class FinanceOverviewOut(BaseModel):
    period: FinancePeriodOut
    open_count: int
    open_difference: Decimal
    installment_occupied: Decimal
    items: list[FinanceOverviewPoolOut]
    available: Decimal
    deposit_held: Decimal
    in_transit_cost: Decimal
    total_funds: Decimal
