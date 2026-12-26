"""作图用量与待核对调用。"""
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict
from app.core.security import CurrentUser
from app.domain.artwork import ArtworkCall, ArtworkConfig, ArtworkDevice, ArtworkJob
from app.shared.audit import record_audit
from .schemas import Reconcile


def usage(db: Session, user: CurrentUser, offset: int = 0):
    rows = db.execute(select(ArtworkCall, ArtworkJob.kind, ArtworkConfig.mode)
                      .join(ArtworkJob, ArtworkCall.job_id == ArtworkJob.id)
                      .join(ArtworkConfig, ArtworkJob.config_id == ArtworkConfig.id)
                      .order_by(ArtworkCall.id.desc()).offset(offset).limit(50))
    items = [{"job_id": c.job_id, "kind": kind, "mode": mode, "status": c.status,
              "stage": c.stage, "model": c.model, "created_at": c.created_at, "usage": c.usage}
             for c, kind, mode in rows]
    totals = {}
    unknown = 0
    for item in items:
        measured = item["usage"]
        if "cost" not in measured:
            unknown += 1
            continue
        group = measured["source"] + " " + measured["currency"]
        totals[group] = totals.get(group, Decimal(0)) + Decimal(measured["cost"])
    return {"items": items, "unknown": unknown, "totals": {k: format(v, "f") for k, v in totals.items()}}


def pending(db: Session, user: CurrentUser):
    jobs = db.scalars(select(ArtworkJob).where(ArtworkJob.recovery == "RECONCILE").order_by(ArtworkJob.id.desc()))
    return [{"id": j.id, "error": j.error, "kind": j.kind, "attempt": j.attempt, "revision": j.revision,
             "calls": [{"id": c.id, "status": c.status, "stage": c.stage, "model": c.model, "created": c.created_at}
                       for c in db.scalars(select(ArtworkCall).where(ArtworkCall.job_id == j.id,
                                                                    ArtworkCall.attempt == j.attempt))]}
            for j in jobs]


def reconcile(job_id: int, payload: Reconcile, db: Session, user: CurrentUser):
    job = db.get(ArtworkJob, job_id, with_for_update=True)
    if not job or job.recovery != "RECONCILE" or job.revision != payload.expected_revision:
        raise Conflict("任务核对状态已经变化")
    config = db.get(ArtworkConfig, job.config_id)
    if config.device_id and db.get(ArtworkDevice, config.device_id).revoked:
        raise Conflict("设备已撤销，请使用新配置重新提交")
    job.recovery = "RETRY" if job.kind != "TEST" else ""
    job.error = "已人工核对，允许重新提交"
    job.lease_hash = None
    job.revision += 1
    record_audit(db, action="ARTWORK_RECONCILE", actor=user.username, entity_type="artwork_job",
                 entity_id=job.id, reason=payload.reason, after={"revision": job.revision})
    return {"id": job.id}
