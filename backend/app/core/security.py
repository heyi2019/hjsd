"""core.security：角色权限点、权限依赖与令牌载荷校验（BAS-05-01）。

两级授权：**角色权限 + 数据范围**（权限矩阵 §1）。接口必须二次鉴权，
前端隐藏菜单不构成权限控制。查看者直接调用写接口返回 `403 PERMISSION_DENIED`。

JWT 和密码摘要实现位于 `core.tokens`；本模块负责角色权限矩阵与令牌载荷校验。
开发/测试环境允许 `X-Dev-User` 直通，生产环境一律拒绝。

需要查库的认证依赖位于 `app/settings/auth/session.py`，负责人范围查询位于
`app/shared/scope.py`。本模块只依赖 core 自身，不依赖 ORM。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable, Sequence

from app.core.errors import AuthError

# ------------------------------------------------------------------ 角色与权限点
ROLE_ADMIN = "ADMIN"
# 使用已有角色扩展命名空间，固定保留码不由自定义角色生成器分配。
ROLE_SUPER_ADMIN = "CUSTOM_SUPER_ADMIN"
ADMIN_ROLES = frozenset({ROLE_ADMIN, ROLE_SUPER_ADMIN})
CAPITAL_PERMISSIONS = frozenset({"studio.invest", "studio.withdraw"})
# 工作室资本收支科目 -> (方向, 所需权限)：settings 附件访问与 finance 写入共用，
# 下沉到 core 避免 settings -> finance 反向依赖。
STUDIO_CAPITAL = {"投资款": ("IN", "studio.invest"), "利润提取": ("OUT", "studio.withdraw")}
ROLE_OPERATOR = "OPERATOR"
ROLE_FINANCE = "FINANCE"
ROLE_AUDITOR = "AUDITOR"
ROLE_VIEWER = "VIEWER"
ROLE_EMPLOYEE = "EMPLOYEE"

ALL_ROLES: tuple[str, ...] = (ROLE_ADMIN, ROLE_OPERATOR, ROLE_FINANCE, ROLE_AUDITOR, ROLE_VIEWER, ROLE_EMPLOYEE)
SYSTEM_ROLE_LABELS: dict[str, str] = {
    ROLE_SUPER_ADMIN: "超级管理员",
    ROLE_ADMIN: "系统管理员", ROLE_OPERATOR: "业务经办人", ROLE_FINANCE: "财务",
    ROLE_AUDITOR: "审核人", ROLE_VIEWER: "查看人", ROLE_EMPLOYEE: "普通员工",
}


def configured_role_name(code: str, name: str) -> str:
    """系统角色仅有状态记录时仍使用其默认显示名称。"""
    return SYSTEM_ROLE_LABELS.get(code, name) if name == code else name

# 有序版本供 CHECK 约束生成使用：保证生成的 SQL 字符串稳定、与迁移基线逐字一致。
OWNER_SCOPE_ORDER: tuple[str, ...] = ("SELF", "TEAM", "ALL")
OWNER_SCOPES: frozenset[str] = frozenset(OWNER_SCOPE_ORDER)

PERM_ARTWORK_USE = "artwork.use"
PERM_ARTWORK_VALUE_MANAGE = "artwork.value.manage"
PERM_ARTWORK_CONFIGURE = "artwork.configure"
PERM_ARTWORK_USAGE_READ = "artwork.usage.read"
PERM_WECHAT_READ = "wechat.read"
PERM_WECHAT_EXPORT = "wechat.export"
PERM_WECHAT_MANAGE = "wechat.manage"
PERM_WECHAT_FOLLOWUP = "wechat.followup"
PERM_CUSTOMER_READ = "customer.read"
PERM_CUSTOMER_EXPORT = "customer.export"
PERM_CUSTOMER_CREATE = "customer.create"
PERM_CUSTOMER_UPDATE = "customer.update"
PERM_CUSTOMER_CONTACT_READ = "customer.contact.read"
PERM_CUSTOMER_CONTACT_EXPORT = "customer.contact.export"
PERM_CUSTOMER_CONTACT_WRITE = "customer.contact.write"
PERM_CUSTOMER_MERGE = "customer.merge"
PERM_COUNTERPARTY_READ = "counterparty.read"
PERM_COUNTERPARTY_MANAGE = "counterparty.manage"
PERM_ORDER_CREATE = "order.create"
PERM_ORDER_PASSWORD_READ = "order.password.read"
PERM_ORDER_UPDATE = "order.update"
PERM_ORDER_EVENT_POST = "order.event.post"
PERM_ORDER_SALE = "order.sale"
PERM_ORDER_CANCEL = "order.cancel"
PERM_ORDER_ALLOCATION_READ = "order.allocation.read"
PERM_ORDER_ALLOCATION_MANAGE = "order.allocation.manage"
PERM_FINANCE_ORDER_EVENT_POST = "finance.order.event.post"
PERM_FINANCE_READ = "finance.read"
PERM_CASHFLOW_EXPORT = "cashflow.export"
PERM_INSTALLMENT_EXPORT = "installment.export"
PERM_DEPOSIT_POST = "deposit.post"
PERM_STUDIO_CREATE = "studio.create"
PERM_STUDIO_UPDATE = "studio.update"
PERM_STUDIO_DELETE = "studio.delete"
PERM_DEPOSIT_UPDATE = "deposit.update"
PERM_DEPOSIT_RELEASE = "deposit.release"
PERM_DEPOSIT_LOSS = "deposit.loss"
PERM_RECONCILIATION_CREATE = "reconciliation.create"
PERM_RECONCILIATION_RESOLVE = "reconciliation.resolve"
PERM_RECONCILIATION_CALIBRATE = "reconciliation.calibrate"
PERM_RECONCILIATION_CORRECT = "reconciliation.correct"
PERM_TRANSFER_POST = "finance.transfer"
PERM_POLICY_MANAGE = "policy.manage"
PERM_FIELD_DEFINITION_MANAGE = "field-definition.manage"
PERM_AUDIT_READ = "audit.read"
PERM_POOL_MANAGE = "pool.manage"
PERM_ORDER_TYPE_MANAGE = "order-type.manage"
PERM_INVESTMENT_READ = "investment.read"
PERM_REPORT_READ = "report.read"
PERM_REPORT_EXPORT = "report.export"
PERM_ORDER_READ = "order.read"
PERM_INVENTORY_READ = "inventory.read"
PERM_INSTALLMENT_READ = "installment.read"
PERM_ORDER_EXPORT = "order.export"
PERM_INVENTORY_EXPORT = "inventory.export"
PERM_INVENTORY_SALE = "inventory.sale"
PERM_INVENTORY_CANCEL = "inventory.cancel"
PERM_AI_SETTINGS = "option-set.ai"
PERM_INSTALLMENT_RECOVER = "installment.recover"
PERM_INSTALLMENT_DEFAULT = "installment.default"
PERM_INSTALLMENT_WAIVE = "installment.waive"
PERM_INSTALLMENT_EXTEND = "installment.extend"
PERM_INSTALLMENT_PAY = "installment.pay"
PERM_INSTALLMENT_SETTLE = "installment.settle"
PERM_INSTALLMENT_CANCEL = "installment.cancel"
PERM_WECHAT_READ_TEAM = "wechat.read.team"
PERM_WECHAT_READ_ALL = "wechat.read.all"
PERM_FINANCE_CENTER = "finance.center"
PERM_FINANCE_OVERVIEW_READ = "finance.overview.read"
PERM_CASHFLOW_READ = "cashflow.read"
PERM_CASHFLOW_READ_STUDIO = "cashflow.read.studio"
PERM_DEPOSIT_READ = "deposit.read"
PERM_DEPOSIT_READ_STUDIO = "deposit.read.studio"
PERM_REBATE_READ = "rebate.read"
PERM_STUDIO_READ = "studio.read"
PERM_RECONCILIATION_READ = "reconciliation.read"
PERM_FINANCE_DETAIL_READ = "finance.detail.read"
PERM_POLICY_READ = "policy.read"
PERM_POLICY_START_DATE = "policy.start-date"
PERM_SCHEDULE_MANAGE = "schedule.manage"
PERM_ROLE_MANAGE = "role.manage"
PERM_TEAM_CREATE = "team.create"
PERM_TEAM_STATUS = "team.status"
PERM_USER_STATUS = "user.status"
PERM_USER_MANAGE = "user.manage"
PERM_PAYROLL_READ = "payroll.read"
PERM_PAYROLL_READ_ALL = "payroll.read.all"
PERM_PAYROLL_MANAGE = "payroll.manage"
PERM_PAYROLL_CONFIRM = "payroll.confirm"
PERM_PAYROLL_PAY = "payroll.pay"
PERM_OPTION_SET_MANAGE = "option-set.manage"

PERM_COUNTERPARTY_CREATE = "counterparty.create"
PERM_COUNTERPARTY_UPDATE = "counterparty.update"
PERM_COUNTERPARTY_MERGE = "counterparty.merge"
PERM_LEAD_CREATE = "lead.create"
PERM_LEAD_UPDATE = "lead.update"
PERM_LEAD_CLOSE = "lead.close"
PERM_LEAD_CONVERT = "lead.convert"
PERM_DICTIONARY_UPDATE = "dictionary.update"
PERM_LIST_COLUMN_CREATE = "list-column.create"
PERM_LIST_COLUMN_SOURCE = "list-column.source"
PERM_ORDER_IMPORT = "order.import"
PERM_ORDER_IMPORT_EDIT = "order.import.edit"
PERM_ORDER_IMPORT_REVERT = "order.import.revert"
PERM_USER_UPDATE = "user.update"
PERM_USER_RESET_PASSWORD = "user.reset-password"
PERM_NOTIFICATION_READ = "notification.read"
PERM_NOTIFICATION_PROFIT = "notification.profit"
PERM_AI_FINDER_USE = "ai-finder.use"
PERM_WEIBO_USE = "weibo.use"
PERM_ACCOUNT_SELF = "account.self"
PERM_RELEASE_READ = "release.read"
PERM_ORDER_LINK_CUSTOMER = "order.link.customer"
PERM_ORDER_LINK_COUNTERPARTY = "order.link.counterparty"
PERM_DEPOSIT_LINK = "deposit.link"

# 旧角色按原有能力继承拆出的权限。新保存的显式授权不使用此表推导。
SPLIT_GRANT_SOURCES = {
    "lead.read": frozenset({'customer.read'}),
    "deposit.post.studio": frozenset({'deposit.post'}),
    "deposit.update.studio": frozenset({'deposit.update'}),
    "deposit.release.studio": frozenset({'deposit.release'}),
    "deposit.loss.studio": frozenset({'deposit.loss'}),
    "deposit.link.studio": frozenset({'deposit.link'}),
    "weibo.collect": frozenset({'weibo.use'}),
    "weibo.edit": frozenset({'weibo.use'}),
    "weibo.publish": frozenset({'weibo.use'}),
    "weibo.settings": frozenset({'weibo.use'}),
    "report.pnl.read": frozenset({'finance.read', 'report.read'}),
    "report.pnl.export": frozenset({'finance.read', 'report.export', 'report.read'}),
    "report.profit.read": frozenset({'finance.read', 'report.read'}),
    "report.profit.export": frozenset({'finance.read', 'report.export', 'report.read'}),
    "report.performance.read": frozenset({'finance.read', 'report.read'}),
    "report.performance.export": frozenset({'finance.read', 'report.export', 'report.read'}),
    "option-set.ai": frozenset({'option-set.manage'}),
    "option-set.customer": frozenset({'option-set.manage'}),
    "option-set.studio": frozenset({'option-set.manage'}),
    "option-set.reminders": frozenset({'option-set.manage'}),
    "role.create": frozenset({'role.manage'}),
    "role.status": frozenset({'role.manage'}),
    "role.delete": frozenset({'role.manage'}),
}

ALL_PERMISSIONS: frozenset[str] = frozenset(
    {
        PERM_ARTWORK_USE,
        PERM_ARTWORK_VALUE_MANAGE,
        PERM_ARTWORK_CONFIGURE,
        PERM_ARTWORK_USAGE_READ,
        PERM_WECHAT_READ,
        PERM_WECHAT_EXPORT,
        PERM_WECHAT_MANAGE,
        PERM_WECHAT_FOLLOWUP,
        PERM_CUSTOMER_READ,
        PERM_CUSTOMER_EXPORT,
        PERM_CUSTOMER_CREATE,
        PERM_CUSTOMER_UPDATE,
        PERM_CUSTOMER_CONTACT_READ,
        PERM_CUSTOMER_CONTACT_EXPORT,
        PERM_CUSTOMER_CONTACT_WRITE,
        PERM_CUSTOMER_MERGE,
        PERM_COUNTERPARTY_READ,
        PERM_COUNTERPARTY_MANAGE,
        PERM_ORDER_CREATE,
        PERM_ORDER_PASSWORD_READ,
        PERM_ORDER_UPDATE,
        PERM_ORDER_EVENT_POST,
        PERM_ORDER_SALE,
        PERM_ORDER_CANCEL,
        PERM_ORDER_ALLOCATION_READ,
        PERM_ORDER_ALLOCATION_MANAGE,
        PERM_FINANCE_ORDER_EVENT_POST,
        PERM_FINANCE_READ,
        PERM_CASHFLOW_EXPORT,
        PERM_INSTALLMENT_EXPORT,
        PERM_DEPOSIT_POST,
        *CAPITAL_PERMISSIONS,
        PERM_INVESTMENT_READ,
        PERM_STUDIO_CREATE,
        PERM_STUDIO_UPDATE,
        PERM_STUDIO_DELETE,
        PERM_DEPOSIT_UPDATE,
        PERM_DEPOSIT_RELEASE,
        PERM_DEPOSIT_LOSS,
        PERM_RECONCILIATION_CREATE,
        PERM_RECONCILIATION_RESOLVE,
        PERM_RECONCILIATION_CALIBRATE,
        PERM_RECONCILIATION_CORRECT,
        PERM_TRANSFER_POST,
        PERM_POLICY_MANAGE,
        PERM_FIELD_DEFINITION_MANAGE,
        PERM_AUDIT_READ,
        PERM_POOL_MANAGE,
        PERM_ORDER_TYPE_MANAGE,
        PERM_REPORT_READ,
        PERM_REPORT_EXPORT,
        PERM_ORDER_READ,
        PERM_INVENTORY_READ,
        PERM_INSTALLMENT_READ,
        PERM_ORDER_EXPORT,
        PERM_INVENTORY_EXPORT,
        PERM_INVENTORY_SALE,
        PERM_INVENTORY_CANCEL,
        *SPLIT_GRANT_SOURCES,
        PERM_INSTALLMENT_CANCEL,
        PERM_INSTALLMENT_RECOVER,
        PERM_INSTALLMENT_DEFAULT,
        PERM_INSTALLMENT_WAIVE,
        PERM_INSTALLMENT_EXTEND,
        PERM_INSTALLMENT_PAY,
        PERM_INSTALLMENT_SETTLE,

        PERM_WECHAT_READ_TEAM,
        PERM_WECHAT_READ_ALL,
        PERM_FINANCE_CENTER,
        PERM_FINANCE_OVERVIEW_READ,
        PERM_CASHFLOW_READ,
        PERM_CASHFLOW_READ_STUDIO,
        PERM_DEPOSIT_READ,
        PERM_DEPOSIT_READ_STUDIO,
        PERM_REBATE_READ,
        PERM_STUDIO_READ,
        PERM_RECONCILIATION_READ,
        PERM_FINANCE_DETAIL_READ,
        PERM_POLICY_READ,
        PERM_POLICY_START_DATE,
        PERM_SCHEDULE_MANAGE,
        PERM_ROLE_MANAGE,
        PERM_TEAM_CREATE,
        PERM_TEAM_STATUS,
        PERM_USER_STATUS,
        PERM_USER_MANAGE,
        PERM_COUNTERPARTY_CREATE,
        PERM_COUNTERPARTY_UPDATE,
        PERM_COUNTERPARTY_MERGE,
        PERM_LEAD_CREATE,
        PERM_LEAD_UPDATE,
        PERM_LEAD_CLOSE,
        PERM_LEAD_CONVERT,
        PERM_DICTIONARY_UPDATE,
        PERM_LIST_COLUMN_CREATE,
        PERM_LIST_COLUMN_SOURCE,
        PERM_ORDER_IMPORT,
        PERM_ORDER_IMPORT_EDIT,
        PERM_ORDER_IMPORT_REVERT,
        PERM_USER_UPDATE,
        PERM_USER_RESET_PASSWORD,
        PERM_NOTIFICATION_READ,
        PERM_NOTIFICATION_PROFIT,
        PERM_AI_FINDER_USE,
        PERM_WEIBO_USE,
        PERM_ACCOUNT_SELF,
        PERM_RELEASE_READ,
        PERM_ORDER_LINK_CUSTOMER,
        PERM_ORDER_LINK_COUNTERPARTY,
        PERM_DEPOSIT_LINK,
        PERM_PAYROLL_READ,
        PERM_PAYROLL_READ_ALL,
        PERM_PAYROLL_MANAGE,
        PERM_PAYROLL_CONFIRM,
        PERM_PAYROLL_PAY,
        PERM_OPTION_SET_MANAGE,
    }
)

ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    ROLE_SUPER_ADMIN: ALL_PERMISSIONS,
    ROLE_ADMIN: ALL_PERMISSIONS - CAPITAL_PERMISSIONS,
    ROLE_OPERATOR: frozenset(
        {
            PERM_CUSTOMER_READ,
            PERM_CUSTOMER_EXPORT,
            PERM_CUSTOMER_CREATE,
            PERM_CUSTOMER_UPDATE,
            PERM_CUSTOMER_CONTACT_READ,
            PERM_CUSTOMER_CONTACT_WRITE,
            PERM_COUNTERPARTY_READ,
            PERM_ORDER_CREATE,
            PERM_ORDER_UPDATE,
            PERM_ORDER_EVENT_POST,
            PERM_ORDER_SALE,
            PERM_ORDER_CANCEL,
            PERM_ORDER_ALLOCATION_READ,
            PERM_FINANCE_READ,
            PERM_CASHFLOW_EXPORT,
            PERM_INSTALLMENT_EXPORT,
            PERM_REPORT_READ,
            PERM_REPORT_EXPORT,
        }
    ),
    ROLE_FINANCE: frozenset(
        {
            PERM_CUSTOMER_READ,
            PERM_CUSTOMER_EXPORT,
            PERM_COUNTERPARTY_READ,
            PERM_FINANCE_READ,
            PERM_CASHFLOW_EXPORT,
            PERM_INSTALLMENT_EXPORT,
            PERM_DEPOSIT_POST,
            PERM_STUDIO_CREATE,
            PERM_STUDIO_UPDATE,
            PERM_STUDIO_DELETE,
            PERM_DEPOSIT_UPDATE,
            PERM_DEPOSIT_RELEASE,
            PERM_DEPOSIT_LOSS,
            PERM_RECONCILIATION_CREATE,
            PERM_RECONCILIATION_RESOLVE,
            PERM_RECONCILIATION_CALIBRATE,
            PERM_RECONCILIATION_CORRECT,
            PERM_TRANSFER_POST,
            PERM_FINANCE_ORDER_EVENT_POST,
            PERM_ORDER_SALE,
            PERM_ORDER_CANCEL,
            PERM_AUDIT_READ,
            PERM_REPORT_READ,
            PERM_REPORT_EXPORT,
        }
    ),
    ROLE_AUDITOR: frozenset(
        {
            PERM_CUSTOMER_READ,
            PERM_CUSTOMER_EXPORT,
            PERM_COUNTERPARTY_READ,
            PERM_FINANCE_READ,
            PERM_CASHFLOW_EXPORT,
            PERM_INSTALLMENT_EXPORT,
            PERM_POLICY_MANAGE,
            PERM_AUDIT_READ,
            PERM_REPORT_READ,
            PERM_REPORT_EXPORT,
        }
    ),
    ROLE_VIEWER: frozenset({PERM_FINANCE_READ, PERM_REPORT_READ, PERM_CASHFLOW_EXPORT, PERM_INSTALLMENT_EXPORT}),
    # 普通员工保留原有业务录入与可见数据导出能力，不含资金、报表查看及管理权限。
    ROLE_EMPLOYEE: frozenset(
        {
            PERM_ORDER_CREATE,
            PERM_ORDER_ALLOCATION_READ,
            PERM_CASHFLOW_EXPORT,
            PERM_INSTALLMENT_EXPORT,
            PERM_CUSTOMER_READ,
            PERM_COUNTERPARTY_READ,
        }
    ),
}


# 普通预设仅可查看本人微信；团队、全量与导出均须独立授权。
# 版本标记只保存在 JSON 列中，不是权限点。旧记录只读兼容，明确撤销后不再推导。
_EXPLICIT_GRANTS = "@independent-v2"


def _legacy_split_grants(granted: frozenset[str]) -> frozenset[str]:
    if PERM_ORDER_UPDATE in granted:
        granted |= {PERM_INSTALLMENT_RECOVER, PERM_INSTALLMENT_DEFAULT, PERM_INSTALLMENT_WAIVE, PERM_INSTALLMENT_EXTEND}
    if granted & {PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST}:
        granted |= {PERM_INSTALLMENT_PAY, PERM_INSTALLMENT_SETTLE}
    return granted | {code for code, sources in SPLIT_GRANT_SOURCES.items() if sources <= granted}


def uses_legacy_grants(permissions: Iterable[str]) -> bool:
    return _EXPLICIT_GRANTS not in permissions


def stored_grants(permissions: Iterable[str]) -> list[str]:
    return [_EXPLICIT_GRANTS, *sorted(set(permissions))]


def effective_grants(permissions: Iterable[str]) -> frozenset[str]:
    raw = frozenset(permissions)
    granted = raw & ALL_PERMISSIONS
    if _EXPLICIT_GRANTS in raw:
        return granted
    if "@independent-v1" in raw:
        return _legacy_split_grants(granted)
    if granted & {PERM_ORDER_CREATE, PERM_FINANCE_READ}:
        granted |= {PERM_ORDER_READ, PERM_INVENTORY_READ, PERM_INSTALLMENT_READ,
                    PERM_CASHFLOW_READ, PERM_DEPOSIT_READ, PERM_REBATE_READ}
        if PERM_REPORT_EXPORT in granted:
            granted |= {PERM_ORDER_EXPORT, PERM_INVENTORY_EXPORT}
    if PERM_FINANCE_READ in granted:
        granted |= {PERM_FINANCE_CENTER, PERM_FINANCE_OVERVIEW_READ, PERM_CASHFLOW_READ_STUDIO, PERM_DEPOSIT_READ_STUDIO,
                    PERM_STUDIO_READ, PERM_RECONCILIATION_READ, PERM_FINANCE_DETAIL_READ}
    if PERM_POLICY_MANAGE in granted:
        granted |= {PERM_POLICY_READ, PERM_POLICY_START_DATE}
    if {PERM_ORDER_CREATE, PERM_ORDER_SALE} <= granted:
        granted |= {PERM_INVENTORY_SALE}
    if {PERM_ORDER_UPDATE, PERM_ORDER_CANCEL} <= granted:
        granted |= {PERM_INVENTORY_CANCEL}
    if PERM_ORDER_CANCEL in granted:
        granted |= {PERM_INSTALLMENT_CANCEL}
    return _legacy_split_grants(granted)


for _role in ROLE_PERMISSIONS:
    ROLE_PERMISSIONS[_role] |= frozenset({PERM_WECHAT_READ})
    ROLE_PERMISSIONS[_role] |= frozenset({PERM_NOTIFICATION_READ, PERM_NOTIFICATION_PROFIT, PERM_ACCOUNT_SELF, PERM_RELEASE_READ})
ROLE_PERMISSIONS[ROLE_OPERATOR] |= frozenset({
    PERM_LEAD_CREATE,
    PERM_LEAD_UPDATE,
    PERM_LEAD_CLOSE,
    PERM_LEAD_CONVERT,
    PERM_ORDER_LINK_CUSTOMER,
    PERM_ORDER_LINK_COUNTERPARTY,
})
ROLE_PERMISSIONS[ROLE_FINANCE] |= frozenset({PERM_DEPOSIT_LINK})
for _role in (ROLE_OPERATOR, ROLE_EMPLOYEE):
    ROLE_PERMISSIONS[_role] |= frozenset({
        PERM_ORDER_IMPORT, PERM_ORDER_IMPORT_EDIT, PERM_ORDER_IMPORT_REVERT, PERM_AI_FINDER_USE,
    })
    ROLE_PERMISSIONS[_role] = ROLE_PERMISSIONS[_role] | frozenset({PERM_WECHAT_MANAGE, PERM_WECHAT_FOLLOWUP})


for _role, _grants in ROLE_PERMISSIONS.items():
    ROLE_PERMISSIONS[_role] = effective_grants(_grants)


@dataclass(frozen=True)
class CurrentUser:
    """登录上下文：角色决定动作，数据范围决定可见对象。"""

    id: int
    username: str
    display_name: str = ""
    roles: tuple[str, ...] = ()
    permissions: frozenset[str] = field(default_factory=frozenset)
    pool_ids: frozenset[int] = frozenset()  # 空集表示“无池授权”，明细接口应返回空
    team_ids: frozenset[int] = frozenset()
    legacy_grants: bool = True
    active_team_id: int | None = None
    owner_scope: str = "SELF"  # SELF / TEAM / ALL

    @classmethod
    def build(cls, *, id: int, username: str, roles: Iterable[str], custom_permissions: frozenset[str] | None = None, **kwargs: Any) -> "CurrentUser":
        # 未知角色必须 fail-fast：静默丢弃会让调用方以为自己有某个角色，
        # 实际却是零权限用户，鉴权失败时极难定位（2026-11-29 审查模式 4）。
        role_tuple = tuple(roles)
        invalid = [role for role in role_tuple if role not in ROLE_PERMISSIONS and not (custom_permissions is not None and role.startswith("CUSTOM_"))]
        if invalid:
            raise ValueError(f"未知角色：{invalid}，合法角色为 {ALL_ROLES}")
        permissions: frozenset[str] = frozenset()
        for role in role_tuple:
            permissions |= ROLE_PERMISSIONS.get(role, frozenset())
        if custom_permissions is not None:
            permissions |= custom_permissions & ALL_PERMISSIONS
        return cls(id=id, username=username, roles=role_tuple, permissions=permissions, **kwargs)

    @property
    def is_admin(self) -> bool:
        return bool(ADMIN_ROLES.intersection(self.roles))

    @property
    def is_super_admin(self) -> bool:
        return ROLE_SUPER_ADMIN in self.roles

    def has(self, code: str) -> bool:
        return code in self.permissions

    def has_any(self, codes: Sequence[str]) -> bool:
        return any(code in self.permissions for code in codes)

    def can_read_customer_contacts(self) -> bool:
        return self.has(PERM_CUSTOMER_READ) and self.has(PERM_CUSTOMER_CONTACT_READ)

    def can_write_customer_contacts(self) -> bool:
        return self.can_read_customer_contacts() and self.has(PERM_CUSTOMER_CONTACT_WRITE)

    def can_export_customer_contacts(self) -> bool:
        return self.can_read_customer_contacts() and self.has(PERM_CUSTOMER_EXPORT) and self.has(PERM_CUSTOMER_CONTACT_EXPORT)

    def can_view_game_password(self) -> bool:
        return self.has(PERM_ORDER_READ) and self.has(PERM_ORDER_PASSWORD_READ)

    def can_view_order_allocation(self) -> bool:
        return self.has(PERM_ORDER_ALLOCATION_READ) and self.has(PERM_ORDER_READ)

    def can_change_action(self, category: str, *, source: str | None = None) -> bool:
        if source == "INSTALLMENT" and category == "REFUND":
            return self.has(PERM_INSTALLMENT_CANCEL) and self.has_any((PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST))
        if category in ("CANCEL", "REFUND"):
            return self.has(PERM_ORDER_CANCEL)
        return category != "SELL" or self.has(PERM_ORDER_SALE)

    def can_see_pool(self, pool_id: int) -> bool:
        """空授权集合视为无权限；管理员不受池范围限制。"""
        if self.is_admin:
            return True
        return pool_id in self.pool_ids


def user_from_payload(payload: dict[str, Any]) -> CurrentUser:
    try:
        raw_user_id = payload.get("sub", 0)
        if isinstance(raw_user_id, bool):
            raise ValueError("身份声明无效")
        user_id = int(raw_user_id)
        username = payload.get("username")
        roles = payload.get("roles", [])
        pool_ids = payload.get("pool_ids", [])
        team_ids = payload.get("team_ids", [])
        owner_scope = payload.get("owner_scope", "SELF")
        jti = payload.get("jti")
        if user_id <= 0 or not isinstance(username, str) or not username.strip():
            raise ValueError("身份声明无效")
        if not isinstance(roles, list) or not isinstance(pool_ids, list) or not isinstance(team_ids, list):
            raise ValueError("角色或范围集合格式无效")
        if any(not isinstance(role, str) or role not in ROLE_PERMISSIONS for role in roles):
            raise ValueError("角色权限无效")
        if any(isinstance(item, bool) or not isinstance(item, int) or item <= 0 for item in pool_ids + team_ids):
            raise ValueError("数据范围(scope)无效")
        if not isinstance(owner_scope, str) or owner_scope not in OWNER_SCOPES:
            raise ValueError("归属范围无效")
        display_name = payload.get("display_name", username.strip())
        if not isinstance(display_name, str) or not display_name.strip():
            raise ValueError("显示名称无效")
        if jti is not None and (not isinstance(jti, str) or not jti.strip()):
            raise ValueError("令牌标识(jti)无效")
    except (TypeError, ValueError) as error:
        raise AuthError("登录凭证内容无效") from error
    return CurrentUser.build(
        id=user_id,
        username=username.strip(),
        roles=roles,
        display_name=display_name.strip(),
        pool_ids=frozenset(pool_ids),
        team_ids=frozenset(team_ids),
        owner_scope=owner_scope,
    )


# ------------------------------------------------------------------ 依赖注入
DEV_USERS: dict[str, CurrentUser] = {
    "admin": CurrentUser.build(
        id=1, username="admin", roles=[ROLE_SUPER_ADMIN], display_name="超级管理员", owner_scope="ALL"
    ),
    "operator": CurrentUser.build(
        id=2, username="operator", roles=[ROLE_OPERATOR], display_name="业务经办人"
    ),
    "finance": CurrentUser.build(
        id=3, username="finance", roles=[ROLE_FINANCE], display_name="财务"
    ),
    "auditor": CurrentUser.build(id=4, username="auditor", roles=[ROLE_AUDITOR], display_name="审核人"),
    "viewer": CurrentUser.build(id=5, username="viewer", roles=[ROLE_VIEWER], display_name="经营查看人"),
    "employee": CurrentUser.build(id=6, username="employee", roles=[ROLE_EMPLOYEE], display_name="普通员工"),
}


__all__ = [
    "ALL_PERMISSIONS",
    "ALL_ROLES",
    "DEV_USERS",
    "CurrentUser",
    "ROLE_ADMIN",
    "ROLE_AUDITOR",
    "ROLE_EMPLOYEE",
    "ROLE_FINANCE",
    "ROLE_OPERATOR",
    "ROLE_PERMISSIONS",
    "ROLE_VIEWER",
    "OWNER_SCOPES",
    "PERM_FINANCE_ORDER_EVENT_POST",
    "PERM_REPORT_EXPORT",
    "STUDIO_CAPITAL",
    "user_from_payload",
]
