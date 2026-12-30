"""支付凭证核对及人工通知。"""
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.schemas import RequestModel
from app.core.security import CurrentUser
from app.settings.auth.session import require_permissions
from .proof_checks import Action, handle_proof, proof_checks
from .reconciliation_schemas import ProofChecksOut, ProofCountOut

router = APIRouter(prefix="/reconciliations/proof-checks", tags=["支付凭证核对"])


class ProofAction(RequestModel):
    action: Action
    version: str = Field(pattern="^[0-9a-f]{64}$")
    reason: str = Field(default="", max_length=300)


@router.get("/count", response_model=ProofCountOut)
def proof_count(
    response: Response, db: Session = Depends(get_db),
    user: CurrentUser = require_permissions("finance.read", "reconciliation.read"),
):
    response.headers["Cache-Control"] = "no-store"
    return {"total": len(proof_checks(db, user))}


@router.get("", response_model=ProofChecksOut)
def list_proof_checks(
    response: Response, reviewed: bool = False,
    issue: Literal["mismatch", "unreadable", "duplicate", "missing"] | None = None,
    flow_no: str | None = Query(None, max_length=32),
    limit: int = Query(10, ge=1, le=100), offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions("finance.read", "reconciliation.read"),
):
    response.headers["Cache-Control"] = "no-store"
    rows = proof_checks(db, user, reviewed=reviewed)
    if issue:
        rows = [row for row in rows if issue in row["issues"]]
    if flow_no:
        rows = [row for row in rows if row["flow_no"] == flow_no]
    return {"items": rows[offset:offset + limit], "total": len(rows)}


@router.post("/{flow_no}", response_model=dict[str, bool])
def process_proof(
    flow_no: str, payload: ProofAction, db: Session = Depends(get_db),
    user: CurrentUser = require_permissions("finance.read", "reconciliation.read", "reconciliation.resolve"),
):
    handle_proof(db, user, flow_no, payload.action, payload.version, payload.reason)
    return {"ok": True}
