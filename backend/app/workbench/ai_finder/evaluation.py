"""按人工评测样本检查模型解析，不访问选号站、不将评测结果写入词库。"""
from __future__ import annotations

from time import monotonic
from typing import Annotated

from fastapi import APIRouter, Depends, Path
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE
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


def evaluate_saved_sample(db: Session, sample_id: str) -> dict:
    sample = next((item for item in samples.load(db) if item.get("id") == sample_id), None)
    if sample is None:
        raise NotFound("找号话术样本不存在")
    if sample.get("purpose") != "eval":
        raise Validation("只有评测样本可以用于识别测试")
    expected = FinderFilters.model_validate(sample["expected"]).model_dump()
    entries = glossary.load(db)
    started = monotonic()
    # 评测不向模型提供训练样本，避免历史近重复记录泄露标准答案。
    actual = service.parse_with_ai(db, sample["requirement"], entries, include_training_examples=False)
    elapsed_ms = max(0, round((monotonic() - started) * 1000))
    latest = next((item for item in samples.load(db) if item.get("id") == sample_id), None)
    if latest is None or latest.get("version") != sample.get("version"):
        return {"sample_id": sample_id, "success": False, "elapsed_ms": elapsed_ms,
                "expected": expected, "actual": None, "fields": {},
                "notice": "样本已被修改或删除，请刷新后重新测试"}
    if actual is None:
        return {"sample_id": sample_id, "success": False, "elapsed_ms": elapsed_ms,
                "expected": expected, "actual": None, "fields": {},
                "notice": "模型未配置或识别失败，请检查模型配置与网络后重试"}
    actual_fields = actual.model_dump()
    fields = {name: _comparable(expected[name]) == _comparable(actual_fields[name]) for name in expected}
    return {"sample_id": sample_id, "success": True, "elapsed_ms": elapsed_ms,
            "expected": expected, "actual": actual_fields, "fields": fields, "notice": None}


@router.post("/ai-finder/samples/{sample_id}/evaluate")
def evaluate_sample(
    sample_id: Annotated[str, Path(min_length=1, max_length=64)],
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = access,
) -> dict:
    return evaluate_saved_sample(db, sample_id)
