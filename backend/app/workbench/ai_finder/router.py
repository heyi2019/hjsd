"""AI 找号接口：自然语言找号与简称库、改写候选词管理。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Validation
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE, PERM_ORDER_CREATE
from app.domain.options import OptionSet
from app.shared.fixed_option_codes import AI_SEARCH_WEBSITE_CODE as AI_SEARCH_CODE
from app.shared.ai_usage import finder_usage
from app.settings.auth.session import require_permissions
from app.workbench.ai_finder import client, glossary, image_proxy, samples, service
from app.workbench.ai_finder.schemas import FinderDetailOut, FinderSearchIn, FinderSearchOut

router = APIRouter(tags=["AI 找号"])
access = require_permissions(PERM_ORDER_CREATE)
glossary_access = require_permissions(PERM_OPTION_SET_MANAGE)


@router.get("/ai-finder/samples")
def ai_finder_samples_get(db: Annotated[Session, Depends(get_db)], user: CurrentUser = glossary_access) -> dict:
    return {"items": samples.load(db)}


@router.post("/ai-finder/samples")
def ai_finder_samples_create(payload: samples.SampleIn, db: Annotated[Session, Depends(get_db)],
                             user: CurrentUser = glossary_access) -> dict:
    return samples.save(db, payload, user.username)


@router.post("/ai-finder/samples/suggest")
def ai_finder_sample_suggest(payload: samples.SampleSuggestionIn, db: Annotated[Session, Depends(get_db)],
                             user: CurrentUser = glossary_access) -> dict:
    requirement = payload.requirement.strip()
    if not requirement or "\x00" in requirement:
        raise Validation("请输入有效的找号原话")
    with finder_usage(db, user.id):
        filters = service.parse_with_ai(db, requirement, glossary.load(db), include_training_examples=False)
    if filters is None:
        raise Validation("AI 未配置或识别失败，请检查配置后重试")
    return {"filters": filters}


@router.put("/ai-finder/samples/{sample_id}")
def ai_finder_samples_update(sample_id: str, payload: samples.SampleUpdate,
                             db: Annotated[Session, Depends(get_db)], user: CurrentUser = glossary_access) -> dict:
    return samples.save(db, payload, user.username, sample_id)


@router.delete("/ai-finder/samples/{sample_id}")
def ai_finder_samples_delete(sample_id: str, db: Annotated[Session, Depends(get_db)],
                             version: int = Query(ge=1), user: CurrentUser = glossary_access) -> dict:
    samples.delete(db, sample_id, version, user.username)
    return {"deleted": True}


@router.post("/ai-finder/samples/{sample_id}/review")
def ai_finder_samples_review(sample_id: str, payload: samples.SampleReview,
                             db: Annotated[Session, Depends(get_db)], user: CurrentUser = glossary_access) -> dict:
    return samples.review(db, sample_id, payload, user.username)


@router.get("/ai-finder/glossary")
def ai_finder_glossary_get(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = glossary_access,
) -> dict:
    """读取简称库；未保存过则返回内置种子词。"""
    return {"entries": glossary.load(db)}


@router.put("/ai-finder/glossary")
def ai_finder_glossary_save(
    payload: glossary.GlossaryIn,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = glossary_access,
) -> dict:
    """全量保存简称库并留审计。"""
    glossary.validate_payload(payload)
    return {"entries": glossary.save(db, payload.entries, user.username)}


@router.post("/ai-finder/glossary/supplement")
def ai_finder_glossary_supplement(
    payload: glossary.SupplementIn,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = glossary_access,
) -> dict:
    """生成训练词预览；确认前不写入词库。"""
    game = payload.game.strip()
    scope = payload.scope if payload.scope in ("subject", "skin") else "subject"
    hero = payload.hero.strip() if scope == "skin" else ""
    if scope == "skin" and not hero:
        raise Validation("请先选择一个英雄，再补充该英雄的皮肤")
    with finder_usage(db, user.id):
        generated = service.supplement_with_ai(db, game, payload.limit, scope, hero)
    if generated is None:
        raise Validation("AI 未配置或生成失败，请先在 AI 设置中配置密钥")
    return glossary.merge_entries(db, generated, game, user.username, scope, hero, preview=True)


@router.post("/ai-finder/glossary/supplement/confirm")
def ai_finder_glossary_supplement_confirm(
    payload: glossary.SupplementConfirmIn,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = glossary_access,
) -> dict:
    game = payload.game.strip()
    scope = payload.scope if payload.scope in ("subject", "skin") else "subject"
    hero = payload.hero.strip() if scope == "skin" else ""
    if not game or (scope == "skin" and not hero):
        raise Validation("请选择游戏和皮肤所属英雄")
    return glossary.merge_entries(db, [item.model_dump() for item in payload.entries], game, user.username, scope, hero)


@router.get("/ai-finder/glossary/candidates")
def ai_finder_candidates_get(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = access,
) -> dict:
    """读取搜索改写学到的待确认候选词。"""
    return {"candidates": glossary.load_candidates(db)}


@router.post("/ai-finder/glossary/candidates")
def ai_finder_candidates_suggest(
    payload: glossary.CandidateIn,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = access,
) -> dict:
    """上报候选词；重复上报只累加命中次数，需人工采纳才生效。"""
    return {"candidates": glossary.suggest(db, payload, user.username)}


@router.post("/ai-finder/glossary/candidates/accept")
def ai_finder_candidates_accept(
    payload: glossary.CandidateDecision,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = glossary_access,
) -> dict:
    """采纳候选词，写入正式简称库并留审计。"""
    return glossary.accept(db, payload, user.username)


@router.post("/ai-finder/glossary/candidates/dismiss")
def ai_finder_candidates_dismiss(
    payload: glossary.CandidateDecision,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = glossary_access,
) -> dict:
    """忽略候选词，不写入简称库。"""
    return {"candidates": glossary.dismiss(db, payload, user.username)}


@router.post("/ai-finder/search", response_model=FinderSearchOut)
def ai_finder_search(
    payload: FinderSearchIn,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = access,
) -> FinderSearchOut:
    row = db.scalar(select(OptionSet).where(OptionSet.code == AI_SEARCH_CODE))
    website_url = (row.description or "") if row else ""
    try:
        with finder_usage(db, user.id):
            filters, items, scanned, matched, ai_parsed, notice = service.search(
                db, payload.requirement.strip(), website_url, payload.limit, payload.filters
            )
    except client.FinderUpstreamError as error:
        # 上游故障归一化为友好提示，不暴露堆栈/内部细节。
        return FinderSearchOut(
            filters=payload.filters or service.parse_fallback(payload.requirement.strip()),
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


@router.get("/ai-finder/detail/{item_id}", response_model=FinderDetailOut)
def ai_finder_detail(
    item_id: int,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = access,
) -> FinderDetailOut:
    row = db.scalar(select(OptionSet).where(OptionSet.code == AI_SEARCH_CODE))
    website_url = (row.description or "") if row else ""
    try:
        return service.get_detail(item_id, website_url)
    except client.FinderUpstreamError as error:
        from app.core.errors import Validation
        raise Validation(str(error)) from None
