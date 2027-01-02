"""资金流水查询、汇总和快照导出 API。"""
from typing import Literal
from datetime import date
from decimal import Decimal
from tempfile import SpooledTemporaryFile
from urllib.parse import quote

from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import StreamingResponse
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied, Validation
from app.core.schemas import MAX_DATABASE_ID
from app.core.security import PERM_CASHFLOW_EXPORT, PERM_CASHFLOW_READ, PERM_CASHFLOW_READ_STUDIO, PERM_FINANCE_READ, PERM_STUDIO_READ, CurrentUser
from app.domain.enums import AuditAction
from app.domain.trade_models.cashflow import Cashflow
from app.finance.cashflow.cashflow_schemas import CashflowListOut, CashflowTotalsOut, StudioComparisonOut, StudioSummaryOut, WithdrawalLimitsOut
from app.finance.reconciliation.proof_checks import can_check, proof_checks
from app.finance.attributes import normalize_cashflow_category
from app.shared.forms.payment_proof import can_edit_cashflow_proof
from app.shared.team_scope import inherit_team
from app.shared.scope import visible_pool_ids
from app.finance.cashflow.output import _cashflow_outputs
from app.finance.shared.cashflow_filters import CashflowFilters
from app.finance.cashflow.reads.list import list_cashflows as finance_list_cashflows
from app.finance.cashflow.reads.page import cashflow_page
from app.finance.cashflow.reads.studio import studio_summary as finance_studio_summary
from app.finance.cashflow.reads.studio_comparison import studio_comparison
from app.finance.cashflow.reads.transfer_pair import attach_transfer_peer
from app.finance.cashflow.reads.totals import cashflow_totals
from app.finance.cashflow.reads.withdrawal import preview_withdrawal
from app.settings.auth.session import require_permissions
from app.settings.lists.export import build_list_csv
from app.settings.lists.file_response import CSV_MEDIA_TYPE
from app.shared.audit import record_audit

router = APIRouter(tags=["资金流水"])
read_access = require_permissions(PERM_CASHFLOW_READ, PERM_CASHFLOW_READ_STUDIO, require_all=False)
CASHFLOW_EXPORT_BATCH_SIZE = 2000


def _cashflow_filters(values: dict) -> dict:
    """列表、合计和导出使用同一套过滤字段及标准化规则。"""
    filters = {key: values[key] for key in CashflowFilters.__annotations__}
    for key in ("ledger_type", "accounting_attribute"):
        value = filters[key]
        filters[key] = value.strip().upper() if value else None
    if not filters["user"].has(PERM_CASHFLOW_READ_STUDIO):
        if filters["ledger_type"] not in {None, "BUSINESS"}:
            raise PermissionDenied("无权查看工作室资金流水")
        filters["ledger_type"] = "BUSINESS"
    if not filters["user"].has(PERM_CASHFLOW_READ):
        if filters["ledger_type"] not in {None, "STUDIO"}:
            raise PermissionDenied("无权查看业务资金流水")
        filters["ledger_type"] = "STUDIO"
    if filters["category"]:
        filters["category"] = normalize_cashflow_category(filters["category"])
    return filters


@router.get("/cashflows/withdrawal-limits", response_model=WithdrawalLimitsOut)
def get_withdrawal_limits(
    response: Response,
    pool_id: int = Query(..., ge=1, le=MAX_DATABASE_ID),
    cashflow_id: int | None = Query(None, ge=1, le=MAX_DATABASE_ID),
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions("studio.withdraw"),
):
    response.headers["Cache-Control"] = "no-store"
    return preview_withdrawal(db, user, pool_id, cashflow_id)


@router.get("/cashflows/studio-comparison", response_model=StudioComparisonOut)
def compare_studio_categories(db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_STUDIO_READ)):
    return studio_comparison(db, user=user)


@router.get("/cashflows/studio-summary", response_model=StudioSummaryOut)
def studio_summary(
    effective_direction: Literal["IN", "OUT"] | None = None,
    pool_ids: str | None = Query(
        default=None,
        description="逗号分隔的资金账户 ID；不传则按当前用户可见池",
    ),
    occurred_from: date | None = Query(default=None),
    occurred_to: date | None = Query(default=None),
    category: str | None = Query(default=None),
    sort_desc: bool = Query(default=True),
    limit: int = Query(default=200, ge=1, le=2000),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_STUDIO_READ),
) -> StudioSummaryOut:
    """工作室收支面板：一次返回明细与已入账汇总。

    「哪些流水算工作室收支」的口径在 `finance_studio_summary` 里，前端不再自己过滤、
    也不再对当页求和（原先收入/支出各拉一次，再 reduce 出两个合计和一个净额）。
    """
    parsed: list[int] | None = None
    if pool_ids:
        try:
            parsed = [int(item) for item in pool_ids.split(",") if item.strip()]
            if any(value <= 0 or value > MAX_DATABASE_ID for value in parsed):
                raise ValueError("invalid database id")
        except ValueError as exc:
            raise Validation(
                "pool_ids 必须是逗号分隔的有效资金账户编号",
                details={"field": "pool_ids", "value": pool_ids},
            ) from exc
    result = finance_studio_summary(
        db,
        pool_ids=parsed,
        occurred_from=occurred_from,
        occurred_to=occurred_to,
        category=category if effective_direction else normalize_cashflow_category(category) if category else None,
        effective_direction=effective_direction,
        sort_desc=sort_desc,
        limit=limit,
        offset=offset,
        user=user,
    )
    return StudioSummaryOut(
        items=_cashflow_outputs(db, result["items"], user=user),
        income=result["income"],
        expense=result["expense"],
        net=result["net"],
        count=result["count"],
        count_in=result["count_in"],
        count_out=result["count_out"],
    )


@router.get("/cashflows", response_model=CashflowListOut)
def list_cashflows(
    include_proof_issues: bool = False,
    include_proof_hint: bool = False,
    include_proof_files: bool = False,
    flow_no: str | None = Query(default=None, min_length=1, max_length=32),
    pool_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    order_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    direction: str | None = Query(default=None),
    balance_flows: bool = False,
    exclude_transfers: bool = False,
    occurred_from: date | None = Query(default=None),
    occurred_to: date | None = Query(default=None),
    ledger_type: str | None = Query(default=None),
    accounting_attribute: str | None = Query(default=None),
    category: str | None = Query(default=None),
    created_by: str | None = Query(default=None),
    proof_exception: bool = False,
    keyword: str | None = Query(default=None),
    sort_desc: bool = Query(default=True),
    limit: int = Query(default=100, ge=1, le=2000),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    user: CurrentUser = read_access,
) -> CashflowListOut:
    empty = CashflowListOut(
        items=[], total=0, total_in=Decimal("0"), total_out=Decimal("0"), count_in=0, count_out=0,
    )
    filters = _cashflow_filters(locals())
    if visible_pool_ids(user, pool_id=pool_id) == []:
        return empty

    issues = {}
    if proof_exception:
        issues = {row["flow_no"]: row["issues"] for row in proof_checks(db, user)}
        filters["proof_numbers"] = list(issues)
    conditions = (Cashflow.flow_no == flow_no,) if flow_no is not None else ()
    # 账户、订单归属及账簿已由列表统一限制，附件还要求资金读取权限。
    can_read_proofs = user.has(PERM_FINANCE_READ)
    page = cashflow_page(
        db, conditions=conditions, sort_desc=sort_desc, limit=limit, offset=offset,
        include_proof_hint=include_proof_hint and can_read_proofs,
        include_proof_files=include_proof_files and can_read_proofs, **filters,
    )
    if not proof_exception and include_proof_issues and can_check(user):
        numbers = {row["flow_no"] for row in page["items"]}
        issues = {row["flow_no"]: row["issues"] for row in proof_checks(db, user, flow_numbers=numbers)}
    items = _cashflow_outputs(db, page["items"], user=user)
    for item in items:
        item.proof_issues = issues.get(item.flow_no)
        if item.proof_files:
            item.can_edit_proof = can_edit_cashflow_proof(user, item.source_type, item.ledger_type, item.category,
                                                         item.direction, item.entry_source)
    if flow_no and len(items) == 1:
        attach_transfer_peer(db, items[0], user)
    return CashflowListOut(
        items=items, total=page["count"],
        total_in=page["income"], total_out=page["expense"],
        count_in=page["count_in"], count_out=page["count_out"],
    )


@router.get("/cashflows/totals", response_model=CashflowTotalsOut)
def list_cashflow_totals(
    pool_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    order_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    direction: str | None = Query(default=None),
    balance_flows: bool = False,
    exclude_transfers: bool = False,
    occurred_from: date | None = Query(default=None),
    occurred_to: date | None = Query(default=None),
    ledger_type: str | None = Query(default=None),
    accounting_attribute: str | None = Query(default=None),
    category: str | None = Query(default=None),
    created_by: str | None = Query(default=None),
    proof_exception: bool = False,
    keyword: str | None = Query(default=None),
    db: Session = Depends(get_db),
    user: CurrentUser = read_access,
) -> CashflowTotalsOut:
    """只返回流水合计，供筛选变更时刷新统计卡，不下载分页明细。"""
    filters = _cashflow_filters(locals())
    if visible_pool_ids(user, pool_id=pool_id) == []:
        return CashflowTotalsOut()
    if proof_exception:
        filters["proof_numbers"] = [row["flow_no"] for row in proof_checks(db, user)]
    total_in, total_out = cashflow_totals(db, **filters)
    return CashflowTotalsOut(total_in=total_in, total_out=total_out)


@router.get("/cashflows/export.csv")
def export_cashflows_csv(
    pool_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    order_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    direction: str | None = Query(default=None),
    balance_flows: bool = False,
    exclude_transfers: bool = False,
    occurred_from: date | None = Query(default=None),
    occurred_to: date | None = Query(default=None),
    ledger_type: str | None = Query(default=None),
    accounting_attribute: str | None = Query(default=None),
    category: str | None = Query(default=None),
    created_by: str | None = Query(default=None),
    proof_exception: bool = False,
    keyword: str | None = Query(default=None),
    sort_desc: bool = Query(default=True),
    db: Session = Depends(get_db),
    user: CurrentUser = read_access,
    _exporter: CurrentUser = require_permissions(PERM_CASHFLOW_EXPORT),
) -> Response:
    can_read = visible_pool_ids(user, pool_id=pool_id) != []
    filters = _cashflow_filters(locals())
    output = SpooledTemporaryFile(max_size=1024 * 1024, mode="w+b")
    offset = 0
    total = None
    try:
        # 鉴权已经使用请求事务，不能在其中途更改隔离级别；独立只读事务固定导出快照。
        bind = db.get_bind()
        engine = bind.engine if isinstance(bind, Connection) else bind
        with engine.connect().execution_options(isolation_level="REPEATABLE READ", postgresql_readonly=True) as connection:
            with Session(bind=connection, autoflush=False) as snapshot:
                inherit_team(db, snapshot)
                if proof_exception:
                    filters["proof_numbers"] = [row["flow_no"] for row in proof_checks(snapshot, user)]
                while True:
                    items, total = finance_list_cashflows(
                        snapshot, limit=CASHFLOW_EXPORT_BATCH_SIZE, offset=offset, sort_desc=sort_desc,
                        snapshot_total=total, **filters,
                    ) if can_read else ([], 0)
                    rows = [item.model_dump() for item in _cashflow_outputs(snapshot, items, user=user)]
                    for row, item in zip(rows, items, strict=True):
                        row["pool_name"] = item["pool_name"] or f"账户 {row['pool_id']}"
                        if row.get("is_reclassification"):
                            row["note"] = f"押金损失重分类 {row['amount']} 元，不重复扣款。{row.get('note') or ''}"
                    csv_text, meta = build_list_csv(
                        snapshot, "CASHFLOW", rows, include_header=offset == 0,
                    )
                    output.write(csv_text.encode("utf-8"))
                    offset += len(rows)
                    if not rows or offset >= total:
                        break
        record_audit(
            db, action=AuditAction.LIST_EXPORT, entity_type="list_export", entity_id="CASHFLOW",
            actor=user.username, after={"rows": offset, "column_count": meta["column_count"]},
        )
        output.seek(0)
    except Exception:
        output.close()
        raise

    def stream():
        try:
            yield from output
        finally:
            output.close()

    filename = f"资金流水-{date.today().isoformat()}.csv"
    return StreamingResponse(stream(), media_type=CSV_MEDIA_TYPE,
                             headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"})
