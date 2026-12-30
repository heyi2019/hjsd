"""财务路由聚合入口。"""
from fastapi import APIRouter

from app.finance.overview.overview_router import router as overview_router
from app.finance.transfers.transfer_router import router as transfer_router
from app.finance.overview.balances_router import router as balances_router
from app.finance.cashflow.cashflows_read_router import router as cashflows_read_router
from app.finance.cashflow.cashflows_write_router import router as cashflows_write_router
from app.finance.order_details.order_cashflow_details_router import router as order_cashflow_details_router
from app.finance.deposits.deposits_router import router as deposits_router
from app.finance.rebates.rebates_router import router as rebates_router
from app.finance.reconciliation.proof_router import router as proof_router
from app.finance.reconciliation.reconciliation_router import router as reconciliation_router
from app.finance.payroll.importing.router import router as payroll_import_router
from app.finance.payroll.router import router as payroll_router
from app.finance.studio_import.router import router as studio_import_router

router = APIRouter()
router.include_router(overview_router)
router.include_router(balances_router)
router.include_router(cashflows_read_router)
router.include_router(cashflows_write_router)
router.include_router(order_cashflow_details_router)
router.include_router(proof_router)
router.include_router(reconciliation_router)
router.include_router(transfer_router)
router.include_router(deposits_router)
router.include_router(rebates_router)
router.include_router(payroll_router)
router.include_router(studio_import_router)
router.include_router(payroll_import_router)

__all__ = ["router"]
