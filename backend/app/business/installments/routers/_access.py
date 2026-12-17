"""分期路由共享的读取权限。"""
from app.core.security import PERM_INSTALLMENT_READ
from app.settings.auth.session import require_permissions

read_access = require_permissions(PERM_INSTALLMENT_READ)
