"""专项反馈和游戏知识学习共用的来源权限。"""
from app.core.security import (
    CurrentUser, PERM_ARTWORK_USE, PERM_AI_SETTINGS, PERM_ORDER_CREATE,
    PERM_WECHAT_MANAGE, PERM_WECHAT_READ,
)
from app.shared.ai.ai_training import Feature


def can_contribute(feature: Feature, user: CurrentUser) -> bool:
    if feature == "finder":
        return user.has_any((PERM_ORDER_CREATE, PERM_AI_SETTINGS))
    if feature == "acquisition":
        return user.has(PERM_WECHAT_READ) and user.has_any((PERM_WECHAT_MANAGE, PERM_AI_SETTINGS))
    return feature in ("artwork", "description") and user.has(PERM_ARTWORK_USE)
