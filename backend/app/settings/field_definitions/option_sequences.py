"""内置和可编辑字典的编号规则，供建库和原地升级共用。"""
from collections.abc import Mapping

from sqlalchemy.orm import Session

from app.domain.options import BUSINESS_DICTIONARY_TEXT, OptionSet
from app.shared.business_period import PERIOD_CONFIG_CODE
from app.shared.options.fixed_option_codes import COMPANY_PROFIT_CODE, REMINDER_CODE, RETIRED_OPTION_CODES
from app.shared.options.option_archive import OPTION_ITEM_ARCHIVE, archived_values_from
from app.shared.options.option_codes import normalize_option_prefix, option_sequence_key, sync_option_sequence

RETIRED_SEQUENCE_KEYS = frozenset({
    "ATTACHMENT", "QUALITY_ISSUE", "IMPORT", "INSTALLMENT",
    option_sequence_key("option-set:POOL_TYPE"), option_sequence_key("form:SYSPOOL:pool_type"),
})


def sync_editable_option_sequences(
    session: Session, options: Mapping[str, OptionSet], *, fixed: frozenset[str],
) -> None:
    """复用调用方的字典快照，序列同时覆盖现有编码及已移除的历史编码。"""
    archive = options.get(OPTION_ITEM_ARCHIVE)
    archived_items = (archive.options or []) if archive is not None else []
    excluded = fixed | RETIRED_OPTION_CODES | {BUSINESS_DICTIONARY_TEXT, PERIOD_CONFIG_CODE, COMPANY_PROFIT_CODE, REMINDER_CODE}
    for code, row in options.items():
        if not row.editable or code in excluded:
            continue
        try:
            prefix = normalize_option_prefix(code)
        except ValueError:
            continue
        values = [item["value"] for item in row.options or [] if isinstance(item, dict) and isinstance(item.get("value"), str)]
        values.extend(archived_values_from(archived_items, code))
        sync_option_sequence(session, f"option-set:{code}", prefix, values)
