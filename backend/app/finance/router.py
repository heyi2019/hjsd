"""财务路由聚合入口。"""
from fastapi import APIRouter

from .routers.balances_router import router as balances_router
from .routers.cashflows_read_router import router as cashflows_read_router
from .routers.cashflows_write_router import router as cashflows_write_router
from .routers.order_cashflow_details_router import router as order_cashflow_details_router
from .routers.deposits_router import router as deposits_router
from .rebate.rebates_router import router as rebates_router
from .routers.reconciliation_router import router as reconciliation_router
from .payroll.router import router as payroll_router

router = APIRouter()
router.include_router(balances_router)
router.include_router(cashflows_read_router)
router.include_router(cashflows_write_router)
router.include_router(order_cashflow_details_router)
router.include_router(reconciliation_router)
router.include_router(deposits_router)
router.include_router(rebates_router)
router.include_router(payroll_router)

__all__ = ["router"]
