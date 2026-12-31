"""工作台唯一汇总查询：页面只消费这里定义的聚合口径。"""
from __future__ import annotations

from datetime import date
from typing import Any

from sqlalchemy import select, true
from sqlalchemy.orm import Session

from app.core.security import (
    PERM_FINANCE_READ,
    PERM_ORDER_READ, PERM_INVENTORY_READ, PERM_INSTALLMENT_READ,
    PERM_REPORT_READ,
    CurrentUser,
)
from app.domain.enums import InstallmentContractType
from app.domain.options import OptionSet
from app.shared.options.fixed_option_codes import REMINDER_CODE
from app.shared.reminder_config import parse_reminder_config
from app.business.orders.querying.query_summaries import workbench_order_counts
from app.operations.reports.commission import personal_commission_total
from app.business.inventory.reminders import dashboard_inventory_query, inventory_summary_values
from app.business.installments.queries.totals import installment_counts_query
from app.shared.business_period import PERIOD_CONFIG_CODE, business_period, parse_period_start_day
from app.core.errors import Validation

def workbench_summary(session: Session, *, user: CurrentUser, from_date: date | None = None, to_date: date | None = None, all_time: bool = False) -> dict[str, Any]:
    today = date.today()
    if (all_time and (from_date is not None or to_date is not None)) or (from_date is None) != (to_date is None) or (from_date is not None and to_date is not None and from_date > to_date):
        raise Validation("请选择有效的开始和结束日期")
    # 当期和库存提醒共用一次工作室范围内的字典读取。自定义日期和无库存权限时跳过相应配置。
    codes = []
    if not all_time and from_date is None:
        codes.append(PERIOD_CONFIG_CODE)
    if user.has(PERM_INVENTORY_READ):
        codes.append(REMINDER_CODE)
    settings = {}
    if codes:
        for row in session.scalars(select(OptionSet).where(OptionSet.code.in_(codes))):
            settings.setdefault(row.code, row)
    period_from, period_to = from_date, to_date
    if PERIOD_CONFIG_CODE in codes:
        period_from, period_to = business_period(today, parse_period_start_day(settings.get(PERIOD_CONFIG_CODE)))
    can_orders = user.has(PERM_ORDER_READ)
    can_reports = user.has(PERM_REPORT_READ)

    orders = None
    personal_orders = None
    personal_customers = None
    inventory = None
    installments = None
    if can_orders:
        total_orders, personal_orders, personal_customers = workbench_order_counts(
            session,
            trade_date_from=period_from,
            trade_date_to=period_to,
            user=user,
        )
        orders = {"total_count": total_orders}
    inventory_query = contracts = cost_limit = None
    if REMINDER_CODE in codes:
        reminders = parse_reminder_config(settings.get(REMINDER_CODE))
        cost_limit = reminders["inventory_cost_limit"] if user.has(PERM_FINANCE_READ) else None
        inventory_query = dashboard_inventory_query(
            session,
            reminder_days=reminders["inventory_aging_days"],
            days_by_type=reminders["inventory_days_by_type"],
            today=today,
            user=user,
            cost_limit=cost_limit,
        )
    if user.has(PERM_INSTALLMENT_READ):
        contracts = installment_counts_query(
            session, user=user, contract_type=InstallmentContractType.STOCK_SALE.value, today=today,
        ).subquery()
    # 两个独立聚合各自恒为一行，只连接聚合结果，不放大库存或合约数量。
    if inventory_query is not None:
        stocks = inventory_query.subquery()
        stmt = select(stocks)
        if contracts is not None:
            stmt = stmt.add_columns(contracts).join_from(stocks, contracts, true())
        row = session.execute(stmt).one()
        inventory = inventory_summary_values(row, cost_limit)
    elif contracts is not None:
        row = session.execute(select(contracts)).one()
    if contracts is not None:
        installments = {"total_count": row.total_count, "overdue_count": row.overdue_count}

    personal_earnings = None
    if can_reports:
        personal_earnings = personal_commission_total(
            session,
            from_date=period_from,
            to_date=period_to,
            user=user,
        )

    return {
        "period": None if all_time else {"from": period_from, "to": period_to},
        "orders": orders,
        "personal_orders": personal_orders,
        "personal_customers": personal_customers,
        "personal_earnings": personal_earnings,
        "personal_earnings_pending": can_reports and personal_earnings is None,
        "inventory": inventory,
        "installments": installments,
    }
