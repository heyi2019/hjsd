"""通过短期、单次且绑定本机验证值的授权码连接采集助手。"""
import base64
import hashlib
import hmac
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import AuthError, PermissionDenied
from app.core.security import CurrentUser, DEV_USERS, PERM_WECHAT_READ, PERM_WECHAT_MANAGE
from app.core.settings import Settings, get_settings
from app.core.tokens import build_access_token, credential_stamp, decode_token, encode_token
from app.domain.enums import AuditAction
from app.domain.users import RevokedToken, User
from app.settings.auth.team_context import select_team
from app.settings.auth.collector_settings import collector_hours
from app.settings.auth.session import current_for_account, require_permissions
from app.shared.audit import record_audit

router = APIRouter(prefix='/auth', tags=['采集助手网页授权'])
Verifier = Annotated[str, Field(min_length=43, max_length=128, pattern=r'^[A-Za-z0-9_-]+$')]


class GrantRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    challenge: Annotated[str, Field(min_length=43, max_length=43, pattern=r'^[A-Za-z0-9_-]+$')]


class ExchangeRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    code: Annotated[str, Field(min_length=1, max_length=4096)]
    verifier: Verifier


class GrantOutput(BaseModel):
    code: str


class ExchangeOutput(BaseModel):
    access_token: str
    username: str


@router.post('/collector-grants', response_model=GrantOutput)
def issue_grant(payload: GrantRequest, response: Response, request: Request, db: Session = Depends(get_db),
                settings: Settings = Depends(get_settings),
                user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    account = db.get(User, user.id)
    if account is None or not account.is_active or account.must_change_password:
        raise AuthError('账号不可用于采集助手授权')
    alias = request.headers.get('X-Dev-User', '').strip().lower()
    simulated = DEV_USERS.get(alias)
    development_only = (settings.is_development and not request.headers.get('Authorization') and simulated is not None
                        and simulated.id == user.id and simulated.username == user.username)
    if account.username != user.username and not development_only:
        raise AuthError('账号不可用于采集助手授权')
    actual = current_for_account(account, db)
    if not actual.has(PERM_WECHAT_READ) or not actual.has(PERM_WECHAT_MANAGE):
        raise PermissionDenied('当前账号没有微信采集权限')
    code = encode_token({'sub': str(account.id), 'purpose': 'wechat_collector_grant', 'jti': uuid.uuid4().hex,
                         'challenge': payload.challenge, 'credential_stamp': credential_stamp(account.password_hash, settings=settings),
                         **({'dev_only': True} if development_only else {})}, expires_minutes=2, settings=settings)
    record_audit(db, action=AuditAction.WECHAT_AUTHORIZATION, entity_type='wechat_collector_authorization', entity_id=account.id, actor=account.username, after={'status': 'issued'})
    response.headers['Cache-Control'] = 'no-store'
    return {'code': code}


@router.post('/collector-exchange', response_model=ExchangeOutput)
def exchange_grant(payload: ExchangeRequest, response: Response, db: Session = Depends(get_db), settings: Settings = Depends(get_settings)):
    data = decode_token(payload.code, settings=settings)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(payload.verifier.encode('ascii')).digest()).rstrip(b'=').decode('ascii')
    if (data.get('purpose') != 'wechat_collector_grant' or not isinstance(data.get('jti'), str)
            or (data.get('dev_only') is True and not settings.is_development)
            or not isinstance(data.get('challenge'), str) or not hmac.compare_digest(data['challenge'], challenge)):
        raise AuthError('授权码无效或已过期')
    try: user_id = int(data.get('sub', 0))
    except (TypeError, ValueError): raise AuthError('授权码无效或已过期')
    account = db.get(User, user_id)
    if (account is None or not account.is_active or account.must_change_password
            or not isinstance(data.get('credential_stamp'), str)
            or not hmac.compare_digest(data['credential_stamp'], credential_stamp(account.password_hash, settings=settings))):
        raise AuthError('账号或凭证已变化，请重新授权')
    current = current_for_account(account, db)
    if not current.has(PERM_WECHAT_READ) or not current.has(PERM_WECHAT_MANAGE):
        raise AuthError('账号不再具有采集权限')
    select_team(db, current, None)
    claimed = db.scalar(insert(RevokedToken).values(jti=data['jti'], expires_at=data['exp']).on_conflict_do_nothing(index_elements=['jti']).returning(RevokedToken.jti))
    if not claimed: raise AuthError('授权码已使用，请重新授权')
    token = build_access_token(current, password_hash=account.password_hash, expires_minutes=collector_hours(db) * 60, client='wechat_collector', settings=settings, development_only=data.get('dev_only') is True)
    record_audit(db, action=AuditAction.WECHAT_AUTHORIZATION, entity_type='wechat_collector_authorization', entity_id=account.id, actor=account.username, after={'status': 'connected'})
    response.headers['Cache-Control'] = 'no-store'
    return {'access_token': token, 'username': account.username}
