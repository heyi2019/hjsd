"""工作台聚合接口。"""
from __future__ import annotations

from datetime import date
from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import NotFound
from app.core.security import CurrentUser
from app.settings.auth.session import get_current_user
from app.workbench.overview import day_schedule, day_schedule_images, schemas, service

router = APIRouter(tags=["工作台"])
_BACKGROUND_IMAGE_RESPONSES = {200: {"content": {"image/webp": {"schema": {"type": "string", "format": "binary"}}}}}


@router.get("/workbench/login-background", response_model_exclude_none=True)
def get_login_background(response: Response, db: Session = Depends(get_db)) -> day_schedule.LoginBackgroundOut:
    response.headers["Cache-Control"] = "no-store"
    return day_schedule.read_login_background(db)


def _read_current_day_image(db: Session, period: day_schedule.PeriodKey, digest: str) -> Response:
    schedule = day_schedule.read_schedule(db).schedule
    if getattr(schedule, period).image != digest:
        raise NotFound("工作台欢迎背景不存在")
    return day_schedule_images.read_image(db, period, digest)


@router.get(
    "/workbench/login-background/images/{period}/{digest}",
    response_class=Response, responses=_BACKGROUND_IMAGE_RESPONSES,
)
def get_login_background_image(
    period: day_schedule.PeriodKey,
    digest: str,
    db: Session = Depends(get_db),
) -> Response:
    return _read_current_day_image(db, period, digest)


@router.get("/workbench/day-schedule", response_model_exclude_none=True)
def get_day_schedule(
    response: Response,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> day_schedule.DayScheduleOut:
    response.headers["Cache-Control"] = "no-store"
    return day_schedule.read_schedule(db)


@router.get(
    "/workbench/day-schedule/images/{period}/{digest}",
    response_class=Response, responses=_BACKGROUND_IMAGE_RESPONSES,
)
def get_day_schedule_image(
    period: day_schedule.PeriodKey,
    digest: str,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> Response:
    return _read_current_day_image(db, period, digest)


@router.put("/workbench/day-schedule", response_model_exclude_none=True)
def put_day_schedule(
    payload: day_schedule.DayScheduleUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
) -> day_schedule.DayScheduleOut:
    return day_schedule.save_schedule(db, user, payload)


@router.get("/workbench/summary", response_model=schemas.WorkbenchSummaryOut)
def workbench_summary(
    db: Session = Depends(get_db),
    user: CurrentUser = Depends(get_current_user),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    all_time: bool = Query(default=False),
) -> schemas.WorkbenchSummaryOut:
    return schemas.WorkbenchSummaryOut.model_validate(
        service.workbench_summary(db, user=user, from_date=from_date, to_date=to_date, all_time=all_time)
    )
