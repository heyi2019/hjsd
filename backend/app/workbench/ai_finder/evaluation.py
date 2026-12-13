"""按人工评测样本检查模型解析，不访问选号站、不将评测结果写入词库。"""
from __future__ import annotations

import hashlib
import json
from time import monotonic
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE
from app.domain.options import OptionSet
from app.shared.ai_usage import finder_usage
from app.settings.ai_model_selection import CODE as AI_CONFIG_CODE, DEEPSEEK, resolve
from app.settings.auth.session import require_permissions
from app.workbench.ai_finder import glossary, samples, service
from app.workbench.ai_finder.schemas import FinderFilters

router = APIRouter(tags=["AI 找号"])
access = require_permissions(PERM_OPTION_SET_MANAGE)


def _comparable(value: object) -> object:
    if isinstance(value, str):
        return value.strip().casefold()
    if isinstance(value, list):
        return {str(item).strip().casefold() for item in value if str(item).strip()}
    return value


def _evaluation_context(db: Session, entries: list[dict]) -> str:
    """指纹记录模型版本和词库内容，不包含密钥。"""
    model = None
    updated = None
    if isinstance(db, Session):
        selected = resolve(db, "finder")
        if selected and selected.endpoint != DEEPSEEK:
            model, updated = selected.model, selected.id
        else:
            row = db.execute(select(OptionSet.label, OptionSet.updated_at).where(OptionSet.code == AI_CONFIG_CODE)).first()
            if row is not None:
                model, updated = row
    payload = {"model": model, "updated": str(updated) if updated else None, "glossary": entries}
    return hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def evaluate_saved_sample(db: Session, sample_id: str, version: int | None = None) -> dict:
    sample = next((item for item in samples.load(db) if item.get("id") == sample_id), None)
    if sample is None:
        raise NotFound("找号话术样本不存在")
    purpose = "test" if sample.get("purpose") == "eval" else sample.get("purpose")
    if purpose not in {"validation", "test"}:
        raise Validation("只有验证集或测试集样本可以用于识别测试")
    if sample.get("status", "legacy") not in {"approved", "legacy"}:
        raise Validation("只有已审核样本可以用于识别测试")
    if version is not None and sample.get("version") != version:
        raise Conflict("样本已被修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    expected = FinderFilters.model_validate(sample["expected"]).model_dump()
    entries = glossary.search_entries(db)
    context = _evaluation_context(db, entries)
    started = monotonic()
    # 评测不向模型提供训练样本，避免历史近重复记录泄露标准答案。
    actual = service.parse_with_ai(db, sample["requirement"], entries, include_training_examples=False)
    elapsed_ms = max(0, round((monotonic() - started) * 1000))
    latest = next((item for item in samples.load(db) if item.get("id") == sample_id), None)
    if isinstance(db, Session):
        # 长请求后刷新 ORM 身份映射，再比较实际传给模型的词库快照。
        db.scalar(select(OptionSet).where(OptionSet.code == glossary.CODE).execution_options(populate_existing=True))
    current_context = _evaluation_context(db, glossary.search_entries(db))
    base = {"sample_id": sample_id, "sample_version": sample.get("version"),
            "purpose": purpose, "model_signature": context, "elapsed_ms": elapsed_ms,
            "expected": expected}
    if latest is None or latest.get("version") != sample.get("version"):
        return {**base, "status": "stale", "whole_match": None, "success": False,
                "actual": None, "fields": {},
                "notice": "样本已被修改或删除，请刷新后重新测试"}
    if current_context != context:
        return {**base, "status": "stale", "whole_match": None, "success": False,
                "actual": None, "fields": {}, "notice": "模型配置或词库已变更，请重新测试"}
    if actual is None:
        return {**base, "status": "model_failed", "whole_match": None, "success": False,
                "actual": None, "fields": {},
                "notice": "模型未配置或识别失败，请检查模型配置与网络后重试"}
    actual_fields = actual.model_dump()
    fields = {name: _comparable(expected[name]) == _comparable(actual_fields[name]) for name in expected}
    return {**base, "status": "success", "whole_match": all(fields.values()), "success": True,
            "actual": actual_fields, "fields": fields, "notice": None}


@router.post("/ai-finder/samples/{sample_id}/evaluate")
def evaluate_sample(
    sample_id: Annotated[str, Path(min_length=1, max_length=64)],
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = access,
    version: int | None = Query(default=None, ge=1),
) -> dict:
    with finder_usage(db, user.id):
        return evaluate_saved_sample(db, sample_id, version)
