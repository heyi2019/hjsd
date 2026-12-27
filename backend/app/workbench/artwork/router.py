"""工作台 AI作图：员工共享读取和幂等写入。"""
from hashlib import sha256
from typing import Annotated, Literal

from fastapi.responses import FileResponse
from fastapi import APIRouter, Depends, Form, Header, Query, UploadFile
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.settings.ai_configuration.model_selection import resolve
from app.core.database import get_db
from app.core.errors import Conflict, NotFound
from app.core.schemas import RequestModel
from app.core.security import CurrentUser, PERM_ARTWORK_USE
from app.domain.artwork import ArtworkAsset, ArtworkConfig, ArtworkJob
from app.settings.auth.session import require_permissions
from app.workbench.artwork import assets, description_training
from app.workbench.artwork.execution import jobs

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


class ListingDetails(RequestModel):
    price: str = Field(default="", max_length=16, pattern=r"^(?:[0-9]+(?:\.[0-9]{1,2})?)?$")
    code: str = Field(default="", max_length=40)
    server: str = Field(default="", max_length=40)
    camp: str = Field(default="", max_length=20, pattern=r"^[0-9]*$")
    closing: str = Field(default="", max_length=120)


class ListingText(RequestModel):
    details: ListingDetails = Field(default_factory=ListingDetails)
    text: str = Field(min_length=1, max_length=2000)
    use_model: bool = False
    source_id: int | None = Field(default=None, gt=0)


class DescriptionEdit(Revision):
    description: str = Field(min_length=1, max_length=2000)


class Supplement(Revision):
    asset_ids: Ids


class DescriptionPair(RequestModel):
    original: str = Field(min_length=1, max_length=2000)
    target: str = Field(min_length=1, max_length=2000)


class TrainingState(Revision):
    enabled: bool


@router.get("/description-training", response_model=dict[str, object])
def training_list(db: DB, user: Actor, offset: int = Query(0, ge=0), limit: int = Query(10, ge=1, le=100)):
    conditions = (ArtworkJob.kind == description_training.KIND, ArtworkJob.game_id == jobs.game_id(db))
    rows = db.scalars(select(ArtworkJob).where(*conditions).order_by(ArtworkJob.id.desc()).offset(offset).limit(limit))
    return {"total": db.scalar(select(func.count()).select_from(ArtworkJob).where(*conditions)),
            "items": [dict(id=row.id, revision=row.revision, created_by=row.created_by, original=row.instructions,
                           **row.result) for row in rows]}


@router.post("/description-training", status_code=201, response_model=jobs.Receipt)
def train_description(payload: DescriptionPair, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, "artwork.description.train", payload,
                      lambda: description_training.train(db, user, jobs.game_id(db), payload.original, payload.target))


@router.post("/description-training/{sample_id}/state", response_model=jobs.Receipt)
def training_state(sample_id: int, payload: TrainingState, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, f"artwork.description.state.{sample_id}", payload,
                      lambda: jobs.review_sample(db, user, sample_id, payload.expected_revision, payload.enabled, layout=False))


@router.post("/samples/{sample_id}/state", response_model=jobs.Receipt)
def sample_state(sample_id: int, payload: TrainingState, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, f"artwork.sample.state.{sample_id}", payload,
                      lambda: jobs.review_sample(db, user, sample_id, payload.expected_revision, payload.enabled, layout=True))


@router.get("/runtime", response_model=dict[str, object])
def runtime(db: DB, user: Actor, describe: bool = False):
    config = resolve(db, "description" if describe else "artwork")
    return {"provider": config.endpoint if config else None, "game_id": jobs.game_id(db), "game": "王者荣耀", "max_bytes": assets.MAX_BYTES,
            "mode": config.mode if config else None, "status": jobs.initial_status(db, config)}


@router.post("/assets", status_code=201, response_model=jobs.Receipt)
def upload(db: DB, user: Actor, key: Key, file: UploadFile,
           purpose: Annotated[Literal["ACCOUNT", "REFERENCE", "PAIRED"], Form()]):
    data = file.file.read(assets.MAX_BYTES + 1)
    digest = FileDigest(purpose=purpose, digest=sha256(data).hexdigest())
    return jobs.write(db, user, key, "artwork.upload", digest,
                      lambda: assets.save_asset(db, data, purpose, user.id, user.username).id)


@router.get("/assets/{asset_id}/content", response_class=FileResponse)
def picture(asset_id: int, db: DB, user: Actor,
            variant: Literal["original", "preview"] = "original", download: bool = False):
    item = db.get(ArtworkAsset, asset_id)
    if not item or (not item.shared and item.owner_id != user.id):
        raise NotFound("图片不存在")
    return assets.content(item, variant == "preview", download)


@router.post("/samples", status_code=201, response_model=jobs.Receipt)
def learn(payload: Sample, db: DB, user: Actor, key: Key):
    ids = [payload.reference_asset_id, *payload.paired_asset_ids]
    return jobs.write(db, user, key, "artwork.learn", payload, lambda: jobs.create_job(db, user, "LEARN", ids))


@router.post("/jobs", status_code=201, response_model=jobs.Receipt)
def generate(payload: Generate, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, "artwork.generate", payload, lambda: jobs.create_job(
        db, user, "GENERATE", payload.asset_ids, payload.instructions))


@router.post("/descriptions", status_code=201, response_model=jobs.Receipt)
def describe(payload: Generate, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, "artwork.describe", payload, lambda: jobs.create_job(
        db, user, "DESCRIBE", payload.asset_ids, payload.instructions))


@router.post("/descriptions/text", status_code=201, response_model=jobs.Receipt)
def from_text(payload: ListingText, db: DB, user: Actor, key: Key):
    source = jobs.get_job(db, payload.source_id) if payload.source_id else None
    if source and (source.kind != "DESCRIBE" or source.status != "SUCCEEDED"
                   or (source.inputs and not source.result.get("extracted_text"))):
        raise Conflict("只能从已完成的原文或图片清单创建新版本")
    return jobs.write(db, user, key, "artwork.text", payload,
                      lambda: jobs.create_text_job(db, user, payload.text, payload.use_model, source, payload.details.model_dump()))


@router.post("/works/{job_id}/description", response_model=jobs.Receipt)
def edit_description(job_id: int, payload: DescriptionEdit, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, f"artwork.description.{job_id}", payload,
                      lambda: jobs.save_description(db, user, job_id, payload.expected_revision, payload.description))


def summary(job: ArtworkJob, mode: str | None):
    return {"id": job.id, "kind": job.kind, "mode": mode, "created_at": job.created_at,
            "review": job.result.get("review") if job.kind == "LEARN" else None,
            "created_by": job.created_by, "status": job.status, "step": job.step, "revision": job.revision,
            "preview_id": job.output_id if job.status == "SUCCEEDED" and job.output_id else (job.inputs[0] if job.inputs else None),
            "description_preview": (job.result.get("description") or "")[:120] if job.kind == "DESCRIBE" and job.status == "SUCCEEDED" else "",
            "error": job.error, "recovery": job.recovery}


def listing(db: Session, kind: str | None, status: str, offset: int, limit: int):
    filters = [ArtworkJob.kind.in_(("GENERATE", "DESCRIBE")) if kind is None else ArtworkJob.kind == kind]
    if status == "PENDING":
        filters.append(ArtworkJob.status.in_(["WAITING_CONFIG", "WAITING_DEVICE", "QUEUED"]))
    elif status:
        filters.append(ArtworkJob.status == status)
    total = db.scalar(select(func.count()).select_from(ArtworkJob).where(*filters))
    rows = db.execute(select(ArtworkJob, ArtworkConfig.mode).outerjoin(ArtworkConfig).where(
        *filters).order_by(ArtworkJob.id.desc()).offset(offset).limit(limit))
    return {"items": [summary(*row) for row in rows], "total": total, "limit": limit, "offset": offset}


@router.get("/samples", response_model=dict[str, object])
def samples(db: DB, user: Actor, status: str = "", offset: int = Query(0, ge=0), limit: int = Query(24, ge=1, le=100)):
    return listing(db, "LEARN", status, offset, limit)


@router.get("/jobs", response_model=dict[str, object])
def works(db: DB, user: Actor, kind: Literal["GENERATE", "DESCRIBE"] | None = None,
          status: str = "", offset: int = Query(0, ge=0), limit: int = Query(24, ge=1, le=100)):
    return listing(db, kind, status, offset, limit)


@router.get("/jobs/{job_id}", response_model=dict[str, object])
@router.get("/samples/{job_id}", response_model=dict[str, object])
@router.get("/works/{job_id}", response_model=dict[str, object])
def detail(job_id: int, db: DB, user: Actor):
    job = jobs.get_job(db, job_id)
    config = db.get(ArtworkConfig, job.config_id) if job.config_id else None
    versions = db.scalars(select(ArtworkJob.id).where(
        ArtworkJob.series_id == job.series_id, ArtworkJob.kind == job.kind, ArtworkJob.kind != "LEARN",
        ArtworkJob.status == "SUCCEEDED").order_by(ArtworkJob.id)).all()
    return {**summary(job, config.mode if config else None), "inputs": job.inputs,
            "game_id": job.game_id, "instructions": job.instructions, "versions": versions, "source_id": job.source_id,
            "output_id": job.output_id if job.status == "SUCCEEDED" else None,
            "result": job.result if job.status in ("SUCCEEDED", "NEEDS_INPUT") else {}}


@router.post("/jobs/{job_id}/retry", response_model=jobs.Receipt)
def retry(job_id: int, payload: Revision, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, f"artwork.retry.{job_id}", payload,
                      lambda: jobs.resume(db, user, job_id, payload.expected_revision, None))


@router.post("/jobs/{job_id}/supplement", response_model=jobs.Receipt)
def supplement(job_id: int, payload: Supplement, db: DB, user: Actor, key: Key):
    return jobs.write(db, user, key, f"artwork.supplement.{job_id}", payload,
                      lambda: jobs.resume(db, user, job_id, payload.expected_revision, payload.asset_ids))


def completed(db: Session, job_id: int, allow_description: bool = False):
    job = jobs.get_job(db, job_id)
    if allow_description and job.kind == "DESCRIBE" and job.inputs and job.status == "SUCCEEDED":
        return job
    if job.kind != "GENERATE" or job.status != "SUCCEEDED" or not job.output_id:
        raise Conflict("作品尚未生成")
    return job


@router.post("/works/{job_id}/regenerate", status_code=201, response_model=jobs.Receipt)
def regenerate(job_id: int, payload: Instructions, db: DB, user: Actor, key: Key):
    job = completed(db, job_id, allow_description=True)
    return jobs.write(db, user, key, f"artwork.regenerate.{job_id}", payload,
                      lambda: jobs.create_job(db, user, job.kind, job.inputs, payload.instructions, job))


@router.post("/works/{job_id}/learn", status_code=201, response_model=jobs.Receipt)
def from_work(job_id: int, db: DB, user: Actor, key: Key):
    job = completed(db, job_id)
    return jobs.write(db, user, key, f"artwork.from_work.{job_id}", RequestModel(),
                      lambda: jobs.create_job(db, user, "LEARN", [job.output_id, *job.inputs], source=job))
