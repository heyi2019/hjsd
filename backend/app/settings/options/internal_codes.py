"""只允许从专用接口访问的系统设置，通用字典列表、读写和创建均须隔离。"""
from app.settings.ai_configuration.model_selection import CODE as AI_CONFIGURATION_CODE
from app.settings.ai_configuration.model_selection import SELECTION_CODE
from app.settings.branding import BRANDING_CODE, LOGO_CODE
from app.shared.options.fixed_option_codes import (
    AI_FINDER_INTERNAL_CODES,
    AI_SEARCH_WEBSITE_CODE,
    AI_TRAINING_CODES,
    GAME_ICONS_CODE,
    GAME_KNOWLEDGE_CODE,
    WECHAT_INTERNAL_CODES,
    WORKBENCH_DAY_IMAGE_CODES,
    WORKBENCH_DAY_SCHEDULE_CODE,
)
from app.shared.ai.openai_network import CODE as OPENAI_NETWORK_CODE

PRIVATE_CODES = AI_FINDER_INTERNAL_CODES | WECHAT_INTERNAL_CODES | frozenset({
    "GUEST_INVITATION", AI_CONFIGURATION_CODE, OPENAI_NETWORK_CODE, SELECTION_CODE, AI_SEARCH_WEBSITE_CODE,
    GAME_ICONS_CODE, GAME_KNOWLEDGE_CODE, *AI_TRAINING_CODES.values(),
    WORKBENCH_DAY_SCHEDULE_CODE, *WORKBENCH_DAY_IMAGE_CODES.values(),
    BRANDING_CODE, LOGO_CODE,
})
