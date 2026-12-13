"""共享案例、作图版本和可重放写入。"""
from datetime import timedelta
from typing import Callable

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.artwork import ArtworkAsset, ArtworkConfig, ArtworkDevice, ArtworkJob
from app.domain.foundation import GameTypeOption
from app.shared.audit import record_audit
from app.shared.idempotency import complete_idempotency, reserve_idempotency


class Receipt(BaseModel):
    id: int


def write(db: Session, user: CurrentUser, key: str, scope: str, payload: BaseModel,
          operation: Callable[[], int]) -> dict:
    record, previous = reserve_idempotency(db, user_id=user.id, scope=scope, key=key, payload=payload)
    if previous is not None:
        return previous
    receipt = Receipt(id=operation())
    record_audit(db, action="ARTWORK_WRITE", entity_type="artwork", entity_id=receipt.id,
                 actor=user.username, after={"operation": scope})
    complete_idempotency(record, receipt)
    return receipt.model_dump()


def game_id(db: Session) -> int | None:
    return db.scalar(select(GameTypeOption.id).where(
        GameTypeOption.is_active.is_(True), GameTypeOption.name == "王者荣耀"))


def active_config(db: Session) -> ArtworkConfig | None:
    return db.scalar(select(ArtworkConfig).where(ArtworkConfig.active.is_(True)))


def online(device: ArtworkDevice | None) -> bool:
    return bool(device and not device.revoked and device.seen_at
                and device.seen_at >= now_second() - timedelta(seconds=90))


def initial_status(db: Session, config: ArtworkConfig | None) -> str:
    if not config:
        return "WAITING_CONFIG"
    if config.mode == "LOCAL" and not online(db.get(ArtworkDevice, config.device_id)):
        return "WAITING_DEVICE"
    return "QUEUED"


def attach(db: Session, user: CurrentUser, ids: list[int], kind: str) -> None:
    if not ids or len(set(ids)) != len(ids):
        raise Validation("请检查空白或重复的图片")
    assets = {a.id: a for a in db.scalars(select(ArtworkAsset).where(
        ArtworkAsset.id.in_(ids)).order_by(ArtworkAsset.id).with_for_update())}
    if sum(a.width * a.height for a in assets.values()) > 100_000_000:
        raise Validation("单个任务最多处理 1 亿像素，请分批或压缩图片")
    for index, asset_id in enumerate(ids):
        asset = assets.get(asset_id)
        if not asset or (not asset.shared and asset.owner_id != user.id):
            raise NotFound("图片不存在")
        allowed = {"ACCOUNT"} if kind == "GENERATE" else (
            {"REFERENCE", "OUTPUT"} if index == 0 else {"PAIRED", "ACCOUNT"})
        if asset.purpose not in allowed or (asset.purpose == "OUTPUT" and not asset.shared):
            raise Validation("图片用途与提交内容不一致")
        asset.shared = True


def create_job(db: Session, user: CurrentUser, kind: str, ids: list[int], instructions: str = "",
               source: ArtworkJob | None = None) -> int:
    config = active_config(db)
    if kind == "GENERATE" and not config:
        raise Validation("请先在设置 → AI 配置 → AI作图中配置模型")
    attach(db, user, ids, kind)
    job = ArtworkJob(kind=kind, game_id=game_id(db), inputs=ids, instructions=instructions,
                     actor_id=user.id, created_by=user.username, updated_by=user.username,
                     config_id=config.id if config else None, status=initial_status(db, config),
                     source_id=source.id if source else None,
                     series_id=source.series_id if source and kind == "GENERATE" else None)
    db.add(job)
    db.flush()
    if not job.series_id:
        job.series_id = job.id
    return job.id


def get_job(db: Session, job_id: int, lock: bool = False) -> ArtworkJob:
    job = db.get(ArtworkJob, job_id, with_for_update=lock)
    if not job or job.kind not in ("GENERATE", "LEARN"):
        raise NotFound("未找到作图记录")
    return job


def resume(db: Session, user: CurrentUser, job_id: int, revision: int, ids: list[int] | None) -> int:
    job = get_job(db, job_id, True)
    if job.revision != revision:
        raise Conflict("记录已更新，请刷新")
    if ids is not None:
        if job.status != "NEEDS_INPUT" or job.kind != "GENERATE":
            raise Conflict("当前任务无需补图")
        attach(db, user, ids, job.kind)
        job.previous_inputs = [*job.previous_inputs, job.inputs]
        job.inputs = ids
        job.result = {}
    elif job.status != "FAILED" or job.recovery != "RETRY":
        raise Conflict("当前任务不能直接重试")
    job.status = initial_status(db, db.get(ArtworkConfig, job.config_id))
    job.error = job.recovery = job.step = ""
    job.revision += 1
    job.updated_by = user.username
    return job.id
