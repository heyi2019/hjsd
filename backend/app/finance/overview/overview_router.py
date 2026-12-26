"""资金总览、占用订单与余额趋势。"""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser, PERM_FINANCE_OVERVIEW_READ
from app.settings.auth.session import require_permissions
from app.shared.report_snapshot import report_snapshot

from .balance_trend import balance_trend
from .finance_overview import finance_overview_summary
from .occupied_orders import occupied_orders
from .overview_schemas import BalanceTrendOut, FinanceOverviewOut, OccupiedOrdersOut

router = APIRouter(tags=["reporting"], dependencies=[Depends(report_snapshot)])


@router.get("/finance/overview/occupied-orders", response_model=OccupiedOrdersOut)
def finance_occupied_orders(kind: Literal["transit", "installment"], db: Annotated[Session, Depends(get_db)],
                           user: CurrentUser = require_permissions(PERM_FINANCE_OVERVIEW_READ)):
    return occupied_orders(db, kind, user=user)


@router.get("/finance/overview/balance-trend", response_model=BalanceTrendOut)
def finance_balance_trend(db: Annotated[Session, Depends(get_db)],
                          user: CurrentUser = require_permissions(PERM_FINANCE_OVERVIEW_READ)):
    return balance_trend(db, user=user)


@router.get("/finance/overview", response_model=FinanceOverviewOut)
def finance_overview(db: Annotated[Session, Depends(get_db)], user: CurrentUser = require_permissions(PERM_FINANCE_OVERVIEW_READ)):
    """按用户可见账户和库存汇总资金总额。"""
    return finance_overview_summary(db, user=user)
