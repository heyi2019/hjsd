"""分期路由共享的读取权限。"""
from app.core.security import PERM_FINANCE_READ, PERM_ORDER_CREATE
from app.settings.auth.session import require_permissions

read_access = require_permissions(PERM_ORDER_CREATE, PERM_FINANCE_READ, require_all=False)
