"""operations.reports.export：报表统一导出（JSON / CSV）。
"""

from __future__ import annotations

from datetime import date
from tempfile import SpooledTemporaryFile
from typing import Any
from app.core.errors import Validation
from app.core.security import CurrentUser
from sqlalchemy.orm import Session
from .._shared import REPORT_NAMES, ZERO

from app.settings.lists.export import list_csv_renderer
from .daily_pnl import daily_pnl_report
from .profit import order_profit_detail, profit_export_batches
from .monthly_pnl import monthly_pnl_report
from .commission import commission_reconciliation
from .business_pnl import business_pnl_report

__all__ = ["report_for_export", "profit_csv_file", "summary_csv_file"]

def report_for_export(
    session: Session,
    report_name: str,
    *,
    from_date: date | None = None,
    to_date: date | None = None,
    on: date | None = None,
    team_id: int | None = None,
    allocation_status: str | None = None,
    mine: bool = False,
    all_people: bool = False,
    user_id: int | None = None,
    sort_desc: bool | None = None,
    user: CurrentUser | None = None,
) -> dict[str, Any]:
    """统一执行可导出的报表，所有分支复用既有数据权限和口径。
    mine/all_people/user_id 仅作用于分润对账，使导出与「我的收益/指定员工」页面视图同口径。
    """
    name = report_name.strip().lower()
    if name not in REPORT_NAMES:
        raise Validation(
            "不支持导出的报表",
            details={"report_name": report_name, "allowed": sorted(REPORT_NAMES)},
        )
    if name == "daily-pnl":
        return {**daily_pnl_report(session, from_date=from_date, to_date=to_date, user=user, team_id=team_id), "total": {}}
    if name == "monthly-pnl":
        report = monthly_pnl_report(session, from_date=from_date, to_date=to_date, user=user)
        if sort_desc is not None:
            report["items"].sort(key=lambda row: row["month"], reverse=sort_desc)
        return report
    if name == "commission":
        commission = commission_reconciliation(
            session, from_date=from_date, to_date=to_date, user=user,
            mine=mine, all_people=all_people, user_id=user_id, team_id=team_id, allocation_status=allocation_status,
        )
        groups = commission["order_groups"]
        if sort_desc is not None:
            groups.sort(key=lambda row: (str(row["outbound_date"] or row["inventory_date"] or ""), row["order_id"]), reverse=sort_desc)
        return {
            "items": [
                ({**detail, "allocation_status": "未配置", "profit_base": "未配置", "rate": None}
                 if order["allocation_unconfigured"] else
                 {**detail, "allocation_status": "待调整", "profit_base": "待调整", "rate": None}
                 if order["needs_adjustment"] else {**detail, "allocation_status": "已配置"})
                for order in groups
                for detail in order["orders"]
            ],
            "total": commission["total"],
        }
    if name == "business-pnl":
        return business_pnl_report(session, from_date=from_date, to_date=to_date, user=user)
    report = order_profit_detail(session, from_date=from_date, to_date=to_date, user=user, team_id=team_id)
    if sort_desc is not None:
        report["items"].sort(key=lambda row: (row["sale_date"], row["order_id"]), reverse=sort_desc)
    return report


def profit_csv_file(session: Session, *, from_date, to_date, user, sort_desc, team_id=None, order_type=None, game=None, channel=None, keyword=None):
    """先校验并生成完整文件，再交给下载响应，避免核算失败时返回半份报表。"""
    render = list_csv_renderer(session, "RPT_ORDER_PROFIT")
    total = dict.fromkeys(("income", "cost", "rebate", "net_profit"), ZERO)

    def batches():
        for batch in profit_export_batches(session, from_date=from_date, to_date=to_date,
                                           user=user, sort_desc=sort_desc, team_id=team_id, order_type=order_type, game=game, channel=channel, keyword=keyword):
            for row in batch:
                row["trade_date"] = row["sale_date"]
                for field in total:
                    total[field] += row[field]
            yield batch

    return _csv_file(render, batches(), total)


def summary_csv_file(session: Session, scope_code, rows, total):
    commission = scope_code == "RPT_COMMISSION"
    render = list_csv_renderer(session, scope_code, extra_columns=[
        ("order_count", "订单数", True), ("allocation_status", "分润状态", True),
    ] if commission else None)
    # 月度和业务类别已是分组结果。分润明细按批翻译，合计专用列已在上方登记。
    batches = (rows[i:i + 500] for i in range(0, len(rows), 500)) if commission else [rows]
    return _csv_file(render, batches, total or None)


def _csv_file(render, batches, total):
    output = SpooledTemporaryFile(max_size=1024 * 1024, mode="w+b")
    count = 0
    pending = []
    try:
        for batch in batches:
            if pending:
                text, _ = render(pending, include_header=count == 0)
                output.write(text.encode("utf-8"))
                count += len(pending)
            pending = batch
        text, meta = render(pending, total=total, include_header=count == 0)
        output.write(text.encode("utf-8"))
        output.seek(0)
        meta["row_count"] = count + len(pending)
        return output, meta
    except BaseException:
        output.close()
        raise
