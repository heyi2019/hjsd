"""支付凭证核对及人工通知。"""
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from pydantic import Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.schemas import RequestModel
from app.core.security import CurrentUser
from app.settings.auth.session import require_permissions
from .proof_checks import Action, handle_proof, mark_proof_read, proof_check_page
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
    return {"total": proof_check_page(db, user, limit=0)[1]}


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
    rows, total = proof_check_page(db, user, reviewed=reviewed, issue=issue,
                                   flow_numbers={flow_no} if flow_no else None, offset=offset, limit=limit)
    return {"items": rows, "total": total}


@router.post("/{flow_no}", response_model=dict[str, bool])
def process_proof(
    flow_no: str, payload: ProofAction, db: Session = Depends(get_db),
    user: CurrentUser = require_permissions("finance.read", "reconciliation.read", "reconciliation.resolve"),
):
    handle_proof(db, user, flow_no, payload.action, payload.version, payload.reason)
    return {"ok": True}


class ProofRead(RequestModel):
    version: str = Field(pattern="^[0-9a-f]{64}$")
    reviewed: bool = False


@router.post("/{flow_no}/read", response_model=dict[str, bool | datetime])
def read_proof(
    flow_no: str, payload: ProofRead, db: Session = Depends(get_db),
    user: CurrentUser = require_permissions("finance.read", "reconciliation.read", "reconciliation.resolve"),
):
    read_at = mark_proof_read(db, user, flow_no, payload.version, payload.reviewed)
    return {"ok": True, "read_at": read_at}
