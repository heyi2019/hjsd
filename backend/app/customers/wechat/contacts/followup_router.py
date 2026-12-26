from app.customers.wechat.response_schemas import FollowupCreated, FollowupList
from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, ErrorCode, NotFound, PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_CUSTOMER_READ, PERM_WECHAT_FOLLOWUP, PERM_WECHAT_READ
from app.customers.profiles.customer_ops.queries import get_customer
from app.customers.wechat.analysis.ai_common import _owner
from app.customers.wechat.service import get_conversation
from app.domain.enums import AuditAction, CustomerStatus
from app.domain.options import OptionSet
from app.domain.parties import Customer
from app.domain.wechat import WechatConversation, WechatConversationCustomer, WechatFollowup
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import WECHAT_FOLLOWUP_RESERVED_CODES, WECHAT_FOLLOWUP_STATUS_CODE
from app.shared.idempotency import reserve_idempotency
from app.customers.shared.merged_sources import visible_merged_customers, mark_merged_sources
from .followup_queries import wechat_output

router = APIRouter(tags=['微信人工跟进'])


class FollowupInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    customer_id: int | None = Field(default=None, gt=0)
    expected_latest_id: int | None = Field(gt=0)
    change_status: bool
    status_code: str | None = Field(default=None, min_length=1, max_length=64, pattern=r'^[^\x00]+$')
    note: str | None = Field(default=None, max_length=5000, pattern=r'^[^\x00]*$')

    @field_validator('status_code')
    @classmethod
    def reject_reserved_status(cls, value):
        if value in WECHAT_FOLLOWUP_RESERVED_CODES:
            raise ValueError('跟进状态不能使用保留编码')
        return value

    @field_validator('note')
    @classmethod
    def normalize_note(cls, value):
        return value.strip() or None if value is not None else None

    @model_validator(mode='after')
    def validate_status_mode(self):
        if not self.change_status and self.status_code is not None:
            raise ValueError('未选择修改状态时不可指定状态')
        if not self.change_status and not self.note:
            raise ValueError('请输入跟进内容或修改状态')
        return self


class _FollowupRequest(BaseModel):
    conversation_id: int
    payload: FollowupInput


def _customer_access(db: Session, customer_id: int, user: CurrentUser) -> Customer:
    if not user.has(PERM_CUSTOMER_READ):
        raise PermissionDenied('缺少客户查看权限')
    return get_customer(db, customer_id, user)


def _latest(db: Session, conversation_id: int, customer_id: int | None) -> WechatFollowup | None:
    return db.scalar(select(WechatFollowup).where(WechatFollowup.conversation_id == conversation_id,
        WechatFollowup.customer_id == customer_id).order_by(WechatFollowup.id.desc()).limit(1))


def _status_options(db: Session, *, lock: bool = False) -> list[dict]:
    stmt = select(OptionSet).where(OptionSet.code == WECHAT_FOLLOWUP_STATUS_CODE)
    if lock:
        stmt = stmt.with_for_update(read=True).execution_options(populate_existing=True)
    row = db.scalar(stmt)
    return row.options if row and isinstance(row.options, list) else []


@router.get('/wechat/conversations/{conversation_id}/followups', response_model=FollowupList, response_model_exclude_unset=True)
def list_followups(conversation_id: int, customer_id: int | None = Query(default=None, gt=0),
                   limit: int = Query(default=50, ge=1, le=100), offset: int = Query(default=0, ge=0),
                   db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    get_conversation(db, conversation_id, user)
    disabled = False
    if customer_id is not None:
        disabled = _customer_access(db, customer_id, user).status != CustomerStatus.ACTIVE.value
        customer_ids = visible_merged_customers(db, customer_id, user)
        target = WechatFollowup.customer_id.in_(customer_ids)
    else:
        target = WechatFollowup.customer_id.is_(None)
    filters = [WechatFollowup.conversation_id == conversation_id, target]
    total = db.scalar(select(func.count()).select_from(WechatFollowup).where(*filters)) or 0
    rows = db.scalars(select(WechatFollowup).where(*filters).order_by(WechatFollowup.id.desc()).limit(limit).offset(offset)).all()
    latest = _latest(db, conversation_id, customer_id)
    label = None
    if latest and latest.status_code:
        label = next((item.get('label') for item in _status_options(db) if item.get('value') == latest.status_code), latest.status_label_snapshot)
    return {'items':mark_merged_sources(db, [wechat_output(row) for row in rows], customer_id), 'total':total, 'latest_id':latest.id if latest else None,
            'current_status_code':latest.status_code if latest else None, 'current_status_label':label,
            'limit':limit, 'offset':offset, **({'customer_disabled': True} if disabled else {})}


@router.post('/wechat/conversations/{conversation_id}/followups', status_code=201, response_model=FollowupCreated, response_model_exclude_unset=True)
def create_followup(conversation_id: int, payload: FollowupInput, db: Session = Depends(get_db),
                    user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_FOLLOWUP),
                    idempotency_key: str = Header(alias='Idempotency-Key')):
    conversation = get_conversation(db, conversation_id, user)
    _owner(conversation, user)
    if payload.customer_id is not None:
        _customer_access(db, payload.customer_id, user)
    record, previous = reserve_idempotency(db, user_id=user.id, scope='wechat.followup.create', key=idempotency_key,
                                           payload=_FollowupRequest(conversation_id=conversation_id, payload=payload))
    if previous is not None:
        return previous
    if payload.customer_id is not None:
        customer = get_customer(db, payload.customer_id, user, for_update=True)
        if customer.status != CustomerStatus.ACTIVE.value:
            raise Validation("该客户已拉黑或合并，历史跟进只读。", code=ErrorCode.CUSTOMER_DISABLED,
                             details={"customer_no": customer.customer_no, "status": customer.status})
    conversation = db.scalar(select(WechatConversation).where(WechatConversation.id == conversation_id).with_for_update())
    if conversation is None:
        raise NotFound('微信会话不存在')
    _owner(conversation, user)
    if payload.customer_id is not None and not db.scalar(select(WechatConversationCustomer.id).where(
        WechatConversationCustomer.conversation_id == conversation_id,
        WechatConversationCustomer.customer_id == payload.customer_id)):
        raise Validation('客户尚未关联此会话')
    latest = _latest(db, conversation_id, payload.customer_id)
    if (latest.id if latest else None) != payload.expected_latest_id:
        raise Conflict('跟进记录已变化，请刷新后重试')
    previous_code = latest.status_code if latest else None
    status = payload.status_code if payload.change_status else previous_code
    label = None
    if status:
        option = next((item for item in _status_options(db, lock=True) if item.get('value') == status), None)
        if option is None or (payload.change_status and option.get('disabled')):
            raise Validation('跟进状态不存在或已停用')
        label = option.get('label')
    if status == previous_code and not payload.note:
        raise Validation('请输入跟进内容或修改状态')
    item = WechatFollowup(conversation_id=conversation_id, customer_id=payload.customer_id, status_code=status,
                          status_label_snapshot=label, note=payload.note, actor_user_id=user.id, created_by=user.username)
    db.add(item); db.flush()
    record_audit(db, action=AuditAction.WECHAT_FOLLOWUP_CREATE, entity_type='wechat_followup', entity_id=item.id,
                 actor=user.username, before={'status_code':previous_code},
                 after={'conversation_id':conversation_id, 'customer_id':payload.customer_id, 'status_code':status})
    response = {**wechat_output(item), 'latest_id':item.id}
    record.response = response
    return response
