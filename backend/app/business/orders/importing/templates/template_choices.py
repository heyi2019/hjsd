"""新订单主表的下拉选项和粘贴值校验。"""
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.foundation import GameTypeOption
from app.domain.users import User
from app.settings.field_definitions.classification import BUSINESS_CLASSIFICATION
from app.settings.lists.export_labels import COLUMN_VALUE_LABELS

from app.business.orders.importing.parsing.parser import ImportTable

ORDER_CODES = {
    COLUMN_VALUE_LABELS["inventory_type"][item["business_type"]]: code
    for code, item in BUSINESS_CLASSIFICATION.items()
}


def active_template_options(session: Session) -> tuple[Sequence[str], Sequence[str]]:
    operators = session.scalars(select(User.username).where(User.is_active.is_(True)).order_by(User.username)).all()
    games = session.scalars(select(GameTypeOption.name).where(
        GameTypeOption.is_active.is_(True)
    ).order_by(GameTypeOption.name)).all()
    return operators, games


def main_choices(operators: Sequence[str], games: Sequence[str]) -> dict[str, Sequence[str]]:
    return {
        "业务类型": tuple(ORDER_CODES),
        "入库操作人": operators, "售卖操作人": operators, "游戏/产品类型": games,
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
                raise Validation(f"{field}不在当前下拉选项中，请重新选择",
                                 details={"sheet": row.sheet, "row": row.row, "field": field})
