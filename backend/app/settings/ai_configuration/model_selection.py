"""按功能解析模型。设置只保存引用，任务沿用创建时的配置版本。"""
from hashlib import sha256
import json

from sqlalchemy import select

from app.core.errors import Validation
from app.domain.artwork import ArtworkConfig, ArtworkDevice
from app.domain.options import OptionSet


CODE = "AI_DEEPSEEK_CONFIGURATION"
DEFAULT_MODEL = "deepseek-flash"
SELECTION_CODE = "AI_MODEL_SELECTION"
DEEPSEEK = "https://api.deepseek.com"
DEEPSEEK_V1 = DEEPSEEK + "/v1"
ENDPOINTS = {
    DEEPSEEK_V1: "DeepSeek",
    "https://dashscope.aliyuncs.com/compatible-mode/v1": "阿里云百炼",
    "https://ark.cn-beijing.volces.com/api/v3": "火山引擎",
    "https://api.openai.com/v1": "OpenAI",
}
DEFAULTS = dict(acquisition="", artwork="", description="", finder="")


def selection(db):
    row = db.scalar(select(OptionSet).where(OptionSet.code == SELECTION_CODE))
    return row, {**DEFAULTS, **row.options[0]} if row and row.options else DEFAULTS


def update_deepseek_references(db, model, actor):
    if any(item.mode == "CLOUD" and item.endpoint == DEEPSEEK_V1 and item.model == model
           for item in catalog(db, include_disabled=True).values()):
        raise Validation("该模型已在列表中配置，请编辑对应模型")
    row, values = selection(db)
    changed = dict(values)
    for feature, key in values.items():
        if key.startswith("deepseek:"):
            if feature in ("artwork", "description") and model != DEFAULT_MODEL:
                raise Validation("作图或描述正在使用该模型，请先为它们选择其他视觉模型")
            changed[feature] = f"deepseek:{model}"
    if changed != values:
        row.options = [changed, *row.options[1:]]
        row.updated_by = actor


def model_key(row):
    identity = [row.mode, row.endpoint, row.model, row.image_model, row.device_id]
    return sha256(json.dumps(identity).encode()).hexdigest()


def save_version(db, reference, config_id, actor):
    # Keep the assigned model reference stable across edits without rewriting queued jobs.
    row, values = selection(db)
    if not row:
        row = OptionSet(code=SELECTION_CODE, label="功能模型", group="SYSTEM", editable=False, created_by=actor)
        db.add(row)
    versions = row.options[1] if row.options and len(row.options) > 1 else {}
    row.options = [values, {**versions, str(config_id): reference}, *(row.options or [])[2:]]
    row.updated_by = actor
    db.flush()


def disabled_models(state):
    return set(state.options[2]) if state and state.options and len(state.options) > 2 else set()


def set_model_enabled(db, config_id, enabled, actor):
    state, values = selection(db)
    models = catalog(db, include_disabled=True)
    key = next((key for key, item in models.items() if item.id == config_id), None)
    if not key:
        raise Validation("模型已变更，请刷新后重试")
    disabled = disabled_models(state)
    if enabled:
        disabled.discard(key)
    else:
        if models[key].active:
            raise Validation("请先将其他模型设为作图和描述默认模型")
        labels = dict(acquisition="AI获客分析", artwork="AI作图", description="AI描述", finder="AI找号")
        linked = [labels[f] for f, selected in values.items() if selected == key]
        if linked:
            raise Validation("请先切换以下功能的模型：" + "、".join(linked))
        disabled.add(key)
    if not state:
        state = OptionSet(code=SELECTION_CODE, label="功能模型", group="SYSTEM", editable=False, created_by=actor)
        db.add(state)
    versions = state.options[1] if state.options and len(state.options) > 1 else {}
    state.options = [values, versions, sorted(disabled)]
    state.updated_by = actor
    db.flush()


def catalog(db, *, include_disabled=False):
    return catalog_for_selection(db, selection(db)[0], include_disabled=include_disabled)


def catalog_for_selection(db, state, *, include_disabled=False):
    return _catalog_with_devices(db, state, include_disabled=include_disabled)[0]


def _catalog_with_devices(db, state, *, include_disabled=False):
    names = {}
    models = {}
    versions = state.options[1] if state and state.options and len(state.options) > 1 else {}
    seen = set() if include_disabled else disabled_models(state)
    deep = db.scalar(select(OptionSet).where(OptionSet.code == CODE))
    if deep and deep.description:
        models[f"deepseek:{deep.label}"] = ArtworkConfig(mode="CLOUD", endpoint=DEEPSEEK, model=deep.label,
                                            image_model="", secret=deep.description.encode(), active=False)
    query = (select(ArtworkConfig, ArtworkDevice.name, ArtworkDevice.revoked, ArtworkDevice.pair_until)
             .outerjoin(ArtworkDevice, ArtworkDevice.id == ArtworkConfig.device_id)
             .where(ArtworkConfig.endpoint.in_(ENDPOINTS))
             .order_by(ArtworkConfig.id.desc()))
    for row, name, revoked, pair_until in db.execute(query):
        key = versions.get(str(row.id), model_key(row))
        if key in seen:
            continue
        seen.add(key)
        if row.mode == "LOCAL":
            if name is None or revoked or pair_until:
                continue
        elif not row.secret:
            continue
        models[key] = row
        if name is not None:
            names[key] = name
    return models, names


def allowed(row, feature):
    if feature in ("acquisition", "finder"):
        return row.mode == "CLOUD"
    return row.endpoint not in (DEEPSEEK, DEEPSEEK_V1) or row.model == DEFAULT_MODEL


def describe_selection(db):
    state, values = selection(db)
    choices = []
    models, names = _catalog_with_devices(db, state)
    for key, row in models.items():
        provider = ENDPOINTS.get(row.endpoint, "DeepSeek")
        label = f"{provider} · {row.model}"
        if key in names:
            label += f" · {names[key]}"
        if row.image_model:
            label += f" · 背景 {row.image_model}"
        choices.append(dict(value=key, label=label, features=[f for f in DEFAULTS if allowed(row, f)]))
    active = db.scalar(select(ArtworkConfig).where(ArtworkConfig.active.is_(True)))
    default = f"{ENDPOINTS.get(active.endpoint, active.endpoint)} · {active.model}" if active else "未配置"
    result = dict(values=values, choices=choices, default_model=default)
    return dict(**result, revision=sha256(json.dumps(result, sort_keys=True).encode()).hexdigest())


def resolve(db, feature, actor=None):
    key = selection(db)[1][feature]
    if not key:
        if feature in ("acquisition", "finder"):
            return None
        return db.scalar(select(ArtworkConfig).where(ArtworkConfig.active.is_(True)))
    row = catalog(db).get(key)
    if not row or not allowed(row, feature):
        raise Validation("所选模型不可用，请在 AI 接入中重新选择")
    if actor and row.endpoint == DEEPSEEK:
        snapshot = db.scalar(select(ArtworkConfig).where(
            ArtworkConfig.endpoint == DEEPSEEK, ArtworkConfig.model == row.model,
            ArtworkConfig.secret == row.secret).limit(1))
        if snapshot:
            return snapshot
        row.created_by = row.updated_by = actor
        db.add(row)
        db.flush()
    return row
