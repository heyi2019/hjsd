"""会话目录与可管理会话选择。"""
from typing import Annotated
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import CurrentUser, PERM_WECHAT_READ, PERM_WECHAT_MANAGE
from app.customers.wechat.conversations.conversation_queries import conversation_page, manageable_ids
from app.customers.wechat.schemas import ConversationFilters, ConversationPage
from app.settings.auth.session import require_permissions


router = APIRouter(tags=["微信业务会话"])
read_wechat = require_permissions(PERM_WECHAT_READ)


manage_wechat = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)


@router.get("/wechat/conversations")
def list_conversations(
    params: Annotated[ConversationPage, Query()],
    db: Session = Depends(get_db),
    user: CurrentUser = read_wechat,
) -> dict:
    return conversation_page(db, user, params)


@router.get("/wechat/conversations/manageable-ids")
def select_manageable_conversations(
    params: Annotated[ConversationFilters, Query()],
    db: Session = Depends(get_db),
    user: CurrentUser = manage_wechat,
) -> list[int]:
    return manageable_ids(db, user, params)
