"""经营报表路由：月度损益、分润对账、业务损益与订单利润。"""
from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.schemas import PageOut
from app.core.errors import NotFound, PermissionDenied
from app.shared.audit import record_audit
from app.core.security import (
    PERM_NOTIFICATION_READ, PERM_NOTIFICATION_PROFIT,
    PERM_INVESTMENT_READ,
    PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL,
    PERM_REPORT_READ,
    PERM_ORDER_CREATE,
    PERM_FINANCE_READ,
    CurrentUser,
)
from app.settings.auth.session import (
    get_current_user,
    require_permissions,
)
from app.domain.notifications import Notification
from app.domain.trade_models.order import Order
from app.shared.scope import owner_scope_filter
from app.settings.lists.file_response import CSV_MEDIA_TYPE, file_response
from app.settings.lists.scopes import report_scope
from app.operations.reports.export import profit_csv_file, report_for_export, summary_csv_file
from app.operations.reports.analysis import Dimension, StockGroup, analysis_csv, analysis_orders, analysis_report, customer_buyers
from app.operations.reports.personnel_performance import performance_months, performance_orders
from app.operations.reports.profit import order_profit_detail
from app.operations.reports.monthly_details import monthly_details
from app.operations.reports.monthly_pnl import monthly_pnl_report, sold_cost_details
from app.finance.cashflow.reads.studio_reporting import studio_capital_details
from app.shared.report_snapshot import report_snapshot
from app.operations._shared import _validate_date_range
from app.operations.reports.investment import investment_report
from app.operations.reports.payroll_expenses import payroll_expenses_report
from app.operations.reports.daily_pnl import daily_pnl_report
from app.operations.reports.commission import commission_reconciliation
from app.operations.reports.business_pnl import business_pnl_report
from app.operations.data_center import data_center_summary
from app.operations.schemas import (
    CustomerBuyerRow, MonthlyDetailOut, ReportDetailRow, AnalysisRow, CustomerAnalysisPage, CycleAnalysisPage, LossAnalysisPage, PersonnelAnalysisPage, PerformanceOrdersPage,
    BusinessPnlOut,
    CommissionOut,
    DataCenterOut,
    DailyPnlOut,
    MonthlyPnlOut,
    InvestmentOut,
    PayrollExpensesOut,
    OrderProfitOut,
)

router = APIRouter(tags=["reporting"], dependencies=[Depends(report_snapshot)])
read_access = require_permissions(PERM_REPORT_READ, PERM_FINANCE_READ)


@router.get("/reports/monthly-pnl", response_model=MonthlyPnlOut)
def monthly_pnl(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions("report.pnl.read", PERM_FINANCE_READ),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
) -> MonthlyPnlOut:
    """月度经营损益（账号成本不进运营费用）。"""
    return monthly_pnl_report(db, from_date=from_date, to_date=to_date, user=user)


@router.get("/reports/monthly-details", response_model=MonthlyDetailOut, response_model_exclude_none=True)
def monthly_detail_rows(metric: Literal["sold_cost", "recognized_income", "recognized_expense", "studio_other_income", "studio_expense"],
                        db: Annotated[Session, Depends(get_db)],
                        user: CurrentUser = require_permissions("report.pnl.read", PERM_FINANCE_READ),
                        from_date: date | None = Query(default=None, alias="from"),
                        to_date: date | None = Query(default=None, alias="to")):
    if metric in ("recognized_income", "recognized_expense"):
        if not all(user.has(code) for code in ("cashflow.read", "cashflow.read.studio", "report.profit.read")):
            raise PermissionDenied("查看核算收支明细需要业务流水、工作室流水和订单利润权限")
    elif metric == "sold_cost":
        if not user.has("report.profit.read"):
            raise PermissionDenied("查看售出成本明细需要订单利润权限")
    elif not user.has("cashflow.read.studio"):
        raise PermissionDenied("查看工作室明细需要工作室流水权限")
    rows = sold_cost_details(db, from_date, to_date, user) if metric == "sold_cost" else monthly_details(db, metric, from_date, to_date, user)
    by_source = {}
    for row in rows:
        key = row["source"] or "其他"
        by_source[key] = by_source.get(key, 0) + row["amount"]
    return {"items": rows, "total": sum(by_source.values()), "by_source": by_source}


@router.get("/reports/payroll-expenses", response_model=PayrollExpensesOut)
def payroll_expenses(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions(PERM_FINANCE_READ, "report.pnl.read", PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
):
    """人员薪资，仅返回可见账户中已计入经营损益的工资及扣款。"""
    return payroll_expenses_report(db, from_date=from_date, to_date=to_date, user=user)


@router.get("/reports/investment", response_model=InvestmentOut)
def investment(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions(PERM_INVESTMENT_READ),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
):
    return investment_report(db, from_date=from_date, to_date=to_date, user=user)


@router.get("/reports/capital-ledger", response_model=dict[str, MonthlyDetailOut], response_model_exclude_none=True)
def capital_ledger(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions(PERM_INVESTMENT_READ, "cashflow.read.studio"),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
):
    _validate_date_range(from_date, to_date)
    groups = {"IN": [], "OUT": []}
    for row in studio_capital_details(db, occurred_from=from_date, occurred_to=to_date, direction=None, user=user):
        item = dict(row)
        direction = item.pop("direction")
        groups[direction].append(item)
    return {key: {"items": items, "total": sum(item["amount"] for item in items), "by_source": {}}
            for key, items in groups.items()}


@router.get("/reports/investment-flows", response_model=list[ReportDetailRow] | MonthlyDetailOut, response_model_exclude_none=True)
def investment_flows(
    direction: Literal["IN", "OUT"],
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions(PERM_INVESTMENT_READ, "cashflow.read.studio"),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    include_total: bool = False,
):
    _validate_date_range(from_date, to_date)
    rows = studio_capital_details(db, occurred_from=from_date, occurred_to=to_date, direction=direction, user=user)
    if include_total:
        return {"items": rows, "total": sum(row["amount"] for row in rows), "by_source": {}}
    return rows


@router.get("/reports/daily-pnl", response_model=DailyPnlOut)
def daily_pnl(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    team_id: int | None = Query(default=None, gt=0),
) -> DailyPnlOut:
    return daily_pnl_report(db, from_date=from_date, to_date=to_date, user=user, team_id=team_id)


@router.get("/reports/commission", response_model=CommissionOut)
def commission(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = Depends(get_current_user),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    mine: bool = Query(default=False),
    all_people: bool = Query(default=False),
    user_id: int | None = Query(default=None, gt=0),
    allocation_status: Literal["confirmed", "pending", "unconfigured"] | None = Query(default=None),
    notification_id: int | None = Query(default=None, gt=0),
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    sort_desc: bool = Query(default=True),
    team_id: int | None = Query(default=None, gt=0),
) -> CommissionOut:
    """分润对账：默认按权限范围汇总；全量数据范围用户可显式查看全员并按人员筛选。"""
    if notification_id is not None:
        if not user.has(PERM_NOTIFICATION_READ) or not user.has(PERM_NOTIFICATION_PROFIT):
            raise PermissionDenied("当前角色无权查看分润通知")
        if not user.has_any((PERM_ORDER_CREATE, PERM_FINANCE_READ, PERM_REPORT_READ)):
            raise PermissionDenied("当前角色无权查看分润通知")
        stmt = select(Order.id).join(
            Notification, Notification.entity_id == Order.order_no,
        ).where(Notification.id == notification_id, Notification.recipient_user_id == user.id,
                Notification.notification_type == "PROFIT_ALLOCATED", Notification.entity_type == "order")
        scope = owner_scope_filter(Order.owner_id, user, db)
        if scope is not None:
            stmt = stmt.where(scope)
        target_order_id = db.scalar(stmt)
        if target_order_id is None:
            raise NotFound("分润通知不可用")
        can_view_all = user.can_view_order_allocation() and user.has_any((PERM_ORDER_CREATE, PERM_REPORT_READ))
        report = commission_reconciliation(
            db, user=user, order_id=target_order_id,
            user_id=None if can_view_all else user.id,
        )
        if not can_view_all:
            report["people"] = [person for person in report["people"] if person["user_id"] == user.id]
        return report
    if not user.has(PERM_REPORT_READ):
        raise PermissionDenied("当前角色无权查看分润报表")
    return commission_reconciliation(
        db, from_date=from_date, to_date=to_date, user=user, mine=mine, all_people=all_people,
        allocation_status=allocation_status, user_id=user_id, limit=limit, offset=offset, sort_desc=sort_desc, team_id=team_id,
    )


@router.get("/reports/business-pnl", response_model=BusinessPnlOut)
def business_pnl(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
) -> BusinessPnlOut:
    """业务级损益：主营收入 / 成本 / 毛利均按订单资金明细收支差。"""
    return business_pnl_report(db, from_date=from_date, to_date=to_date, user=user)


@router.get("/reports/data-center", response_model=DataCenterOut)
def data_center(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
) -> DataCenterOut:
    """数据中心指标：售出成本、在库成本、工作室成本与利润构成。"""
    return data_center_summary(db, from_date=from_date, to_date=to_date, user=user)


def _check_analysis_grants(user: CurrentUser, dimension: str, *, export: bool) -> None:
    prefix = "report.performance" if dimension in {"ranking", "performance"} else "report"
    if not user.has(prefix + ".read") or (export and not user.has(prefix + ".export")):
        raise PermissionDenied("当前角色无权查看或导出此分析")


@router.get("/reports/analysis", response_model=list[AnalysisRow] | CustomerAnalysisPage | CycleAnalysisPage | LossAnalysisPage | PersonnelAnalysisPage | PageOut[AnalysisRow])
def analysis(
    dimension: Dimension,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions(PERM_FINANCE_READ),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    limit: int | None = Query(default=None, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    team_id: int | None = Query(default=None, ge=1),
    stock_group: StockGroup = "game",
):
    _check_analysis_grants(user, dimension, export=False)
    coverage = {} if dimension == "ranking" and limit is not None else None
    buyer_months = {} if dimension == "customer" and limit is not None else None
    cycle_months = {} if dimension == "efficiency" and limit is not None else None
    loss_days = {} if dimension == "risk" and limit is not None else None
    rows = analysis_report(db, dimension, from_date, to_date, user, team_id=team_id, coverage=coverage, loss_days=loss_days, cycle_months=cycle_months, buyer_months=buyer_months, stock_group=stock_group)
    if limit is None:
        return rows
    page = dict(items=rows[offset:offset + limit], total=len(rows), limit=limit, offset=offset)
    if buyer_months is not None:
        return CustomerAnalysisPage(**page, distinct_buyers=len(set().union(*buyer_months.values())),
                                    buyer_months=[dict(month=m, count=len(buyer_months[m])) for m in sorted(buyer_months)])
    if cycle_months is not None:
        return CycleAnalysisPage(**page, cycle_months=[cycle_months[key] for key in sorted(cycle_months)])
    if loss_days is not None:
        return LossAnalysisPage(**page, loss_days=[loss_days[day] for day in sorted(loss_days)])
    if coverage is not None:
        return PersonnelAnalysisPage(**page, coverage=coverage)
    return PageOut[AnalysisRow](**page)


@router.get("/reports/loss-orders", response_model=list[ReportDetailRow], response_model_exclude_none=True)
def loss_orders_on_day(day: date, db: Annotated[Session, Depends(get_db)],
                       user: CurrentUser = require_permissions(PERM_REPORT_READ, PERM_FINANCE_READ, "report.profit.read")):
    return analysis_orders(db, "risk", None, day, day, user)


@router.get("/reports/customer-buyers", response_model=list[CustomerBuyerRow])
def customer_buyer_details(
    group: Literal["期内复购", "期内单次购买", "成交买家"],
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions(PERM_REPORT_READ, PERM_FINANCE_READ, "customer.read"),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
):
    return customer_buyers(db, group, from_date, to_date, user)


@router.get("/reports/analysis-orders", response_model=list[ReportDetailRow] | MonthlyDetailOut, response_model_exclude_none=True)
def analysis_order_details(
    dimension: Literal["stock", "age", "game", "channel", "customer", "risk", "efficiency"],
    group: str,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    include_total: bool = False,
    overdue: bool = False,
    cycle: bool = False,
    customer_orders: bool = False,
    customer_id: int | None = Query(default=None, gt=0),
    stock_group: StockGroup = "game",
):
    permission = "inventory.read" if dimension in ("stock", "age") else "report.profit.read"
    if not user.has(permission):
        raise PermissionDenied("当前角色无权查看该组明细")
    if customer_id is not None and (dimension != "customer" or not customer_orders or not user.has("customer.read")):
        raise PermissionDenied("当前角色无权查看该买家明细")
    rows = analysis_orders(db, dimension, group, from_date, to_date, user, overdue=overdue, cycle=cycle, customer_orders=customer_orders, customer_id=customer_id, stock_group=stock_group)
    if include_total and dimension in ("stock", "age"):
        return {"items": rows, "total": sum(row["cost"] for row in rows), "by_source": {}}
    return rows


@router.get("/reports/performance-orders", response_model=PerformanceOrdersPage)
def ranking_orders(
    view: Literal["assigned", "pending", "unconfigured"],
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions(PERM_FINANCE_READ),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    team_id: int | None = Query(default=None, ge=1),
    user_id: int | None = Query(default=None, ge=1),
    order_type: str | None = Query(default=None, max_length=32),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
):
    _check_analysis_grants(user, "ranking", export=False)
    rows = performance_orders(db, view, from_date, to_date, user, team_id=team_id, user_id=user_id, order_type=order_type)
    months = performance_months(rows) if view == "assigned" and user_id is not None else []
    return PerformanceOrdersPage(items=rows[offset:offset + limit], total=len(rows), limit=limit, offset=offset, months=months)


@router.get("/reports/order-profit", response_model=OrderProfitOut)
def order_profit(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions("report.profit.read", PERM_FINANCE_READ),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    sort_desc: bool = Query(default=True),
    team_id: int | None = Query(default=None, gt=0),
    order_type: str | None = Query(default=None),
    game: str | None = Query(default=None),
    channel: str | None = Query(default=None),
    keyword: str | None = Query(default=None, max_length=64),
) -> OrderProfitOut:
    """订单利润明细：按核算日期筛选，金额汇总该订单全部收支。"""
    return order_profit_detail(db, from_date=from_date, to_date=to_date, user=user, limit=limit, offset=offset, sort_desc=sort_desc, team_id=team_id, order_type=order_type, game=game, channel=channel, keyword=keyword)


@router.get("/reports/analysis/{dimension}/export.csv")
def export_analysis(
    dimension: Dimension,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = require_permissions(PERM_FINANCE_READ),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    desktop_columns: bool = False,
    team_id: int | None = Query(default=None, ge=1),
):
    _check_analysis_grants(user, dimension, export=True)
    rows = analysis_report(db, dimension, from_date, to_date, user, team_id=team_id)
    csv_text = analysis_csv(db, dimension, rows, desktop_columns=desktop_columns)
    record_audit(db, action="REPORT_EXPORT", entity_type="report_export", entity_id=dimension,
                 actor=user.username, after={"report_name": dimension, "item_count": len(rows),
                                            "from": from_date and from_date.isoformat(),
                                            "to": to_date and to_date.isoformat()})
    return file_response(csv_text, f"analysis-{dimension}-{date.today().isoformat()}.csv", CSV_MEDIA_TYPE)


@router.get("/reports/{report_name}/export.csv")
def export_report(
    report_name: str,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = Depends(get_current_user),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    on: date | None = Query(default=None),
    mine: bool = Query(default=False),
    all_people: bool = Query(default=False),
    user_id: int | None = Query(default=None, gt=0),
    sort_desc: bool | None = Query(default=None),
    team_id: int | None = Query(default=None, gt=0),
    allocation_status: Literal["confirmed", "pending", "unconfigured"] | None = Query(default=None),
    order_type: str | None = Query(default=None),
    game: str | None = Query(default=None),
    channel: str | None = Query(default=None),
    keyword: str | None = Query(default=None, max_length=64),
) -> Response:
    """导出当前权限范围内的报表；导出动作写入审计日志。
    mine/all_people/user_id 仅作用于分润对账，与 /reports/commission 列表同口径。
    """
    prefix = {"monthly-pnl": "report.pnl", "order-profit": "report.profit"}.get(report_name.strip().lower(), "report")
    if not user.has(prefix + ".read") or not user.has(prefix + ".export"):
        raise PermissionDenied("当前角色无权导出此报表")
    if report_name.strip().lower() != "commission" and not user.has(PERM_FINANCE_READ):
        raise PermissionDenied("查看经营金额需要资金查看权限")
    filename = f"{report_name}-{date.today().isoformat()}.csv"
    if report_name.strip().lower() == "order-profit":
        output, export_meta = profit_csv_file(
            db, from_date=from_date, to_date=to_date, user=user, sort_desc=sort_desc, team_id=team_id, order_type=order_type, game=game, channel=channel, keyword=keyword,
        )
    else:
        report = report_for_export(
            db,
            report_name,
            from_date=from_date,
            to_date=to_date,
            on=on, team_id=team_id, allocation_status=allocation_status,
            mine=mine,
            all_people=all_people,
            user_id=user_id,
            sort_desc=sort_desc,
            user=user,
        )
        # 导出列 = 该报表在「设置 → 列表字段」里的可见列：隐藏的列不导，表头用中文列名。
        # 列拼装（含自定义列注入与值翻译）统一走 lists.export，与主列表导出同一套口径。
        # REPORT_NAMES 四个报表的列作用域在 lists.scopes 全部注册（RPT_*），
        # report_scope 对合法报表名恒非空，无降级分支。
        scope = report_scope(report_name)
        total = report["total"]
        rows = report["items"]
        if not isinstance(rows, list) or not isinstance(total, dict):
            raise TypeError("report export requires a list of items and a total dictionary")
        output, export_meta = summary_csv_file(db, scope.code, rows, total)
    try:
        record_audit(
            db,
            action="REPORT_EXPORT",
            entity_type="report_export",
            entity_id=report_name,
            actor=user.username,
            after={
                "report_name": report_name,
                "item_count": export_meta["row_count"],
                "from": from_date.isoformat() if from_date else None,
                "to": to_date.isoformat() if to_date else None,
                "on": on.isoformat() if on else None,
                "mine": mine,
                "all_people": all_people,
                "user_id": user_id,
                "sort_desc": sort_desc,
                "team_id": team_id,
                "game": game, "channel": channel, "keyword": keyword, "order_type": order_type, "allocation_status": allocation_status,
                "column_count": export_meta["column_count"],
                "translated_columns": export_meta["translated_columns"],
            },
        )
        return file_response(output, filename, CSV_MEDIA_TYPE)
    except BaseException:
        output.close()
        raise


__all__ = ["router"]
