"""业务编号序列服务。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.form_scopes import FORM_SCOPES
from app.domain.foundation import DocumentSequence, OrderTypeDef
from app.domain.options import OptionSet
from app.shared.options.fixed_option_codes import RETIRED_OPTION_CODES
from app.domain.trade_models.form_config import OrderFormField
from app.settings.field_definitions.catalog_seed import builtin_option_set_policy
from app.settings.field_definitions.option_sequences import RETIRED_SEQUENCE_KEYS, sync_editable_option_sequences
from app.shared.numbering import allocate_number
from app.shared.options.option_archive import OPTION_ITEM_ARCHIVE
from app.shared.options.option_codes import normalize_option_prefix, option_sequence_key


def initialize_editable_option_sequences(session: Session) -> None:
    """原地升级已有库时读取当前词典和归档，不重新播种管理员配置。"""
    session.flush()
    rows = session.scalars(select(OptionSet).where(
        OptionSet.editable.is_(True) | (OptionSet.code == OPTION_ITEM_ARCHIVE)
    ))
    _, fixed = builtin_option_set_policy()
    sync_editable_option_sequences(session, {row.code: row for row in rows}, fixed=fixed)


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
    for code, label in session.execute(select(OptionSet.code, OptionSet.label).where(OptionSet.code.not_in(RETIRED_OPTION_CODES))):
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
