"""客户中心路由聚合入口。

客户档案（/customers）、需求池（/leads）、合作方（/counterparties）三组端点
分别定义在 customers_router / leads_router / counterparties_router；此处只做
聚合挂载，与 finance/router.py 的模式一致。API URL 不变。
"""
from fastapi import APIRouter

from .wechat.router import router as wechat_router
from .wechat.ai_router import router as wechat_ai_router
from app.customers.wechat.sync.sync_task_router import router as wechat_sync_task_router
from app.customers.wechat.sync.bridge_router import router as wechat_bridge_router
from .counterparty.counterparties_router import router as counterparties_router
from .profiles.customers_router import router as customers_router
from .leads.leads_router import router as leads_router

router = APIRouter()
router.include_router(wechat_router)
router.include_router(wechat_ai_router)
router.include_router(wechat_sync_task_router)
router.include_router(wechat_bridge_router)
router.include_router(customers_router)
router.include_router(leads_router)
router.include_router(counterparties_router)

__all__ = ["router"]
