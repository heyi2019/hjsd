"""微信采集助手专用的登录有效期配置。"""
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, Validation
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE, PERM_WECHAT_READ, PERM_WECHAT_MANAGE
from app.domain.enums import AuditAction
from app.domain.options import OptionSet
from app.settings.auth.session import get_current_user, require_permissions
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import WECHAT_COLLECTOR_SESSION_CODE

router = APIRouter(prefix='/auth', tags=['采集助手登录设置'])


class CollectorSettingsUpdate(BaseModel):
    hours: int = Field(ge=1, le=720, strict=True)
    expected_hours: int = Field(ge=1, le=720, strict=True)


def collector_hours(db):
    row = db.scalar(select(OptionSet).where(OptionSet.code == WECHAT_COLLECTOR_SESSION_CODE))
    if row is None or not row.options: return 72
    value = row.options[0].get('hours') if isinstance(row.options[0], dict) else None
    if type(value) is not int or not 1 <= value <= 720: raise Validation('采集助手登录有效期配置无效')
    return value


class CollectorSettingsOutput(BaseModel):
    hours: int


@router.get('/collector-settings', response_model=CollectorSettingsOutput)
def get_collector_settings(db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)):
    return {'hours': collector_hours(db)}


@router.put('/collector-settings', response_model=CollectorSettingsOutput)
def update_collector_settings(payload: CollectorSettingsUpdate, db: Session = Depends(get_db),
                              user: CurrentUser = require_permissions(PERM_OPTION_SET_MANAGE, PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    db.execute(insert(OptionSet).values(code=WECHAT_COLLECTOR_SESSION_CODE, label='微信采集助手登录设置', group='SYSTEM', editable=False, options=[], created_by=user.username, updated_by=user.username).on_conflict_do_nothing(index_elements=['code']))
    row = db.scalar(select(OptionSet).where(OptionSet.code == WECHAT_COLLECTOR_SESSION_CODE).with_for_update().execution_options(populate_existing=True))
    before = collector_hours(db)
    if before != payload.expected_hours: raise Conflict('设置已更改，请重新读取')
    row.options = [{'hours': payload.hours}]; row.updated_by = user.username
    record_audit(db, action=AuditAction.OPTION_SET_UPDATE, entity_type='wechat_collector_settings', entity_id=WECHAT_COLLECTOR_SESSION_CODE, actor=user.username, before={'hours': before}, after={'hours': payload.hours})
    return {'hours': payload.hours}
