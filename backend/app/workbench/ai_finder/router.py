"""AI 找号接口：自然语言找号与话术样本管理。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Validation
from app.core.schemas import MAX_DATABASE_ID
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE, PERM_AI_FINDER_USE, PERM_ORDER_TYPE_MANAGE
from app.shared.ai.ai_usage import finder_usage
from app.settings.auth.session import require_permissions
from app.workbench.ai_finder import catalog_suggestions, client, glossary, image_proxy, requirements, samples, service
from app.workbench.ai_finder.schemas import (
    FinderDetailOut, FinderSearchIn, FinderSearchOut, FinderVerificationIn, FinderVerifiedDetailOut,
)
from app.workbench.ai_finder.website_configuration import load_website_url

router = APIRouter(tags=["AI 找号"])
access = require_permissions(PERM_AI_FINDER_USE)
sample_access = require_permissions(PERM_OPTION_SET_MANAGE)


@router.get("/ai-finder/samples")
def ai_finder_samples_get(db: Annotated[Session, Depends(get_db)], user: CurrentUser = sample_access) -> dict:
    return {"items": samples.load(db)}


@router.post("/ai-finder/samples")
def ai_finder_samples_create(payload: samples.SampleIn, db: Annotated[Session, Depends(get_db)],
                             user: CurrentUser = sample_access) -> dict:
    return samples.save(db, payload, user.username)


@router.post("/ai-finder/samples/suggest")
def ai_finder_sample_suggest(payload: samples.SampleSuggestionIn, db: Annotated[Session, Depends(get_db)],
                             user: CurrentUser = sample_access) -> dict:
    requirement = payload.requirement.strip()
    if not requirement or "\x00" in requirement:
        raise Validation("请输入有效的找号原话")
    with finder_usage(db, user.id):
        filters = requirements.parse_with_ai(db, requirement, glossary.search_entries(db), include_training_examples=False)
    if filters is None:
        raise Validation("AI 未配置或识别失败，请检查配置后重试")
    return {"filters": filters}


@router.put("/ai-finder/samples/{sample_id}")
def ai_finder_samples_update(sample_id: str, payload: samples.SampleUpdate,
                             db: Annotated[Session, Depends(get_db)], user: CurrentUser = sample_access) -> dict:
    return samples.save(db, payload, user.username, sample_id)


@router.delete("/ai-finder/samples/{sample_id}")
def ai_finder_samples_delete(sample_id: str, db: Annotated[Session, Depends(get_db)],
                             version: int = Query(ge=1), user: CurrentUser = sample_access) -> dict:
    samples.delete(db, sample_id, version, user.username)
    return {"deleted": True}


@router.post("/ai-finder/samples/{sample_id}/review")
def ai_finder_samples_review(sample_id: str, payload: samples.SampleReview,
                             db: Annotated[Session, Depends(get_db)], user: CurrentUser = sample_access) -> dict:
    return samples.review(db, sample_id, payload, user.username)


@router.post("/ai-finder/search", response_model=FinderSearchOut)
def ai_finder_search(
    payload: FinderSearchIn,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = access,
) -> FinderSearchOut:
    website_url = load_website_url(db)
    try:
        with finder_usage(db, user.id):
            filters, items, scanned, matched, ai_parsed, notice = service.search(
                db, payload.requirement.strip(), website_url, payload.limit, payload.filters
            )
    except client.FinderUpstreamError as error:
        # 上游故障归一化为友好提示，不暴露堆栈/内部细节。
        return FinderSearchOut(
            filters=payload.filters or requirements.parse_fallback(payload.requirement.strip()),
            items=[], scanned=0, matched=0, ai_parsed=False,
            notice=f"暂时无法访问选号站：{error}",
        )
    return FinderSearchOut(filters=filters, items=items, scanned=scanned, matched=matched, ai_parsed=ai_parsed, notice=notice)


@router.get("/ai-finder/image", response_class=Response)
def ai_finder_image(
    url: str = Query(min_length=1, max_length=2048),
    exp: int = Query(),
    sig: str = Query(min_length=1, max_length=128),
) -> Response:
    """代理选号站图片。`<img>` 无法携带 Authorization，端点靠签名 URL 鉴权。"""
    try:
        image_proxy.verify(url, exp, sig)
        data, content_type = image_proxy.fetch(url)
    except ValueError as error:
        raise HTTPException(status_code=404, detail=str(error)) from None
    return Response(
        content=data,
        media_type=content_type,
        headers={"Cache-Control": "private, max-age=300"},
    )


def _load_detail(item_id: int, db: Session) -> FinderDetailOut:
    website_url = load_website_url(db)
    try:
        return service.get_detail(item_id, website_url)
    except client.FinderUpstreamError as error:
        raise Validation(str(error)) from None


@router.get("/ai-finder/detail/{item_id}", response_model=FinderDetailOut)
def ai_finder_detail(
    item_id: Annotated[int, Path(gt=0, le=MAX_DATABASE_ID)],
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = access,
) -> FinderDetailOut:
    return _load_detail(item_id, db)


@router.post("/ai-finder/detail/{item_id}/verify", response_model=FinderVerifiedDetailOut)
def verify_finder_detail(
    item_id: Annotated[int, Path(gt=0, le=MAX_DATABASE_ID)],
    conditions: FinderVerificationIn,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = access,
) -> FinderVerifiedDetailOut:
    try:
        return service.get_verified_detail(item_id, load_website_url(db), conditions, glossary.search_entries(db))
    except client.FinderUpstreamError as error:
        raise Validation(str(error)) from None


@router.post("/game-types/{game_id}/catalog/suggestions", response_model=list[dict])
def suggest_catalog(game_id: Annotated[int, Path(gt=0, le=MAX_DATABASE_ID)], payload: catalog_suggestions.SuggestionRequest,
                    db: Annotated[Session, Depends(get_db)],
                    user: CurrentUser = require_permissions(PERM_ORDER_TYPE_MANAGE)) -> list[dict]:
    with finder_usage(db, user.id):
        return catalog_suggestions.preview(db, game_id, payload)


@router.post("/ai-finder/samples/import")
def import_finder_samples(payload: samples.SampleImport, db: Annotated[Session, Depends(get_db)],
                          user: CurrentUser = sample_access) -> dict:
    return samples.import_samples(db, payload, user.username)
