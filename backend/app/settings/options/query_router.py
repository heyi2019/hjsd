from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser
from app.domain.options import OptionSet
from app.settings.auth.session import get_current_user
from app.settings.field_definitions.catalog_seed import builtin_option_set_policy
from app.settings.options import schemas
from app.settings.options.business_dictionary import BUSINESS_DICTIONARY_TEXT
from app.settings.ai_model_selection import SELECTION_CODE
from app.shared.openai_network import CODE as OPENAI_NETWORK_CODE
from app.settings.ai_configuration import CODE as AI_CONFIGURATION_CODE
from app.shared.fixed_option_codes import AI_SEARCH_WEBSITE_CODE as AI_SEARCH_CONFIGURATION_CODE
from app.shared.fixed_option_codes import AI_FINDER_INTERNAL_CODES, WECHAT_INTERNAL_CODES, WECHAT_FOLLOWUP_STATUS_CODE
from app.settings.options.output import option_set_output
from app.settings.options.usage import STUDIO_CATEGORY_DIRECTIONS, used_counterparty_types, used_studio_categories, used_wechat_followup_statuses

router = APIRouter(tags=["option-sets"])
_read_access = Depends(get_current_user)


@router.get("/option-sets", response_model=schemas.OptionSetListOut)
def list_option_sets(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _read_access,
    group: str | None = Query(default=None),
    editable: bool | None = Query(default=None),
) -> schemas.OptionSetListOut:
    """列出全部选项词典；可按分组 / 是否可编辑过滤。前端缓存后按 code 取用。"""
    del user
    private_codes = AI_FINDER_INTERNAL_CODES | WECHAT_INTERNAL_CODES | {BUSINESS_DICTIONARY_TEXT, AI_CONFIGURATION_CODE, OPENAI_NETWORK_CODE, SELECTION_CODE, AI_SEARCH_CONFIGURATION_CODE}
    stmt = select(OptionSet).where(OptionSet.code.not_in(private_codes)).order_by(OptionSet.group, OptionSet.code)
    if group is not None:
        stmt = stmt.where(OptionSet.group == group)
    if editable is not None:
        _, fixed = builtin_option_set_policy()
        if editable:
            stmt = stmt.where(OptionSet.editable.is_(True), OptionSet.code.not_in(fixed))
        else:
            stmt = stmt.where(or_(OptionSet.editable.is_(False), OptionSet.code.in_(fixed)))
    rows = db.scalars(stmt).all()
    return schemas.OptionSetListOut(
        items=[option_set_output(row) for row in rows]
    )


@router.get("/option-sets/{code}", response_model=schemas.OptionSetOut)
def get_option_set(
    code: str,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _read_access,
) -> schemas.OptionSetOut:
    del user
    if code in AI_FINDER_INTERNAL_CODES or code in WECHAT_INTERNAL_CODES or code in {AI_CONFIGURATION_CODE, OPENAI_NETWORK_CODE, SELECTION_CODE, AI_SEARCH_CONFIGURATION_CODE}:
        raise HTTPException(status_code=404, detail="选项词典不存在")
    row = db.scalars(select(OptionSet).where(OptionSet.code == code)).first()
    if row is None:
        raise HTTPException(status_code=404, detail="选项词典不存在")
    result = option_set_output(row)
    if code in STUDIO_CATEGORY_DIRECTIONS or code in {"COUNTERPARTY_TYPE", WECHAT_FOLLOWUP_STATUS_CODE}:
        used = (used_counterparty_types(db) if code == "COUNTERPARTY_TYPE" else
                used_wechat_followup_statuses(db) if code == WECHAT_FOLLOWUP_STATUS_CODE else used_studio_categories(db, code))
        return result.model_copy(update={"used_values": sorted(item.value for item in (result.options or []) if item.value in used)})
    return result
