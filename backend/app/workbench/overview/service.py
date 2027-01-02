"""工作台唯一汇总查询：页面只消费这里定义的聚合口径。"""
from __future__ import annotations

from datetime import date
from typing import Any

from sqlalchemy import select, true
from sqlalchemy.orm import Session, load_only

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
from app.business.orders.querying.query_summaries import workbench_order_counts_query
from app.operations.reports.commission import personal_commission_candidates, personal_commission_total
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
        options = select(OptionSet).options(load_only(OptionSet.code, OptionSet.options)).where(OptionSet.code.in_(codes))
        for row in session.scalars(options):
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
    order_counts = workbench_order_counts_query(
        session, trade_date_from=period_from, trade_date_to=period_to, user=user,
    ).subquery() if can_orders else None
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
    # 先按各自权限聚合成单行再连接。库存列保持在最前，供库存提醒按原列序读取。
    stocks = inventory_query.subquery() if inventory_query is not None else None
    cards = [card for card in (stocks, contracts, order_counts) if card is not None]
    has_candidates = True
    if cards:
        stmt = select(cards[0])
        for card in cards[1:]:
            stmt = stmt.add_columns(card).join_from(cards[0], card, true())
        if can_reports and period_from is not None and period_to is not None:
            stmt = stmt.add_columns(personal_commission_candidates(user.id, period_from, period_to).label("has_candidates"))
        row = session.execute(stmt).one()
        has_candidates = row._mapping.get("has_candidates", True)
        if stocks is not None:
            inventory = inventory_summary_values(row, cost_limit)
        if contracts is not None:
            installments = {"total_count": row.total_count, "overdue_count": row.overdue_count}
        if order_counts is not None:
            orders = {"total_count": row.order_count}
            personal_orders = row.personal_orders
            personal_customers = row.customer_count

    personal_earnings = None
    if can_reports:
        personal_earnings = personal_commission_total(
            session, has_candidates=has_candidates,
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
