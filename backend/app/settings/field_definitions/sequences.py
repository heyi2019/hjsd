"""业务编号序列服务。"""
from __future__ import annotations
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.domain.form_scopes import FORM_SCOPES
from app.domain.options import OptionSet
from app.domain.trade_models.form_config import OrderFormField
from app.shared.numbering import allocate_number
from app.shared.option_codes import normalize_option_prefix, option_sequence_key
from app.domain.foundation import DocumentSequence, OrderTypeDef

RETIRED_SEQUENCE_KEYS = frozenset({"ATTACHMENT", "QUALITY_ISSUE", "IMPORT", "INSTALLMENT"})


def initialize_editable_option_sequences(session: Session) -> None:
    """为可新增的选项词典建立序列，并覆盖现有及归档编码。"""
    from app.settings.field_definitions.catalog_seed import builtin_option_set_policy
    from app.settings.options.business_dictionary import BUSINESS_DICTIONARY_TEXT
    from app.shared.business_period import PERIOD_CONFIG_CODE
    from app.shared.fixed_option_codes import COMPANY_PROFIT_CODE, REMINDER_CODE
    from app.shared.option_archive import OPTION_ITEM_ARCHIVE, archived_values_from
    from app.shared.option_codes import sync_option_sequence

    session.flush()
    # 归档字典是所有可编辑词典共用的单行；循环外取一次，避免逐 code 重复查询（N+1）。
    archived_items = session.scalar(
        select(OptionSet.options).where(OptionSet.code == OPTION_ITEM_ARCHIVE)
    ) or []
    _, fixed = builtin_option_set_policy()
    excluded = fixed | {BUSINESS_DICTIONARY_TEXT, PERIOD_CONFIG_CODE, COMPANY_PROFIT_CODE, REMINDER_CODE}
    for row in session.scalars(select(OptionSet).where(OptionSet.editable.is_(True))).all():
        if row.code in excluded:
            continue
        try:
            normalize_option_prefix(row.code)
        except ValueError:
            continue
        values = [item["value"] for item in row.options or [] if isinstance(item, dict) and isinstance(item.get("value"), str)]
        sync_option_sequence(session, f"option-set:{row.code}", row.code, values + archived_values_from(archived_items, row.code))

# ----------------------------------------------------------------------- 编号
def next_order_no(session: Session, order_type: OrderTypeDef) -> str:
    """按业务独立递增分配 `HS0001` / `TH0001` 之类编号。"""
    return allocate_number(session, order_type.sequence_key)
def list_sequences(session: Session) -> list[DocumentSequence]:
    return list(session.scalars(
        select(DocumentSequence)
        .where(DocumentSequence.sequence_key.not_in(RETIRED_SEQUENCE_KEYS))
        .order_by(DocumentSequence.sequence_key)
    ))


def option_sequence_descriptions(session: Session) -> dict[str, tuple[str, str]]:
    """根据现有配置查找内部序列对应的显示名称与实际编码前缀。"""
    descriptions = {
        option_sequence_key("fund-pool"): ("资金账户", "pool_"),
        option_sequence_key("team"): ("团队", "team_"),
    }
    for code, label in session.execute(select(OptionSet.code, OptionSet.label)):
        try:
            prefix = normalize_option_prefix(code)
        except ValueError:
            continue
        descriptions[option_sequence_key(f"option-set:{code}")] = (label, f"{prefix}_")

    scope_labels = {scope.code: scope.label for scope in FORM_SCOPES}
    for scope, key, label in session.execute(select(
        OrderFormField.order_type_code, OrderFormField.field_key, OrderFormField.label,
    )):
        try:
            prefix = normalize_option_prefix(key)
        except ValueError:
            continue
        descriptions[option_sequence_key(f"form:{scope}:{key}")] = (
            f"{scope_labels.get(scope, scope)} · {label}", f"{prefix}_",
        )
    return descriptions
