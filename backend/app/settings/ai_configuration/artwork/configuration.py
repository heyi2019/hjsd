"""模型选择与配置，保存时绑定等待配置的任务。"""

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from app.core.errors import Conflict, Validation
from app.core.security import CurrentUser
from app.domain.artwork import ArtworkConfig, ArtworkDevice, ArtworkJob
from app.domain.options import OptionSet
from app.settings.ai_configuration.credentials import cipher
from app.settings.ai_configuration.model_selection import (
    DEEPSEEK, DEEPSEEK_V1, DEFAULT_MODEL, ENDPOINTS, SELECTION_CODE,
    catalog, catalog_for_selection, describe_selection, disabled_models, model_key, resolve, save_version, selection, set_model_enabled,
)
from app.shared.audit import record_audit
from .schemas import Configuration, ModelSelection, ModelStatus


def bind_waiting_jobs(db, chosen):
    db.execute(update(ArtworkJob).where(ArtworkJob.status == "WAITING_CONFIG",
                                       ArtworkJob.config_id.is_(None)).values(
        status="WAITING_DEVICE" if chosen.device_id else "QUEUED", config_id=chosen.id))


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


def read_models(db: Session, user: CurrentUser) -> dict:
    return describe_selection(db)


def save_models(payload: ModelSelection, db: Session, user: CurrentUser) -> dict:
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


def read(db: Session, user: CurrentUser):
    # 每种运行模式只取最新版本，包含停用配置，不能从已过滤的模型目录反推。
    latest = {item.mode: item for item in db.scalars(
        select(ArtworkConfig).where(ArtworkConfig.endpoint != DEEPSEEK)
        .ext(distinct_on(ArtworkConfig.mode)).order_by(ArtworkConfig.mode, ArtworkConfig.id.desc())
    )}
    last = max(latest.values(), key=lambda item: item.id, default=None)
    active = db.scalar(select(ArtworkConfig).where(ArtworkConfig.active.is_(True)))
    state, _ = selection(db)
    models = catalog_for_selection(db, state, include_disabled=True)
    disabled = disabled_models(state)
    return {"models": [dict(describe(item), reference=key, enabled=key not in disabled) for key, item in models.items() if item.id],
            "default_id": active.id if active else None, "revision": last.id if last else 0, "mode": last.mode if last else "CLOUD",
            "providers": ENDPOINTS, "deepseek_model": next((row.model for row in models.values() if row.endpoint == DEEPSEEK), None),
            "LOCAL": describe(latest.get("LOCAL")),
            "CLOUD": describe(latest.get("CLOUD"))}


def change_model_status(config_id: int, payload: ModelStatus, db: Session, user: CurrentUser):
    db.execute(select(func.pg_advisory_xact_lock(15004061)))
    set_model_enabled(db, config_id, payload.enabled, user.username)
    record_audit(db, action="ARTWORK_CONFIG", entity_type="artwork_config", entity_id=config_id,
                 actor=user.username, after={"enabled": payload.enabled})
    return read(db, user)


def configure(payload: Configuration, db: Session, user: CurrentUser):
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
