"""微信内容处理路由聚合。"""
from fastapi import APIRouter
from app.customers.wechat.analysis.analysis_router import router as analysis_router
from app.customers.wechat.batch.batch_router import router as batch_router
from app.customers.wechat.media.media_router import router as media_router
from app.customers.wechat.media.recognition_settings import router as settings_router
from app.customers.wechat.analysis.lead_rules import router as lead_rules_router
from app.customers.wechat.contacts.followup_router import router as followup_router
from app.customers.wechat.analysis.ai_usage_router import router as usage_router

router = APIRouter()
router.include_router(usage_router)
router.include_router(settings_router)
router.include_router(lead_rules_router)
router.include_router(followup_router)
router.include_router(analysis_router)
router.include_router(media_router)
router.include_router(batch_router)
