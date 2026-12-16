"""微信语音与图片识别开关。"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.errors import Conflict
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE, PERM_WECHAT_READ, PERM_WECHAT_MANAGE
from app.domain.enums import AuditAction
from app.domain.options import OptionSet
from app.settings.auth.session import get_current_user, require_permissions
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import WECHAT_RECOGNITION_SETTINGS_CODE

router = APIRouter(tags=['微信识别设置'])

RECOGNITION_CONFIG = WECHAT_RECOGNITION_SETTINGS_CODE

class RecognitionState(BaseModel):
    voice_enabled: bool
    image_enabled: bool

class RecognitionUpdate(RecognitionState):
    expected: RecognitionState

def _recognition_settings(db):
    row = db.scalar(select(OptionSet).where(OptionSet.code == RECOGNITION_CONFIG))
    value = row.options[0] if row and row.options and isinstance(row.options[0], dict) else {}
    return {'voice_enabled': value.get('voice_enabled') is True, 'image_enabled': value.get('image_enabled') is True}

@router.get('/wechat/recognition-settings', response_model=RecognitionState, response_model_exclude_unset=True)
def get_recognition_settings(db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)):
    return _recognition_settings(db)

@router.put('/wechat/recognition-settings', response_model=RecognitionState, response_model_exclude_unset=True)
def save_recognition_settings(payload: RecognitionUpdate, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_OPTION_SET_MANAGE, PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    db.execute(insert(OptionSet).values(code=RECOGNITION_CONFIG, label='微信识别设置', group='SYSTEM', editable=False, options=[], created_by=user.username, updated_by=user.username).on_conflict_do_nothing(index_elements=['code']))
    row = db.scalar(select(OptionSet).where(OptionSet.code == RECOGNITION_CONFIG).with_for_update().execution_options(populate_existing=True))
    before = _recognition_settings(db)
    if before != payload.expected.model_dump(): raise Conflict('设置已更改，请重新读取')
    after = {'voice_enabled':payload.voice_enabled, 'image_enabled':payload.image_enabled}
    row.options = [after]; row.updated_by = user.username
    record_audit(db, action=AuditAction.OPTION_SET_UPDATE, entity_type='wechat_recognition_settings', entity_id=RECOGNITION_CONFIG, actor=user.username, before=before, after=after)
    return after
