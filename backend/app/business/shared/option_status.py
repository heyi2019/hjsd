"""校验业务选项的停用状态。"""
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.options import OptionSet


def validate_enabled_options(session: Session, code: str, values: Iterable[str], *, field: str) -> None:
    selected = {value.strip() for value in values if isinstance(value, str) and value.strip()}
    if not selected:
        return
    row = session.scalar(select(OptionSet).where(OptionSet.code == code))
    if row and any(item.get("value") in selected and item.get("disabled") for item in (row.options or [])):
        raise Validation("选项已停用，请重新选择", details={"field": field})
