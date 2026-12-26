"""聚合客户档案、需求池、合作方、微信及跨来源跟进记录。综合跟进保留原微信路径。"""
from fastapi import APIRouter

from .followups.router import router as followups_router
from .wechat.router import router as wechat_router
from .wechat.ai_router import router as wechat_ai_router
from app.customers.wechat.sync.sync_task_router import router as wechat_sync_task_router
from app.customers.wechat.sync.bridge_router import router as wechat_bridge_router
from .counterparty.counterparties_router import router as counterparties_router
from .profiles.customers_router import router as customers_router
from .leads.leads_router import router as leads_router

router = APIRouter()
router.include_router(followups_router)
router.include_router(wechat_router)
router.include_router(wechat_ai_router)
router.include_router(wechat_sync_task_router)
router.include_router(wechat_bridge_router)
router.include_router(customers_router)
router.include_router(leads_router)
router.include_router(counterparties_router)

__all__ = ["router"]
