"""本地电脑独立身份。任务资源仅在有有效领取凭据时可读写。"""
from base64 import b64decode
from datetime import timedelta
from secrets import compare_digest, token_urlsafe
from typing import Annotated, Literal

from fastapi.responses import FileResponse
from fastapi import APIRouter, Depends, Header
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.team_scope import active_team_filter, bind_team
from app.core.database import get_db
from app.core.errors import PermissionDenied, Validation
from app.core.schemas import RequestModel
from app.core.time import now_second
from app.domain.artwork import ArtworkAsset, ArtworkConfig, ArtworkDevice, ArtworkJob
from app.shared.audit import record_audit
from app.workbench.artwork import assets
from app.workbench.artwork.execution import dispatch

router = APIRouter(prefix="/artwork-executor", tags=["本地作图执行端"])
DB = Annotated[Session, Depends(get_db)]
Lease = Annotated[str, Header(alias="X-Artwork-Lease")]


class Pair(RequestModel):
    code: str


class Call(RequestModel):
    key: str = Field(min_length=1, max_length=128)
    stage: str = Field(max_length=32)
    model: str = Field(max_length=120)
    status: Literal["PENDING", "COMPLETED", "FAILED", "UNKNOWN"]
    usage: dict


class Finish(RequestModel):
    result: dict
    output: str | None = Field(None, max_length=28_000_000)
    error: str = Field("", max_length=500)


def find_device(db: Session, token: str):
    device = db.scalar(select(ArtworkDevice).where(
        active_team_filter(ArtworkDevice.team_id),
        ArtworkDevice.token_hash == dispatch.digest(token), ArtworkDevice.revoked.is_(False)).with_for_update())
    if not device:
        raise PermissionDenied("无效的设备凭据")
    bind_team(db, device.team_id)
    return device


@router.post("/pair", response_model=dict[str, str])
def pair(db: DB, payload: Pair):
    device = find_device(db, payload.code)
    if not device.pair_until or device.pair_until <= now_second():
        raise PermissionDenied("配对码已过期")
    token = token_urlsafe(40)
    device.token_hash = dispatch.digest(token)
    device.pair_until = None
    device.seen_at = now_second()
    record_audit(db, action="ARTWORK_DEVICE_ACTIVE", entity_type="artwork_device", entity_id=device.id,
                 actor=f"device:{device.id}")
    return {"token": token}


def authenticated(db: DB, x_artwork_device: Annotated[str, Header()]):
    device = find_device(db, x_artwork_device)
    if device.pair_until is not None:
        raise PermissionDenied("设备尚未配对")
    device.seen_at = now_second()
    return device.id


Device = Annotated[int, Depends(authenticated)]


@router.post("/claim", response_model=dict[str, object])
def claim(db: DB, device: Device):
    return {"job": dispatch.claim(db, device)}


@router.get("/jobs/{job_id}/assets/{asset_id}", response_class=FileResponse)
def picture(db: DB, job_id: int, asset_id: int, device: Device, token: Lease):
    job = dispatch.lease(db, device, job_id, token)
    if asset_id not in job.inputs:
        raise PermissionDenied("图片未关联该任务")
    return assets.content(db.get(ArtworkAsset, asset_id))


@router.post("/jobs/{job_id}/references", response_model=dict[str, object])
def styles(db: DB, job_id: int, device: Device, token: Lease, count: int):
    job = dispatch.lease(db, device, job_id, token)
    if job.kind not in ("GENERATE", "DESCRIBE"):
        raise PermissionDenied("当前任务不能调用作图资料")
    return dispatch.references(db, job, count)


@router.post("/jobs/{job_id}/calls", response_model=dict[str, int])
def report(db: DB, job_id: int, device: Device, token: Lease, payload: Call):
    job = dispatch.lease(db, device, job_id, token)
    dispatch.report(db, job, **payload.model_dump())
    return {"id": job_id}


@router.post("/jobs/{job_id}/finish", response_model=dict[str, object])
def finish(db: DB, job_id: int, device: Device, token: Lease, payload: Finish):
    job = dispatch.lease(db, device, job_id, token)
    try:
        output = b64decode(payload.output, validate=True) if payload.output else None
    except ValueError as exc:
        raise Validation("成品编码错误") from exc
    return dispatch.finish(db, job, payload.result, output, payload.error)


@router.get("/jobs/{job_id}/receipt", response_model=dict[str, object])
def receipt(db: DB, job_id: int, device: Device, token: Lease):
    job = checked_attempt(db, job_id, device, token)
    return {"id": job.id, "status": job.status, "received": job.lease_until is None}


@router.post("/jobs/{job_id}/renew", response_model=dict[str, str])
def renew(db: DB, job_id: int, device: Device, token: Lease):
    job = checked_attempt(db, job_id, device, token)
    if job.lease_until is None or job.status not in ("RUNNING", "FAILED"):
        raise Validation("本次执行已结束")
    new_token = token_urlsafe(32)
    job.lease_hash = dispatch.digest(new_token)
    job.lease_until = now_second() + timedelta(minutes=5)
    job.status = "RUNNING"
    job.step = "成品等待回传"
    job.error = job.recovery = ""
    return {"lease": new_token}


def checked_attempt(db, job_id, device, token):
    job = db.get(ArtworkJob, job_id, with_for_update=True)
    if (not job or not job.config_id or not compare_digest(job.lease_hash or "", dispatch.digest(token))
            or db.get(ArtworkConfig, job.config_id).device_id != device):
        raise PermissionDenied("任务凭据已失效")
    return job
