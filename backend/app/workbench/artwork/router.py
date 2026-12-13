"""工作台 AI作图：员工共享读取和幂等写入。"""
from hashlib import sha256
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Form, Header, Query, UploadFile
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, NotFound
from app.core.schemas import RequestModel
from app.core.security import CurrentUser, PERM_ARTWORK_USE
from app.domain.artwork import ArtworkAsset, ArtworkConfig, ArtworkJob
from app.settings.auth.session import require_permissions
from app.workbench.artwork import assets, jobs

router = APIRouter(prefix="/artwork", tags=["AI作图"])
DB = Annotated[Session, Depends(get_db)]
Actor = Annotated[CurrentUser, require_permissions(PERM_ARTWORK_USE)]
Key = Annotated[str, Header(alias="Idempotency-Key")]
Ids = Annotated[list[int], Field(min_length=1)]


class FileDigest(RequestModel):
    purpose: str
    digest: str


class Sample(RequestModel):
    reference_asset_id: int
    paired_asset_ids: list[int] = Field(default_factory=list)


class Instructions(RequestModel):
    instructions: str = Field(default="", max_length=1000)


class Generate(Instructions):
    asset_ids: Ids


class Revision(RequestModel):
    expected_revision: int


class Supplement(Revision):
    asset_ids: Ids


@router.get("/runtime")
def runtime(db: DB, user: Actor):
    config = jobs.active_config(db)
    return {"provider": config.endpoint if config else None, "game_id": jobs.game_id(db), "game": "王者荣耀", "max_bytes": assets.MAX_BYTES,
            "mode": config.mode if config else None, "status": jobs.initial_status(db, config)}


@router.post("/assets", status_code=201)
def upload(db: DB, user: Actor, key: Key, file: UploadFile,
           purpose: Annotated[Literal["ACCOUNT", "REFERENCE", "PAIRED"], Form()]):
    data = file.file.read(assets.MAX_BYTES + 1)
    digest = FileDigest(purpose=purpose, digest=sha256(data).hexdigest())
    return jobs.write(db, user, key, "artwork.upload", digest,
                      lambda: assets.save_asset(db, data, purpose, user.id, user.username).id)


@router.get("/assets/{asset_id}/content")
def picture(asset_id: int, db: DB, user: Actor,
            variant: Literal["original", "preview"] = "original", download: bool = False):
    item = db.get(ArtworkAsset, asset_id)
    if not item or (not item.shared and item.owner_id != user.id):
        raise NotFound("图片不存在")
    return assets.content(item, variant == "preview", download)


@router.post("/samples", status_code=201)
def learn(payload: Sample, db: DB, user: Actor, key: Key):
    ids = [payload.reference_asset_id, *payload.paired_asset_ids]
    return jobs.write(db, user, key, "artwork.learn", payload, lambda: jobs.create_job(db, user, "LEARN", ids))


@router.post("/jobs", status_code=201)
def generate(payload: Generate, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, "artwork.generate", payload, lambda: jobs.create_job(
        db, user, "GENERATE", payload.asset_ids, payload.instructions))


def summary(job: ArtworkJob, mode: str | None):
    return {"id": job.id, "kind": job.kind, "mode": mode, "created_at": job.created_at,
            "created_by": job.created_by, "status": job.status, "step": job.step, "revision": job.revision,
            "preview_id": job.output_id if job.status == "SUCCEEDED" and job.output_id else job.inputs[0],
            "error": job.error, "recovery": job.recovery}


def listing(db: Session, kind: str, status: str, offset: int, limit: int):
    filters = [ArtworkJob.kind == kind]
    if status == "PENDING":
        filters.append(ArtworkJob.status.in_(["WAITING_CONFIG", "WAITING_DEVICE", "QUEUED"]))
    elif status:
        filters.append(ArtworkJob.status == status)
    total = db.scalar(select(func.count()).select_from(ArtworkJob).where(*filters))
    rows = db.execute(select(ArtworkJob, ArtworkConfig.mode).outerjoin(ArtworkConfig).where(
        *filters).order_by(ArtworkJob.id.desc()).offset(offset).limit(limit))
    return {"items": [summary(*row) for row in rows], "total": total, "limit": limit, "offset": offset}


@router.get("/samples")
def samples(db: DB, user: Actor, status: str = "", offset: int = Query(0, ge=0), limit: int = Query(24, ge=1, le=100)):
    return listing(db, "LEARN", status, offset, limit)


@router.get("/jobs")
def works(db: DB, user: Actor, status: str = "", offset: int = Query(0, ge=0), limit: int = Query(24, ge=1, le=100)):
    return listing(db, "GENERATE", status, offset, limit)


@router.get("/jobs/{job_id}")
@router.get("/samples/{job_id}")
@router.get("/works/{job_id}")
def detail(job_id: int, db: DB, user: Actor):
    job = jobs.get_job(db, job_id)
    config = db.get(ArtworkConfig, job.config_id) if job.config_id else None
    versions = db.scalars(select(ArtworkJob.id).where(
        ArtworkJob.series_id == job.series_id, ArtworkJob.kind == "GENERATE",
        ArtworkJob.status == "SUCCEEDED").order_by(ArtworkJob.id)).all()
    return {**summary(job, config.mode if config else None), "inputs": job.inputs,
            "instructions": job.instructions, "versions": versions, "source_id": job.source_id,
            "output_id": job.output_id if job.status == "SUCCEEDED" else None,
            "result": job.result if job.status in ("SUCCEEDED", "NEEDS_INPUT") else {}}


@router.post("/jobs/{job_id}/retry")
def retry(job_id: int, payload: Revision, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, f"artwork.retry.{job_id}", payload,
                      lambda: jobs.resume(db, user, job_id, payload.expected_revision, None))


@router.post("/jobs/{job_id}/supplement")
def supplement(job_id: int, payload: Supplement, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, f"artwork.supplement.{job_id}", payload,
                      lambda: jobs.resume(db, user, job_id, payload.expected_revision, payload.asset_ids))


def completed(db: Session, job_id: int):
    job = jobs.get_job(db, job_id)
    if job.kind != "GENERATE" or job.status != "SUCCEEDED" or not job.output_id:
        raise Conflict("作品尚未生成")
    return job


@router.post("/works/{job_id}/regenerate", status_code=201)
def regenerate(job_id: int, payload: Instructions, db: DB, user: Actor, key: Key):
    job = completed(db, job_id)
    return jobs.write(db, user, key, f"artwork.regenerate.{job_id}", payload,
                      lambda: jobs.create_job(db, user, "GENERATE", job.inputs, payload.instructions, job))


@router.post("/works/{job_id}/learn", status_code=201)
def from_work(job_id: int, db: DB, user: Actor, key: Key):
    job = completed(db, job_id)
    return jobs.write(db, user, key, f"artwork.from_work.{job_id}", RequestModel(),
                      lambda: jobs.create_job(db, user, "LEARN", [job.output_id, *job.inputs], source=job))
