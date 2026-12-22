"""团队授权只收窄已解析的角色权限，不重写角色或补齐隐含授权。"""
from dataclasses import replace

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import ALL_PERMISSIONS, CurrentUser
from app.domain.users import Team

# 首个匹配优先，单独售卖的子功能优先于所属板块。
_MODULES = {
    "allocation": ("订单分润", ("order.allocation", "notification.profit")),
    "payroll": ("工资管理", ("payroll",)),
    "imports": ("订单导入", ("order.import",)),
    "orders": ("订单台账", ("order",)),
    "inventory": ("库存管理", ("inventory",)),
    "installments": ("分期与回款", ("installment",)),
    "customers": ("客户与合作方", ("customer", "counterparty", "lead")),
    "finance": ("资金中心", ("finance", "cashflow", "deposit", "rebate", "studio", "reconciliation")),
    "reports": ("经营分析", ("report", "investment")),
    "notifications": ("工作台消息", ("notification",)),
    "finder": ("AI 找号", ("ai-finder",)),
    "artwork": ("AI 作图", ("artwork",)),
    "wechat": ("微信助手", ("wechat",)),
    "weibo": ("微博铺货", ("weibo",)),
    "organization": ("人员、团队与角色", ("user", "team", "role")),
    "settings": ("业务设置与审计", ("policy", "field-definition", "audit", "pool", "order-type",
                                  "schedule", "option-set", "dictionary", "list-column")),
}
BASE = frozenset({"account.self", "release.read"})


def _module(code: str) -> str | None:
    for key, (_, prefixes) in _MODULES.items():
        if any(code == prefix or code.startswith(prefix + ".") for prefix in prefixes):
            return key
    return None


MODULE_CODES = {key: frozenset(code for code in ALL_PERMISSIONS if _module(code) == key)
                for key in _MODULES}


def module_catalog() -> list[dict]:
    return [{"key": key, "label": label, "permissions": sorted(MODULE_CODES[key])}
            for key, (label, _) in _MODULES.items()]


def restrict_team_grants(current: CurrentUser, db: Session, *, lock: bool) -> CurrentUser:
    if current.is_admin or not current.team_ids:
        return current
    query = select(Team.id, Team.enabled_modules, Team.is_active).where(Team.id.in_(current.team_ids)).order_by(Team.id)
    teams = db.execute(query.with_for_update(read=True) if lock else query).all()
    permissions = current.permissions
    if len(teams) != len(current.team_ids):
        permissions &= BASE
    for _, enabled, active in teams:
        if enabled is None:
            continue  # 历史团队未设限，沿用原有团队启停和数据范围规则。
        allowed = set(BASE)
        if active:
            for key in enabled:
                allowed.update(MODULE_CODES.get(key, ()))
        permissions = permissions.intersection(allowed)
    if current.legacy_grants:
        if "order.update" not in permissions:
            permissions -= {"installment.recover", "installment.default", "installment.waive", "installment.extend"}
        if not permissions.intersection({"order.event.post", "finance.order.event.post"}):
            permissions -= {"installment.pay", "installment.settle"}
    return replace(current, permissions=permissions)
