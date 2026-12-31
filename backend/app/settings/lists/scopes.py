"""lists.scopes：列表列清单注册表（全站单一事实源）。

与 `domain.form_scopes` 同构：设置页「列表字段」的作用域与列中文名按业务域在 definitions 定义，
经 GET /list-columns 下发；前端不再维护第二份列名清单，避免三处文案漂移。

`locked` 字段保留备用，但**当前所有列均可隐藏与调序**（含身份列/操作列）；
隐藏操作列会失去行内操作入口，可通过「恢复默认」一键找回，属用户自主配置。

`value_set` 声明「这一列的取值是 option_sets 里哪组字典的代码值」（如 ORDER_STATUS）。
列注册表只声明归属，不复制字典文案：导出时由 lists.get_value_labels() 现查 option_sets
表组装「代码值 → 中文」，因此管理员改了可编辑字典，导出口径会跟着变。
没有 value_set 的列（金额/日期/文本）不做值翻译。
"""
from __future__ import annotations

from .definitions import business, customers, finance, operations, settings
from .definitions.operations import ANALYSIS_SCOPES
from .definitions.types import ListColumn, ListScope

UI_ONLY_KEYS = frozenset({"actions", "proof_files"})

# 顺序对应配置页的列表选择器，跨域定义按原展示顺序注册。
LIST_SCOPES: tuple[ListScope, ...] = (
    business.LEDGER,
    business.INVENTORY,
    business.INSTALLMENT,
    customers.CUSTOMER,
    customers.COUNTERPARTY,
    customers.LEAD,
    business.REBATE_DETAIL,
    finance.CASHFLOW,
    finance.FUND_POOLS,
    finance.DEPOSITS,
    finance.RECONCILIATIONS,
    finance.PROOF_CHECKS,
    operations.RPT_PAYROLL_EXPENSES,
    operations.RPT_INVESTMENT,
    operations.RPT_MONTHLY_PNL,
    operations.RPT_COMMISSION,
    *ANALYSIS_SCOPES.values(),
    operations.RPT_DAILY_PNL,
    operations.RPT_BUSINESS_PNL,
    operations.RPT_ORDER_PROFIT,
    settings.AUDIT_LOG,
    finance.STUDIO_COMPARISON,
    finance.STUDIO_CASHFLOW,
    settings.USERS,
    settings.GAME_TYPES,
    settings.ORDER_IMPORT_HISTORY,
    finance.PAYROLL,
    customers.WECHAT_CONVERSATIONS,
    settings.AI_FINDER_TRAINING,
    settings.AI_ARTWORK_TRAINING,
    settings.AI_DESCRIPTION_TRAINING,
    settings.AI_ACQUISITION_TRAINING,
    settings.AI_USAGE,
    settings.TEAMS,
    settings.CONFIG_POOLS,
    settings.ORDER_TYPES,
    settings.GAME_CATALOG,
    settings.OPTION_DICTIONARY,
    operations.WEIBO_PRODUCTS,
)

SCOPE_MAP: dict[str, ListScope] = {scope.code: scope for scope in LIST_SCOPES}


def get_scope(code: str) -> ListScope | None:
    return SCOPE_MAP.get(code)


# 报表导出（GET /reports/{name}/export.csv）与列配置的桥：报表名 → 列作用域。
# 导出据此只导「当前可见列」，并沿用注册表里的中文表头与顺序，
# 使「界面看到的列」与「导出的列」是同一份口径。
REPORT_COLUMN_SCOPES: dict[str, str] = {
    "daily-pnl": "RPT_DAILY_PNL",
    "monthly-pnl": "RPT_MONTHLY_PNL",
    "commission": "RPT_COMMISSION",
    "business-pnl": "RPT_BUSINESS_PNL",
    "order-profit": "RPT_ORDER_PROFIT",
}


def report_scope(report_name: str) -> ListScope | None:
    """报表名对应的列作用域（大小写/空白不敏感）；未登记返回 None。"""
    return get_scope(REPORT_COLUMN_SCOPES.get(report_name.strip().lower(), ""))


__all__ = [
    "ANALYSIS_SCOPES",
    "LIST_SCOPES",
    "REPORT_COLUMN_SCOPES",
    "SCOPE_MAP",
    "ListColumn",
    "ListScope",
    "get_scope",
    "report_scope",
]
