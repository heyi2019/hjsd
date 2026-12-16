"""校验业务选项的停用状态。"""
from collections.abc import Iterable

from sqlalchemy.orm import Session

from app.shared.options.option_status import reject_disabled_options


def validate_enabled_options(session: Session, code: str, values: Iterable[str], *, field: str) -> None:
    selected = {value.strip() for value in values if isinstance(value, str) and value.strip()}
    reject_disabled_options(session, code, selected, field=field)
