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
from app.settings.ai_configuration.model_selection import resolve
from app.shared.audit import record_audit
from app.workbench.artwork.description_training import KIND as DESCRIPTION_SAMPLE, apply_training
from app.workbench.artwork.listing.listing_sections import grouped_listing, with_details
from app.workbench.artwork.catalog import catalog_index
from app.workbench.artwork.listing.listing_text import format_listing, listing_parts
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
        allowed = {"ACCOUNT"} if kind in ("GENERATE", "DESCRIBE") else (
            {"REFERENCE", "OUTPUT"} if index == 0 else {"PAIRED", "ACCOUNT"})
        if asset.purpose not in allowed or (asset.purpose == "OUTPUT" and not asset.shared):
            raise Validation("图片用途与提交内容不一致")
        asset.shared = True


def create_job(db: Session, user: CurrentUser, kind: str, ids: list[int], instructions: str = "",
               source: ArtworkJob | None = None) -> int:
    config = resolve(db, "description" if kind == "DESCRIBE" else "artwork", user.username)
    if kind in ("GENERATE", "DESCRIBE") and not config:
        raise Validation("请先在设置 → AI 配置 → AI 接入中配置模型")
    attach(db, user, ids, kind)
    job = ArtworkJob(kind=kind, game_id=game_id(db), inputs=ids, instructions=instructions,
                     actor_id=user.id, created_by=user.username, updated_by=user.username,
                     config_id=config.id if config else None, status=initial_status(db, config),
                     source_id=source.id if source else None,
                     series_id=source.series_id if source and kind in ("GENERATE", "DESCRIBE") else None)
    db.add(job)
    db.flush()
    if not job.series_id:
        job.series_id = job.id
    return job.id


def get_job(db: Session, job_id: int, lock: bool = False) -> ArtworkJob:
    job = db.get(ArtworkJob, job_id, with_for_update=lock)
    if not job or job.kind not in ("GENERATE", "DESCRIBE", "LEARN"):
        raise NotFound("未找到作图记录")
    return job


def resume(db: Session, user: CurrentUser, job_id: int, revision: int, ids: list[int] | None) -> int:
    job = get_job(db, job_id, True)
    if job.revision != revision:
        raise Conflict("记录已更新，请刷新")
    if ids is not None:
        if job.status != "NEEDS_INPUT" or job.kind not in ("GENERATE", "DESCRIBE"):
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


def save_description(db: Session, user: CurrentUser, job_id: int, revision: int, text: str) -> int:
    job = get_job(db, job_id, True)
    if job.kind not in ("GENERATE", "DESCRIBE") or job.status != "SUCCEEDED":
        raise Conflict("仅可编辑已完成作品的账号描述")
    if job.revision != revision:
        raise Conflict("账号描述已更新，请保留草稿并核对最新内容")
    if not text.strip():
        raise Validation("账号描述不能为空")
    job.result = {**job.result, "description": text.strip(), "description_editor": user.username}
    job.updated_by = user.username
    job.revision += 1
    return job.id


def create_text_job(db: Session, user: CurrentUser, text: str, use_model: bool, source: ArtworkJob | None, details: dict) -> int:
    text = text.strip()
    if any(ord(c) < 32 and c not in "\n\t\r" for c in text):
        raise Validation("请使用纯文本")
    details = {key: value.strip() for key, value in details.items() if value.strip()}
    if any(any(ord(c) < 32 for c in v) for v in details.values()):
        raise Validation("请检查补充资料中的换行或控制字符")
    game = game_id(db)
    grouped = grouped_listing(text, details)
    parts = listing_parts(text)
    if not parts:
        raise Validation("请填写账号配置或卖点")
    if grouped:
        description, warnings = grouped
        use_model = False
    else:
        description = format_listing(parts, catalog=catalog_index(db, game)[1])
        warnings = []
        if details.get("server"):
            description = details["server"] + "\n" + description
    description = with_details(description, details)
    if len(description) > 2000:
        raise Validation("整理后的描述超过 2000 字，请精简原文")
    config = resolve(db, "description", user.username) if use_model else None
    if use_model and not config:
        raise Validation("请先配置模型或取消 AI 辅助")
    result = {"listing_details": details}
    if not config:
        result.update(description=description, summary="已按原文整理", warnings=warnings)
    job = ArtworkJob(kind="DESCRIBE", game_id=game, inputs=[], instructions=text,
                     actor_id=user.id, created_by=user.username, updated_by=user.username,
                     config_id=config.id if config else None, status=initial_status(db, config) if config else "SUCCEEDED",
                     result=result,
                     source_id=source.id if source else None, series_id=source.series_id if source else None)
    if not config:
        apply_training(db, job)
    db.add(job)
    db.flush()
    if not job.series_id:
        job.series_id = job.id
    return job.id

def review_sample(db, user, sample_id: int, revision: int, enabled: bool, *, layout: bool) -> int:
    sample = db.get(ArtworkJob, sample_id, with_for_update=True)
    if not sample or sample.kind != ("LEARN" if layout else DESCRIPTION_SAMPLE):
        raise NotFound("未找到学习样本")
    if sample.status != "SUCCEEDED" or sample.revision != revision:
        raise Conflict("样本未完成或已更新，请刷新后重试")
    state = "approved" if enabled else "withdrawn"
    record_audit(db, action="ARTWORK_REVIEW", entity_type="artwork_job", entity_id=sample_id,
                 actor=user.username, before={"enabled": sample.result.get("enabled", True)},
                 after={"review": state, "enabled": enabled})
    sample.result = {**sample.result, "enabled": enabled, "review": state}
    sample.revision += 1
    sample.updated_by = user.username
    return sample.id
