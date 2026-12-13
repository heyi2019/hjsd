"""AI作图环境配置、设备授权和用量查询。"""
from datetime import timedelta
from decimal import Decimal
from hashlib import sha256
from secrets import token_urlsafe
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, NotFound, Validation
from app.core.schemas import RequestModel
from app.core.security import CurrentUser, PERM_ARTWORK_CONFIGURE, PERM_ARTWORK_USAGE_READ, PERM_OPTION_SET_MANAGE
from app.core.time import now_second
from app.domain.artwork import ArtworkCall, ArtworkConfig, ArtworkDevice, ArtworkJob
from app.domain.options import OptionSet
from app.settings.ai_configuration import cipher
from app.settings.ai_model_selection import (
    DEEPSEEK, DEEPSEEK_V1, DEFAULT_MODEL, ENDPOINTS, SELECTION_CODE,
    catalog, describe_selection, disabled_models, model_key, resolve, save_version, selection, set_model_enabled,
)
from app.settings.auth.session import require_permissions
from app.settings.openai_network import router as network_router
from app.shared.audit import record_audit

router = APIRouter(prefix="/artwork-settings", tags=["AI作图配置"])
router.include_router(network_router)
DB = Annotated[Session, Depends(get_db)]
Manager = Annotated[CurrentUser, require_permissions(PERM_OPTION_SET_MANAGE, PERM_ARTWORK_CONFIGURE)]
Reader = Annotated[CurrentUser, require_permissions(PERM_OPTION_SET_MANAGE, PERM_ARTWORK_USAGE_READ)]


def bind_waiting_jobs(db, chosen):
    db.execute(update(ArtworkJob).where(ArtworkJob.status == "WAITING_CONFIG",
                                       ArtworkJob.config_id.is_(None)).values(
        status="WAITING_DEVICE" if chosen.device_id else "QUEUED", config_id=chosen.id))


class ModelSelection(RequestModel):
    revision: str
    acquisition: str
    artwork: str
    description: str
    finder: str = ""


@router.get("/model-selection")
def read_models(db: DB, user: Manager) -> dict:
    return describe_selection(db)


@router.put("/model-selection")
def save_models(payload: ModelSelection, db: DB, user: Manager) -> dict:
    db.execute(select(func.pg_advisory_xact_lock(15004061)))
    state = describe_selection(db)
    if state["revision"] != payload.revision:
        raise Conflict("模型配置已变更，请刷新后再保存")
    values = payload.model_dump(exclude={"revision"})
    if "finder" not in payload.model_fields_set:
        values["finder"] = state["values"]["finder"]
    for feature, key in values.items():
        if key and not any(c["value"] == key and feature in c["features"] for c in state["choices"]):
            raise Validation("请选择可用于该功能的模型")
    row, before = selection(db)
    if not row:
        row = OptionSet(code=SELECTION_CODE, label="功能模型", group="SYSTEM", editable=False, created_by=user.username)
        db.add(row)
    row.options = [values, *(row.options or [])[1:]]
    row.updated_by = user.username
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="ai_model_selection", entity_id=SELECTION_CODE,
                 actor=user.username, before=before, after=values)
    db.flush()
    if values["artwork"] != before["artwork"]:
        chosen = resolve(db, "artwork", user.username)
        if chosen:
            bind_waiting_jobs(db, chosen)
    return describe_selection(db)


class ProviderOut(BaseModel):
    reference: str | None = None
    id: int
    mode: Literal["LOCAL", "CLOUD"]
    endpoint: str
    model: str
    image_model: str
    device_id: int | None
    has_api_key: bool
    enabled: bool = True


class ConfigurationOut(BaseModel):
    revision: int
    mode: Literal["LOCAL", "CLOUD"]
    providers: dict[str, str]
    models: list[ProviderOut]
    default_id: int | None
    deepseek_model: str | None
    LOCAL: ProviderOut | None
    CLOUD: ProviderOut | None


class Configuration(RequestModel):
    mode: Literal["LOCAL", "CLOUD"]
    expected_revision: int
    edit_id: int | None = None
    activate: bool = True
    endpoint: str
    model: str = Field(min_length=1, max_length=120, pattern=r"^[a-zA-Z0-9._:/-]+$")
    image_model: str = Field(default="", max_length=120, pattern=r"^[a-zA-Z0-9._:/-]*$")
    api_key: SecretStr | None = None
    device_id: int | None = None


class DeviceIn(RequestModel):
    name: str = Field(min_length=1, max_length=64)


def current(db: Session, mode: str | None = None):
    query = select(ArtworkConfig).where(ArtworkConfig.endpoint != DEEPSEEK)
    if mode:
        query = query.where(ArtworkConfig.mode == mode)
    return db.scalar(query.order_by(ArtworkConfig.id.desc()).limit(1))


def describe(row):
    if not row:
        return None
    return {"id": row.id, "mode": row.mode, "endpoint": row.endpoint, "model": row.model,
            "image_model": row.image_model, "device_id": row.device_id, "has_api_key": bool(row.secret)}


@router.get("/configuration", response_model=ConfigurationOut)
def read(db: DB, user: Manager):
    last = current(db)
    active = db.scalar(select(ArtworkConfig).where(ArtworkConfig.active.is_(True)))
    models = catalog(db, include_disabled=True)
    disabled = disabled_models(selection(db)[0])
    return {"models": [dict(describe(item), reference=key, enabled=key not in disabled) for key, item in models.items() if item.id],
            "default_id": active.id if active else None, "revision": last.id if last else 0, "mode": last.mode if last else "CLOUD",
            "providers": ENDPOINTS, "deepseek_model": next((row.model for row in models.values() if row.endpoint == DEEPSEEK), None),
            "LOCAL": describe(current(db, "LOCAL")),
            "CLOUD": describe(current(db, "CLOUD"))}


class ModelStatus(RequestModel):
    enabled: bool


@router.put("/models/{config_id}/status", response_model=ConfigurationOut)
def change_model_status(config_id: int, payload: ModelStatus, db: DB, user: Manager):
    db.execute(select(func.pg_advisory_xact_lock(15004061)))
    set_model_enabled(db, config_id, payload.enabled, user.username)
    record_audit(db, action="ARTWORK_CONFIG", entity_type="artwork_config", entity_id=config_id,
                 actor=user.username, after={"enabled": payload.enabled})
    return read(db, user)


@router.put("/configuration", response_model=ConfigurationOut)
def configure(payload: Configuration, db: DB, user: Manager):
    db.execute(select(func.pg_advisory_xact_lock(15004061)))
    last = current(db)
    if (last.id if last else 0) != payload.expected_revision:
        raise Conflict("配置已变更，请刷新后再保存")
    if payload.endpoint not in ENDPOINTS:
        raise Validation("请选择已支持的服务商地址")
    models = catalog(db)
    target = next((item for item in models.values() if item.id == payload.edit_id), None) if payload.edit_id is not None else None
    if payload.edit_id is not None and not target:
        raise Conflict("模型已变更，请刷新后再编辑")
    if target and (target.mode != payload.mode or target.endpoint != payload.endpoint):
        raise Validation("更换服务商或执行方式请新增模型")
    active = db.scalar(select(ArtworkConfig).where(ArtworkConfig.active.is_(True)))
    activate = payload.activate or active is None or target is active
    if payload.endpoint == DEEPSEEK_V1:
        if payload.model not in (DEFAULT_MODEL, "deepseek-v4-pro") or payload.image_model:
            raise Validation("请选择支持的 DeepSeek 模型，不支持背景生图")
        if payload.mode == "CLOUD" and f"deepseek:{payload.model}" in models:
            raise Validation("该 DeepSeek 模型已配置，请在列表中编辑")
        if payload.model != DEFAULT_MODEL:
            if payload.activate or (active and target is active):
                raise Validation("纯文本模型不能作为作图和描述的默认模型")
            activate = False
    secret = None
    if payload.mode == "LOCAL":
        device = db.get(ArtworkDevice, payload.device_id) if payload.device_id else None
        if not device or device.revoked or device.pair_until:
            raise Validation("请选择已配对的电脑")
        if payload.api_key:
            raise Validation("本地密钥请在执行电脑上设置")
    else:
        previous = target or next((item for item in models.values()
                                   if item.mode == "CLOUD" and item.endpoint == payload.endpoint), None)
        if previous is None and payload.endpoint == DEEPSEEK_V1:
            previous = next((item for item in models.values() if item.endpoint == DEEPSEEK), None)
        if payload.api_key:
            key = payload.api_key.get_secret_value()
            if not key or len(key) > 512 or any(c.isspace() for c in key):
                raise Validation("请检查密钥格式")
            secret = cipher().encrypt(key.encode())
        elif previous:
            secret = previous.secret
        if not secret:
            raise Validation("首次配置或更换服务商时请填写 API Key")
    row = ArtworkConfig(mode=payload.mode, endpoint=payload.endpoint, model=payload.model,
                        image_model=payload.image_model, secret=secret, active=activate,
                        device_id=payload.device_id if payload.mode == "LOCAL" else None,
                        created_by=user.username, updated_by=user.username)
    reference = next((key for key, item in models.items() if item is target), None)
    disabled = disabled_models(selection(db)[0])
    if disabled and any(key in disabled and (key == model_key(row) or model_key(item) == model_key(row))
                        for key, item in catalog(db, include_disabled=True).items()):
        raise Validation("该模型已停用，请在列表中恢复")
    if reference or "activate" in payload.model_fields_set:
        if any(item is not target and (key == model_key(row) or model_key(item) == model_key(row))
               for key, item in models.items()):
            raise Validation("该模型已经存在，请在列表中编辑")
    if activate:
        db.execute(update(ArtworkConfig).where(ArtworkConfig.active.is_(True)).values(active=False))
    db.add(row)
    db.flush()
    if reference:
        save_version(db, reference, row.id, user.username)
    if activate and not selection(db)[1]["artwork"]:
        bind_waiting_jobs(db, row)
    record_audit(db, action="ARTWORK_CONFIG", entity_type="artwork_config", entity_id=row.id,
                 actor=user.username, after=describe(row))
    return read(db, user)


@router.get("/devices", response_model=list[dict[str, object]])
def devices(db: DB, user: Manager):
    return [{"id": d.id, "name": d.name, "paired": not d.pair_until,
             "online": bool(d.seen_at and d.seen_at >= now_second() - timedelta(seconds=90))}
            for d in db.scalars(select(ArtworkDevice).where(ArtworkDevice.revoked.is_(False)))]


@router.post("/devices", status_code=201, response_model=dict[str, object])
def pair(payload: DeviceIn, db: DB, user: Manager):
    code = token_urlsafe(32)
    device = ArtworkDevice(name=payload.name, token_hash=sha256(code.encode()).hexdigest(),
                           pair_until=now_second() + timedelta(minutes=10),
                           created_by=user.username, updated_by=user.username)
    db.add(device)
    db.flush()
    record_audit(db, action="ARTWORK_PAIR", entity_type="artwork_device", entity_id=device.id, actor=user.username)
    return {"code": code, "expires": device.pair_until}


@router.post("/devices/{device_id}/revoke", response_model=dict[str, int])
def revoke(device_id: int, db: DB, user: Manager):
    device = db.get(ArtworkDevice, device_id, with_for_update=True)
    if not device:
        raise NotFound("设备不存在")
    device.revoked = True
    device.updated_by = user.username
    db.execute(update(ArtworkJob).where(ArtworkJob.config_id.in_(select(ArtworkConfig.id).where(
        ArtworkConfig.device_id == device_id)), ArtworkJob.status.in_(["RUNNING", "WAITING_DEVICE", "QUEUED"])
    ).values(status="FAILED", error="设备授权已撤销", lease_hash=None, recovery="RECONCILE"))
    record_audit(db, action="ARTWORK_REVOKE", entity_type="artwork_device", entity_id=device.id, actor=user.username)
    return {"id": device.id}


@router.post("/tests", status_code=201, response_model=dict[str, int])
def test(db: DB, user: Manager, config_id: int | None = None):
    if config_id is not None:
        config = next((row for row in catalog(db).values() if row.id == config_id), None)
        if not config:
            raise Conflict("模型已变更，请刷新后再测试")
    else:
        config = db.scalar(select(ArtworkConfig).where(ArtworkConfig.active.is_(True)))
    if not config:
        raise Validation("请先保存配置")
    if config.device_id and not any(d["online"] and d["id"] == config.device_id for d in devices(db, user)):
        raise Conflict("本地电脑离线")
    job = ArtworkJob(kind="TEST", actor_id=user.id, status="QUEUED", config_id=config.id, inputs=[],
                     instructions="", created_by=user.username, updated_by=user.username)
    db.add(job)
    db.flush()
    record_audit(db, action="ARTWORK_TEST", entity_type="artwork_job", entity_id=job.id, actor=user.username)
    return {"id": job.id}


@router.get("/tests/{job_id}", response_model=dict[str, object])
def test_status(job_id: int, db: DB, user: Manager):
    job = db.get(ArtworkJob, job_id)
    if not job or job.kind != "TEST":
        raise NotFound("测试不存在")
    return {"status": job.status, "error": job.error, "result": job.result}


@router.get("/usage", response_model=dict[str, object])
def usage(db: DB, user: Reader, offset: int = Query(0, ge=0)):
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


@router.get("/calls/pending", response_model=list[dict[str, object]])
def pending(db: DB, user: Manager):
    jobs = db.scalars(select(ArtworkJob).where(ArtworkJob.recovery == "RECONCILE").order_by(ArtworkJob.id.desc()))
    return [{"id": j.id, "error": j.error, "kind": j.kind, "attempt": j.attempt, "revision": j.revision,
             "calls": [{"id": c.id, "status": c.status, "stage": c.stage, "model": c.model, "created": c.created_at}
                       for c in db.scalars(select(ArtworkCall).where(ArtworkCall.job_id == j.id,
                                                                    ArtworkCall.attempt == j.attempt))]}
            for j in jobs]


class Reconcile(RequestModel):
    expected_revision: int
    reason: str = Field(min_length=2, max_length=300)


@router.post("/jobs/{job_id}/reconcile", response_model=dict[str, int])
def reconcile(job_id: int, payload: Reconcile, db: DB, user: Manager):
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
