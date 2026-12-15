"""检查动态字典所选值的停用状态。"""
from collections.abc import Collection

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.options import OptionSet


def reject_disabled_options(
    session: Session,
    code: str,
    values: Collection[str],
    *,
    field: str,
    message: str = "选项已停用，请重新选择",
) -> None:
    if not values:
        return
    row = session.scalar(select(OptionSet).where(OptionSet.code == code))
    if row and any(item.get("value") in values and item.get("disabled") for item in (row.options or [])):
        raise Validation(message, details={"field": field})
