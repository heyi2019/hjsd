"""报表查询接口的响应契约。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

from app.core.schemas import PageOut
from pydantic import BaseModel, ConfigDict


class ReportModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CustomerBuyerRow(ReportModel):
    customer_id: int | None = None
    customer_no: str | None
    name: str | None
    count: int


class ReportDetailRow(ReportModel):
    source: str | None = None
    trade_date: date | None = None
    pool_id: int | None = None
    pool_name: str | None = None
    id: int
    number: str
    day: date
    days: int | None = None
    income: Decimal | None = None
    cost: Decimal | None = None
    profit: Decimal | None = None
    amount: Decimal | None = None


class MonthlyDetailOut(ReportModel):
    items: list[ReportDetailRow]
    total: Decimal
    by_source: dict[str, Decimal]


class InvestmentAmounts(ReportModel):
    investment: Decimal
    operating_profit: Decimal
    withdrawal: Decimal


class InvestmentRow(InvestmentAmounts):
    month: str


class InvestmentTotals(InvestmentAmounts):
    net_profit: Decimal


class InvestmentOut(ReportModel):
    items: list[InvestmentRow]
    total: InvestmentTotals


class MonthlyPnlItemOut(ReportModel):
    month: str
    net_profit: Decimal
    recognized_income: Decimal
    recognized_expense: Decimal
    order_profit: Decimal
    sales_income: Decimal
    studio_other_income: Decimal
    studio_expense: Decimal
    studio_net: Decimal
    cost: Decimal
    operating_expense: Decimal
    rebate_income: Decimal
    operating_profit: Decimal


class MonthlyPnlTotalOut(ReportModel):
    net_profit: Decimal
    recognized_income: Decimal
    recognized_expense: Decimal
    order_profit: Decimal
    sales_income: Decimal
    studio_other_income: Decimal
    studio_expense: Decimal
    studio_net: Decimal
    cost: Decimal
    operating_expense: Decimal
    rebate_income: Decimal
    operating_profit: Decimal


class MonthlyPnlOut(ReportModel):
    items: list[MonthlyPnlItemOut]
    total: MonthlyPnlTotalOut


class DailyPnlItemOut(ReportModel):
    operating_profit: Decimal
    date: date
    order_count: int
    recognized_order_count: int
    inbound_order_count: int
    inbound_occupied: Decimal
    outbound_order_count: int
    outbound_profit: Decimal
    new_customer_count: int | None
    new_lead_count: int | None
    recognized_income: Decimal
    recognized_expense: Decimal
    net_profit: Decimal


class DailyPnlOut(ReportModel):
    items: list[DailyPnlItemOut]


class CommissionOrderOut(ReportModel):
    user_id: int | None = None
    user_name: str | None = None
    order_no: str
    order_id: int
    inventory_date: date | None = None
    outbound_date: date | None = None
    allocation_type: str | None = None
    profit_base: Decimal | None
    rate: Decimal
    needs_adjustment: bool = False
    allocation_unconfigured: bool = False


class CommissionOrderGroupOut(ReportModel):
    order_id: int
    order_no: str
    inventory_date: date | None = None
    outbound_date: date | None = None
    profit_base: Decimal | None
    personnel_profit_base: Decimal | None
    needs_adjustment: bool = False
    allocation_unconfigured: bool = False
    orders: list[CommissionOrderOut]


class CommissionTotalOut(ReportModel):
    order_count: int
    profit_base: Decimal


class CommissionPersonOut(ReportModel):
    user_id: int
    user_name: str
    is_active: bool


class MonthlyAmountOut(ReportModel):
    month: str
    count: int
    amount: Decimal


class CommissionPersonSummaryOut(ReportModel):
    months: list[MonthlyAmountOut] = []
    user_id: int
    user_name: str
    order_count: int
    profit_base: Decimal


class CommissionOut(ReportModel):
    order_groups: list[CommissionOrderGroupOut]
    people: list[CommissionPersonOut]
    people_summary: list[CommissionPersonSummaryOut]
    pending_order_count: int
    unconfigured_order_count: int
    total: CommissionTotalOut


class BusinessPnlItemOut(ReportModel):
    order_type: str
    order_count: int
    business_mode: str | None = None
    business_type: str | None = None
    value_added_service: str | None = None
    main_income: Decimal
    cost: Decimal
    main_profit: Decimal


class BusinessPnlTotalOut(ReportModel):
    order_count: int
    main_income: Decimal
    cost: Decimal
    main_profit: Decimal


class BusinessPnlOut(ReportModel):
    items: list[BusinessPnlItemOut]
    total: BusinessPnlTotalOut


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


class OccupiedOrderOut(ReportModel):
    order_id: int
    order_no: str
    amount: Decimal


class OccupiedOrdersOut(ReportModel):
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


class DataCenterOut(ReportModel):
    operating_profit: Decimal
    operating_expense: Decimal
    net_profit: Decimal
    recognized_income: Decimal
    recognized_expense: Decimal
    order_count: int
    active_order_count: int
    sold_cost: Decimal
    in_transit_cost: Decimal
    deposit_held: Decimal
    studio_cost: Decimal
    account_sale_profit: Decimal
    studio_other_income: Decimal
    profit: Decimal


class OrderProfitItemOut(ReportModel):
    order_no: str
    order_id: int
    order_type: str
    trade_date: str
    sale_date: str
    status: str
    income: Decimal
    cost: Decimal
    rebate: Decimal
    net_profit: Decimal
    extra_values: dict[str, Any]
    option_label_snapshot: dict[str, str | dict[str, str]] | None = None


class OrderProfitTotalOut(ReportModel):
    income: Decimal
    cost: Decimal
    rebate: Decimal
    net_profit: Decimal


class OrderProfitOut(ReportModel):
    months: list[MonthlyAmountOut] = []
    items: list[OrderProfitItemOut]
    count: int
    total: OrderProfitTotalOut


__all__ = [
    "BusinessPnlOut",
    "DataCenterOut",
    "CommissionOut",
    "MonthlyPnlOut",
    "OrderProfitOut",
]


class AnalysisRow(ReportModel):
    buyer_count: int | None = None
    key: str
    name: str
    kind: str | None = None
    count: int
    cost: Decimal
    days: Decimal
    overdue: int | None = None
    income: Decimal | None = None
    profit: Decimal | None = None
    losses: int | None = None
    average: Decimal | None = None
    rate: Decimal | None = None

class PerformanceCoverage(ReportModel):
    orders: int
    profit: Decimal
    pending: int
    unconfigured: int


class BuyerMonth(ReportModel):
    month: str
    count: int


class CustomerAnalysisPage(PageOut[AnalysisRow]):
    buyer_months: list[BuyerMonth]
    distinct_buyers: int


class CycleMonth(ReportModel):
    month: str
    count: int
    total_days: int


class CycleAnalysisPage(PageOut[AnalysisRow]):
    cycle_months: list[CycleMonth]


class LossDay(ReportModel):
    day: date
    count: int
    profit: Decimal


class LossAnalysisPage(PageOut[AnalysisRow]):
    loss_days: list[LossDay]


class PersonnelAnalysisPage(PageOut[AnalysisRow]):
    coverage: PerformanceCoverage


class PerformanceOrder(ReportModel):
    order_id: int
    order_no: str
    day: date
    reason: str | None = None
    profit: Decimal | None = None
    rate: Decimal | None = None
    staff_rate: Decimal | None = None
    performance: Decimal | None = None


class PerformanceOrdersPage(PageOut[PerformanceOrder]):
    months: list[MonthlyAmountOut]
