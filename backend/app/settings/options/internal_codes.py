"""只允许从专用接口访问的系统设置，通用字典列表、读写和创建均须隔离。"""
from app.settings.ai_configuration import CODE as AI_CONFIGURATION_CODE
from app.settings.ai_model_selection import SELECTION_CODE
from app.shared.fixed_option_codes import (
    AI_FINDER_INTERNAL_CODES,
    AI_SEARCH_WEBSITE_CODE,
    AI_TRAINING_CODES,
    GAME_KNOWLEDGE_CODE,
    WECHAT_INTERNAL_CODES,
)
from app.shared.openai_network import CODE as OPENAI_NETWORK_CODE

PRIVATE_CODES = AI_FINDER_INTERNAL_CODES | WECHAT_INTERNAL_CODES | frozenset({
    AI_CONFIGURATION_CODE, OPENAI_NETWORK_CODE, SELECTION_CODE, AI_SEARCH_WEBSITE_CODE,
    GAME_KNOWLEDGE_CODE, *AI_TRAINING_CODES.values(),
})
