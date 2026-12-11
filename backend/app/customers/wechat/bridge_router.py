"""核验网页连接的本机助手与当前 ERP 账号一致。"""
import hmac
from typing import Annotated

from app.customers.wechat.response_schemas import BridgeProof, BridgeVerification
from fastapi import APIRouter, Header, Response
from pydantic import BaseModel, ConfigDict, Field

from app.core.errors import AuthError, PermissionDenied
from app.core.security import CurrentUser, PERM_WECHAT_MANAGE, PERM_WECHAT_READ
from app.core.tokens import decode_token, encode_token
from app.settings.auth.session import require_permissions

router = APIRouter(tags=['微信助手连接'])
Challenge = Annotated[str, Field(min_length=43, max_length=43, pattern=r'^[A-Za-z0-9_-]+$')]
manage = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)


class ProofRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    challenge: Challenge


class VerifyRequest(ProofRequest):
    proof: str = Field(min_length=1, max_length=4096)


@router.post('/wechat/bridge-proof', response_model=BridgeProof, response_model_exclude_unset=True)
def make_proof(payload: ProofRequest, response: Response, user: CurrentUser = manage,
               authorization: str = Header(default='', alias='Authorization')):
    scheme, _, token = authorization.partition(' ')
    if scheme.lower() != 'bearer' or not token or decode_token(token).get('client') != 'wechat_collector':
        raise PermissionDenied('仅采集助手可申请连接证明')
    proof = encode_token({'purpose': 'wechat_bridge_proof', 'sub': str(user.id), 'challenge': payload.challenge}, expires_minutes=2)
    response.headers['Cache-Control'] = 'no-store'
    return {'proof': proof}


@router.post('/wechat/bridge-verify', response_model=BridgeVerification, response_model_exclude_unset=True)
def verify_proof(payload: VerifyRequest, response: Response, user: CurrentUser = manage):
    data = decode_token(payload.proof)
    challenge = data.get('challenge')
    if (data.get('purpose') != 'wechat_bridge_proof' or data.get('sub') != str(user.id)
            or not isinstance(challenge, str) or not challenge.isascii()
            or not hmac.compare_digest(challenge, payload.challenge)):
        raise AuthError('助手与当前账号不匹配')
    response.headers['Cache-Control'] = 'no-store'
    return {'verified': True}
