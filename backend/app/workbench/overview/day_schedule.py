"""工作台全员共用的五个时段、欢迎语和背景切换时间。"""
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_SCHEDULE_MANAGE
from app.domain.enums import AuditAction
from app.domain.options import OptionSet
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import WORKBENCH_DAY_IMAGE_CODES, WORKBENCH_DAY_SCHEDULE_CODE
from app.shared.options.option_store import ensure_locked
from app.workbench.overview.day_schedule_images import replace_images

PeriodKey = Literal["predawn", "morning", "noon", "afternoon", "evening"]


class DayPeriod(BaseModel, extra="forbid"):
    start: str = Field(pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")
    greeting: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40, pattern=r"^[^\x00]+$")]
    image: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class DaySchedule(BaseModel, extra="forbid"):
    predawn: DayPeriod
    morning: DayPeriod
    noon: DayPeriod
    afternoon: DayPeriod
    evening: DayPeriod

    @model_validator(mode="after")
    def increasing_starts(self) -> "DaySchedule":
        # 凌晨可以晚于零点，首段开始前沿用前一天的晚上。
        if not self.predawn.start < self.morning.start < self.noon.start < self.afternoon.start < self.evening.start:
            raise ValueError("工作台各时段的开始时间须严格递增")
        return self


class DayScheduleOut(BaseModel, extra="forbid"):
    schedule: DaySchedule


class LoginBackgroundPeriod(BaseModel, extra="forbid"):
    start: str
    image: str | None = None


class LoginBackgroundOut(BaseModel, extra="forbid"):
    schedule: dict[PeriodKey, LoginBackgroundPeriod]


class DayScheduleUpdate(DayScheduleOut):
    expected_schedule: DaySchedule
    images: dict[PeriodKey, str | None] = Field(default_factory=dict)


_DEFAULT = DaySchedule(
    predawn=DayPeriod(start="00:00", greeting="凌晨好"),
    morning=DayPeriod(start="06:00", greeting="上午好"),
    noon=DayPeriod(start="11:00", greeting="中午好"),
    afternoon=DayPeriod(start="13:00", greeting="下午好"),
    evening=DayPeriod(start="18:00", greeting="晚上好"),
)


def _stored(options: list | None) -> DaySchedule:
    return DaySchedule.model_validate(options[0]) if options else _DEFAULT


def read_schedule(db: Session) -> DayScheduleOut:
    options = db.scalar(select(OptionSet.options).where(
        OptionSet.code == WORKBENCH_DAY_SCHEDULE_CODE, OptionSet.group == "SYSTEM", OptionSet.editable.is_(False),
    ))
    return DayScheduleOut(schedule=_stored(options))


def read_login_background(db: Session) -> LoginBackgroundOut:
    schedule = read_schedule(db).schedule
    return LoginBackgroundOut(schedule={
        key: LoginBackgroundPeriod(start=period.start, image=period.image)
        for key, period in schedule
    })


def save_schedule(db: Session, user: CurrentUser, payload: DayScheduleUpdate) -> DayScheduleOut:
    if not user.has(PERM_SCHEDULE_MANAGE):
        raise PermissionDenied("没有管理欢迎语与背景的权限")
    row = ensure_locked(db, WORKBENCH_DAY_SCHEDULE_CODE, "工作台欢迎语与图片时间", user.username)
    if row.editable or row.group != "SYSTEM":
        raise Validation("工作台时段配置编码已被占用")
    previous = _stored(row.options)
    if previous != payload.expected_schedule:
        raise Conflict("工作台时段已被修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    # 图片标识由服务端对最终存储内容取摘要，客户端只能经 images 替换或清除。
    schedule = payload.schedule.model_copy(deep=True)
    if any(getattr(schedule, key).image != getattr(previous, key).image for key in WORKBENCH_DAY_IMAGE_CODES):
        raise Validation("不能直接修改图片标识，请上传图片或恢复默认")
    for key, digest in replace_images(db, payload.images, actor=user.username).items():
        getattr(schedule, key).image = digest
    result = DayScheduleOut(schedule=schedule)
    row.options = [schedule.model_dump(exclude_none=True)]
    row.updated_by = user.username
    record_audit(
        db, action=AuditAction.OPTION_SET_UPDATE, entity_type="option_set", entity_id=row.code,
        actor=user.username, before={"schedule": previous.model_dump(exclude_none=True)},
        after=result.model_dump(exclude_none=True),
    )
    return result
