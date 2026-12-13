"""微信分析共用的模型配置和会话写权限。"""
from cryptography.fernet import InvalidToken
from sqlalchemy import select
from app.core.errors import PermissionDenied, Validation
from app.domain.options import OptionSet
from app.settings.ai_model_selection import resolve
from app.settings.ai_configuration import CODE, cipher

def _settings(db):
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE))
    if row is None or not row.description:
        raise Validation('请先配置 DeepSeek API Key')
    try:
        return cipher().decrypt(row.description.encode()).decode(), row.label
    except (InvalidToken, UnicodeError, ValueError) as exc:
        raise Validation('DeepSeek 密钥无法读取，请重新配置') from exc

def analysis_settings(db, default=_settings):
    row = resolve(db, "acquisition")
    if row is None:
        return (*default(db), {})
    try:
        return cipher().decrypt(row.secret).decode(), row.model, {"endpoint": row.endpoint}
    except (InvalidToken, UnicodeError, ValueError) as exc:
        raise Validation("获客分析密钥无法读取，请重新配置") from exc


def _owner(item, user):
    if not user.is_admin and item.owner_id != user.id:
        raise PermissionDenied('只能维护自己的微信会话')
