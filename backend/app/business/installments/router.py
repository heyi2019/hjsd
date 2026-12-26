"""按既有顺序挂载分期合约、催收、导出、期次、收付款与处置接口。

保持静态路径与包含合约 ID 的动态路径的匹配顺序。
"""
from fastapi import APIRouter

from .routers.followups_router import router as followups_router
from .routers.contracts_router import router as contracts_router
from .routers.export_router import router as export_router
from .routers.dispositions_router import router as dispositions_router
from .routers.cancellations_router import router as cancellations_router
from .routers.settlements_router import router as settlements_router
from .routers.payments_router import router as payments_router
from .routers.operation_operators_router import router as operators_router
from .routers.schedules_router import router as schedules_router

router = APIRouter()
router.include_router(contracts_router)
router.include_router(followups_router)
router.include_router(export_router)
router.include_router(operators_router)
router.include_router(schedules_router)
router.include_router(payments_router)
router.include_router(cancellations_router)
router.include_router(settlements_router)
router.include_router(dispositions_router)

__all__ = ["router"]
