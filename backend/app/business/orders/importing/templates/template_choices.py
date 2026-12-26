"""新订单主表的下拉选项和粘贴值校验。"""
from collections import Counter
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.foundation import GameTypeOption
from app.domain.users import User
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from app.settings.lists.export_labels import COLUMN_VALUE_LABELS

from app.business.orders.importing.parsing.parser import ImportTable
from app.business.orders.importing.field_definitions import OPERATOR_COLUMNS
from app.business.orders.importing.references.operator_reference import resolve_operators

ORDER_CODES = {
    COLUMN_VALUE_LABELS["inventory_type"][item["business_type"]]: code
    for code, item in BUSINESS_CLASSIFICATION.items()
}


def active_template_options(session: Session) -> tuple[Sequence[str], Sequence[str]]:
    users = session.execute(select(User.username, User.display_name, User.is_active)
                            .order_by(User.display_name, User.username)).all()
    counts = Counter(name for _, name, _ in users)
    operators = [f"{name}（{username}）" if name and counts[name] > 1 else name or username
                 for username, name, active in users if active]
    games = session.scalars(select(GameTypeOption.name).where(
        GameTypeOption.is_active.is_(True)
    ).order_by(GameTypeOption.name)).all()
    return operators, games


def main_choices(operators: Sequence[str], games: Sequence[str]) -> dict[str, Sequence[str]]:
    return {
        "业务类型": tuple(ORDER_CODES),
        "游戏类型": games,
        **{label: operators for label in OPERATOR_COLUMNS},
    }


def validate_main_choices(session: Session, table: ImportTable) -> None:
    if "业务模式" in table.headers:
        raise Validation("请删除业务模式列或下载新版模板，系统将按业务类型自动匹配", details={"field": "业务模式"})
    choices = main_choices(*active_template_options(session))
    columns = [(table.headers.index(name), name, set(options))
               for name, options in choices.items() if name in table.headers]
    for row in table.rows:
        for index, field, options in columns:
            value = row.values[index].strip()
            if value and value not in options:
                if field in OPERATOR_COLUMNS:
                    if resolve_operators(session, value, {"sheet": row.sheet, "row": row.row, "field": field}) is not None:
                        continue
                raise Validation(f"{field}不在当前下拉选项中，请重新选择",
                                 details={"sheet": row.sheet, "row": row.row, "field": field})
