"""微信会话、消息、联系人和人工跟进接口。"""
from fastapi import APIRouter

from .contacts.contact_router import router as contact_router
from .conversations.conversation_router import router as conversation_router
from .conversations.message_router import router as message_router
from .followups.followup_router import router as followup_router

router = APIRouter()
router.include_router(conversation_router)
router.include_router(message_router)
router.include_router(contact_router)
router.include_router(followup_router)
