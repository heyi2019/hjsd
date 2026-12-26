"""分期合约导出入口、权限与审计。"""

from datetime import date

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.orm import Session

from app.business.installments.queries.contracts import list_installments
from app.core.database import get_db
from app.core.security import CurrentUser, PERM_INSTALLMENT_EXPORT
from app.domain.enums import AuditAction
from app.settings.auth.session import require_permissions
from app.settings.lists.file_response import CSV_MEDIA_TYPE, XLSX_MEDIA_TYPE, file_response
from app.shared.audit import record_audit
from ._access import read_access
from ._filters import installment_filters
from ..exports.files import export_file
from .responses import installment_details

router = APIRouter(tags=["HS-01 分期合约"])


@router.get("/installments/export.csv")
@router.get("/installments/export.xlsx")
def export_installments_csv(
    request: Request,
    filters: dict = Depends(installment_filters),
    sort_desc: bool = Query(default=False),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
    _exporter: CurrentUser = require_permissions(PERM_INSTALLMENT_EXPORT),
) -> Response:
    """按列表可见范围导出分期合约和明细。"""
    today = date.today()
    items = list_installments(
        db,
        as_of=today, **filters,
        sort_desc=sort_desc,
        user=_user,
    )
    is_workbook = request.url.path.endswith(".xlsx")
    outputs = installment_details(db, items, _user, for_export=True, as_of=today)
    content, meta = export_file(db, outputs, _user, is_workbook=is_workbook)
    record_audit(
        db,
        action=AuditAction.LIST_EXPORT,
        entity_type="list_export",
        entity_id="INSTALLMENT",
        actor=_user.username,
        after={"rows": len(outputs), "column_count": meta["column_count"]},
    )
    return file_response(content, f"分期与回款-{today.isoformat()}.{'xlsx' if is_workbook else 'csv'}", XLSX_MEDIA_TYPE if is_workbook else CSV_MEDIA_TYPE)
