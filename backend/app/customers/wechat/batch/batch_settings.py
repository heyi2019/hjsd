"""微信批量分析设置与自动分析开关。"""
from app.customers.wechat.response_schemas import BatchSettings
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.errors import Conflict
from app.core.security import CurrentUser, PERM_AI_SETTINGS, PERM_WECHAT_READ, PERM_WECHAT_MANAGE
from app.customers.wechat.contacts.customer_registration import RegistrationMode, registration_mode
from app.domain.enums import AuditAction
from app.domain.options import OptionSet
from app.settings.auth.session import get_current_user, require_permissions
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import WECHAT_BATCH_ANALYSIS_SETTINGS_CODE


router = APIRouter()

BATCH_CONFIG = WECHAT_BATCH_ANALYSIS_SETTINGS_CODE

class BatchSettingsUpdate(BaseModel):
    auto_enabled: bool
    expected_auto_enabled: bool
    registration_mode: RegistrationMode | None = None
    expected_registration_mode: RegistrationMode | None = None


def _batch_enabled(db):
    row = db.scalar(select(OptionSet).where(OptionSet.code == BATCH_CONFIG))
    return bool(row and row.options and isinstance(row.options[0], dict) and row.options[0].get('auto_enabled') is True)

@router.get('/wechat/analysis-settings', response_model=BatchSettings, response_model_exclude_unset=True)
def get_batch_settings(db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)):
    return {'auto_enabled':_batch_enabled(db), 'registration_mode':registration_mode(db)}

@router.put('/wechat/analysis-settings', response_model=BatchSettings, response_model_exclude_unset=True)
def put_batch_settings(payload: BatchSettingsUpdate, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_AI_SETTINGS, PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    db.execute(insert(OptionSet).values(code=BATCH_CONFIG, label='微信自动分析设置', group='SYSTEM', editable=False, options=[], created_by=user.username, updated_by=user.username).on_conflict_do_nothing())
    row=db.scalar(select(OptionSet).where(OptionSet.code==BATCH_CONFIG).with_for_update().execution_options(populate_existing=True))
    before=_batch_enabled(db)
    if before != payload.expected_auto_enabled: raise Conflict('设置已更改，请重新读取')
    previous = registration_mode(db)
    if payload.registration_mode is not None and payload.expected_registration_mode != previous:
        raise Conflict('建档设置已更改，请重新读取')
    updated = {'auto_enabled':payload.auto_enabled, 'registration_mode':payload.registration_mode or previous}
    row.options=[updated]; row.updated_by=user.username
    record_audit(db, action=AuditAction.OPTION_SET_UPDATE, entity_type='wechat_batch_settings', entity_id=BATCH_CONFIG, actor=user.username, before={'auto_enabled':before, 'registration_mode':previous}, after=updated)
    return updated
