"""选项词典的整组写入校验及历史选项保护。"""
from sqlalchemy.orm import Session

from app.core.errors import PermissionDenied, Validation
from app.core.security import PERM_POLICY_START_DATE, CurrentUser
from app.settings.field_definitions.catalog_seed import accounting_attribute_options
from app.settings.options import schemas
from app.settings.options.usage import STUDIO_CATEGORY_DIRECTIONS, used_counterparty_types, used_studio_categories
from app.shared.business_period import PERIOD_CONFIG_CODE
from app.shared.options.fixed_option_codes import REMINDER_CODE, WECHAT_FOLLOWUP_RESERVED_CODES, WECHAT_FOLLOWUP_STATUS_CODE
from app.shared.reminder_config import validate_reminder_options

MANAGED_OPTION_CODES = frozenset({
    "CUSTOMER_SOURCE", "SUPPLIER_SOURCE", "INTERMEDIARY_PLATFORM", "INTERMEDIARY_TYPE",
    "COMPENSATION_TYPE", "STUDIO_EXPENSE_ITEM", "STUDIO_INCOME_ITEM", "COUNTERPARTY_TYPE",
})
OPTION_CAPABILITIES = {
    WECHAT_FOLLOWUP_STATUS_CODE: frozenset({"disable"}),
    "LEAD_TYPE": frozenset({"disable", "default"}),
    "CUSTOMER_SOURCE": frozenset({"disable", "default"}),
    "COUNTERPARTY_TYPE": frozenset({"disable", "default"}),
    "POOL_TYPE": frozenset({"disable", "default"}),
    "SUPPLIER_SOURCE": frozenset({"disable"}),
    "INTERMEDIARY_PLATFORM": frozenset({"disable", "default"}),
    "INTERMEDIARY_TYPE": frozenset({"disable", "default"}),
    "COMPENSATION_TYPE": frozenset({"disable", "default"}),
    "STUDIO_EXPENSE_ITEM": frozenset({"disable", "default"}),
    "STUDIO_INCOME_ITEM": frozenset({"disable", "default"}),
}


def validate_options(
    db: Session, user: CurrentUser, code: str, options: list[schemas.OptionItem], *, previous: list[dict] | None = None,
) -> list[dict]:
    """新建和整组更新共用同一套选项规则。业务提醒允许不同配置项的值相同。"""
    incoming = [item.model_dump() for item in options]
    values = [item["value"].strip() for item in incoming]
    labels = [item["label"].strip() for item in incoming]
    if any("\x00" in item["value"] or "\x00" in item["label"] for item in incoming):
        raise Validation("字典项不能包含空字符")
    if any(not value for value in values):
        raise Validation("字典项编码不能为空")
    if any(item["value"] != value for item, value in zip(incoming, values)):
        raise Validation("字典项编码首尾不能有空白")
    if any(not label for label in labels):
        raise Validation("展示文案不能为空")
    if len(set(values)) != len(values) or (code != REMINDER_CODE and len(set(labels)) != len(labels)):
        raise Validation("字典项编码和名称不能重复")
    if code == WECHAT_FOLLOWUP_STATUS_CODE and any(item["value"] in WECHAT_FOLLOWUP_RESERVED_CODES for item in incoming):
        raise Validation("跟进状态不能使用保留编码")
    if code == REMINDER_CODE:
        _validate_reminders(db, user, incoming, previous or [])
    if code == PERIOD_CONFIG_CODE:
        if len(incoming) != 1 or incoming[0]["value"] != "start_day":
            raise Validation("每月起始日必须为 1 至 31 的整数")
        day = incoming[0]["label"]
        if not day.isascii() or not day.isdigit() or not 1 <= int(day) <= 31:
            raise Validation("每月起始日必须为 1 至 31 的整数")
    if code == "FUND_FLOW_ACCOUNTING_ATTRIBUTE" and incoming != accounting_attribute_options():
        raise Validation("核算属性取值与名称由系统统一维护")

    capabilities = OPTION_CAPABILITIES.get(code, frozenset())
    if "disable" not in capabilities and any("disabled" in item for item in incoming):
        raise Validation("该字典不支持停用选项")
    if "default" not in capabilities and any("is_default" in item for item in incoming):
        raise Validation("该字典不支持默认选项")
    defaults = [item for item in incoming if item.get("is_default")]
    if len(defaults) > 1 or any(item.get("disabled") for item in defaults):
        raise Validation("默认选项只能有一个，且须为启用状态")
    return incoming


def _validate_reminders(db: Session, user: CurrentUser, options: list[dict], previous: list[dict]) -> None:
    validate_reminder_options(options, db)

    def start_date(items: list[dict]) -> str | None:
        return next((item["label"] for item in items if item["value"] == "profit_start_date"), None)

    if start_date(options) != start_date(previous) and not user.has(PERM_POLICY_START_DATE):
        raise PermissionDenied("修改分润起算日期需要分润规则管理权限")


def validate_replacement(
    db: Session, code: str, previous: list[dict], incoming: list[dict], *, editable: bool,
) -> list[dict]:
    """验证编码、顺序及已使用选项，返回本次允许移除且需要归档的原选项。"""
    # 业务提醒可随配置版本增减。核算属性已与系统统一定义核对，不再受历史选项限制。
    if code in {REMINDER_CODE, "FUND_FLOW_ACCOUNTING_ATTRIBUTE"}:
        return []

    old = {item["value"]: item for item in previous}
    if editable or code in MANAGED_OPTION_CODES:
        if any(item["value"] not in old for item in incoming):
            raise Validation("字典项编码不可修改，新增选项请使用新增接口")
    if code in MANAGED_OPTION_CODES:
        if any(item.get("behavior") != old[item["value"]].get("behavior") for item in incoming):
            raise Validation("字典项业务含义不可修改")

    if not editable:
        if [item["value"] for item in incoming] != [item["value"] for item in previous]:
            raise Validation(
                "该选项词典为后端死枚举：不能增删选项或调整顺序，只能修改展示文案",
                details={"code": code},
            )
        return []

    kept = {item["value"] for item in incoming}
    removed = [item for item in previous if item["value"] not in kept]
    if removed and code in STUDIO_CATEGORY_DIRECTIONS:
        used = used_studio_categories(db, code)
        if any(item["value"] in used for item in removed):
            raise Validation("科目已有流水使用，不能删除；可选择停用")
    if removed and code == "COUNTERPARTY_TYPE":
        used = used_counterparty_types(db)
        if any(item["value"] in used for item in removed):
            raise Validation("合作方类型已有档案使用，不能删除；可选择停用")
    if removed and code == WECHAT_FOLLOWUP_STATUS_CODE:
        raise Validation("跟进状态不能删除；可选择停用")
    return removed
