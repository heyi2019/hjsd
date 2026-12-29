"""微信采集任务及逐会话结果；不接收密钥或聊天正文。"""
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal

from app.customers.wechat.response_schemas import ConversationBatchOutput, SyncCompact, SyncList, SyncTask
from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, NotFound, PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_WECHAT_MANAGE, PERM_WECHAT_READ
from app.customers.wechat.schemas import ImportIn
from app.customers.wechat.contacts.customer_registration import register_private_contact
from app.customers.wechat.conversations.service import output
from .conversation_import import import_conversation
from app.domain.enums import AuditAction
from app.domain.wechat import WechatMessage, WechatSyncTask, WechatSyncTaskItem
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.shared.scope import wechat_owner_ids

router = APIRouter(tags=['微信同步任务'])
read = require_permissions(PERM_WECHAT_READ)
manage = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)


class ScopeItem(BaseModel):
    source_id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=200)
    kind: Literal['PRIVATE', 'GROUP']
    requested_since: date
    requested_until: datetime

    @field_validator('requested_until')
    @classmethod
    def utc_time(cls, value):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError('截止时间必须包含时区')
        return value.astimezone(timezone.utc).replace(tzinfo=None)

    @model_validator(mode='after')
    def valid_window(self):
        if self.requested_since > (self.requested_until + timedelta(hours=8)).date():
            raise ValueError('起始日期不能晚于截止时间')
        return self


class TaskCreate(BaseModel):
    device_id: str = Field(min_length=1, max_length=128, pattern=r'^[A-Za-z0-9_.:-]+$')
    account: str = Field(min_length=1, max_length=128)
    items: list[ScopeItem] = Field(min_length=1, max_length=1000)


class ItemResult(BaseModel):
    expected_status: Literal['PENDING', 'PARTIAL', 'FAILED']
    status: Literal['COMPLETE', 'PARTIAL', 'FAILED']
    submitted_count: int = Field(ge=0, le=10000000)
    first_message_at: int | None = Field(default=None, ge=1, le=253402300799)
    last_message_at: int | None = Field(default=None, ge=1, le=253402300799)
    error_code: Literal['ATTACHMENT_INCOMPLETE', 'READ_FAILED', 'UPLOAD_FAILED', 'SYNC_FAILED'] | None = None

    @model_validator(mode='after')
    def valid_result(self):
        if (self.first_message_at is None) != (self.last_message_at is None):
            raise ValueError('消息时间范围须同时提供起点和终点')
        if self.first_message_at is not None and self.first_message_at > self.last_message_at:
            raise ValueError('消息时间范围无效')
        if (self.status == 'COMPLETE') != (self.error_code is None):
            raise ValueError('未完成时须提供失败类别')
        return self


def _visible_tasks(db, user):
    owners = wechat_owner_ids(db, user)
    stmt = select(WechatSyncTask)
    return stmt if owners is None else stmt.where(WechatSyncTask.owner_id.in_(owners))


def _task(db, task_id):
    task = db.get(WechatSyncTask, task_id)
    if task is None:
        raise NotFound('同步任务不存在')
    return task


def _owner(task, user):
    if not user.is_admin and task.owner_id != user.id:
        raise PermissionDenied('只能维护自己的同步任务')


def _item_output(item):
    return {'id': item.id, 'source_id': item.source_id, 'name': item.name, 'kind': item.kind,
            'requested_since': item.requested_since, 'requested_until': item.requested_until.isoformat() + 'Z',
            'status': item.status, 'submitted_count': item.submitted_count, 'first_message_at': item.first_message_at,
            'last_message_at': item.last_message_at, 'error_code': item.error_code}


def _output(db, task, items=None):
    if items is None:
        items = db.scalars(select(WechatSyncTaskItem).where(WechatSyncTaskItem.task_id == task.id).order_by(WechatSyncTaskItem.id)).all()
    states = {item.status for item in items}
    status = ('RUNNING' if 'PENDING' in states else 'COMPLETE' if states == {'COMPLETE'}
              else 'FAILED' if states == {'FAILED'} else 'PARTIAL')
    return {'id': task.id, 'owner_id': task.owner_id, 'device_id': task.device_id, 'account': task.account,
            'status': status, 'created_at': task.created_at.isoformat(),
            'items': [_item_output(item) for item in items]}


@router.post('/wechat/sync-tasks', status_code=201, response_model=SyncTask, response_model_exclude_unset=True)
def create_task(payload: TaskCreate, db: Session = Depends(get_db), user: CurrentUser = manage,
                key: str = Header(alias='Idempotency-Key', min_length=1, max_length=128, pattern=r'^[A-Za-z0-9_.:-]+$')):
    if len({item.source_id for item in payload.items}) != len(payload.items):
        raise Validation('会话不可重复')
    created = db.scalar(insert(WechatSyncTask).values(owner_id=user.id, request_key=key, device_id=payload.device_id,
        account=payload.account, created_by=user.username, updated_by=user.username)
        .on_conflict_do_nothing(constraint='uq_wechat_sync_task_request').returning(WechatSyncTask.id))
    task = db.scalar(select(WechatSyncTask).where(WechatSyncTask.owner_id == user.id, WechatSyncTask.request_key == key).with_for_update())
    if created is None:
        old = db.scalars(select(WechatSyncTaskItem).where(WechatSyncTaskItem.task_id == task.id).order_by(WechatSyncTaskItem.source_id)).all()
        expected = sorted((item.source_id, item.name, item.kind, item.requested_since.isoformat(), item.requested_until) for item in payload.items)
        actual = [(item.source_id, item.name, item.kind, item.requested_since, item.requested_until) for item in old]
        if task.device_id != payload.device_id or task.account != payload.account or actual != expected:
            raise Conflict('同步任务请求标识已用于不同范围')
        return _output(db, task)
    db.add_all([WechatSyncTaskItem(task_id=task.id, source_id=item.source_id, name=item.name, kind=item.kind,
        requested_since=item.requested_since.isoformat(), requested_until=item.requested_until, status='PENDING', submitted_count=0) for item in payload.items])
    db.flush()
    record_audit(db, action=AuditAction.WECHAT_SYNC, entity_type='wechat_sync_task', entity_id=task.id, actor=user.username, after={'items': len(payload.items)})
    return _output(db, task)


@router.get('/wechat/sync-tasks', response_model=SyncList, response_model_exclude_unset=True)
def list_tasks(limit: int = Query(default=50, ge=1, le=100), offset: int = Query(default=0, ge=0), db: Session = Depends(get_db), user: CurrentUser = read):
    tasks = db.scalars(_visible_tasks(db, user).order_by(WechatSyncTask.id.desc()).limit(limit).offset(offset)).all()
    grouped = {task.id: [] for task in tasks}
    if grouped:
        items = db.scalars(select(WechatSyncTaskItem).where(WechatSyncTaskItem.task_id.in_(grouped)).order_by(WechatSyncTaskItem.id)).all()
        for item in items:
            grouped[item.task_id].append(item)
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type='wechat_sync_task_list', entity_id='list', actor=user.username, after={'limit': limit, 'offset': offset})
    return {'items': [_output(db, task, grouped[task.id]) for task in tasks], 'limit': limit, 'offset': offset}


@router.get('/wechat/sync-tasks/{task_id}', response_model=SyncTask, response_model_exclude_unset=True)
def get_task(task_id: int, db: Session = Depends(get_db), user: CurrentUser = read):
    task = db.scalar(_visible_tasks(db, user).where(WechatSyncTask.id == task_id))
    if task is None:
        raise NotFound('同步任务不存在')
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type='wechat_sync_task', entity_id=task.id, actor=user.username)
    return _output(db, task)


@router.put('/wechat/sync-tasks/{task_id}/items/{item_id}', response_model=SyncTask | SyncCompact, response_model_exclude_unset=True)
def update_item(task_id: int, item_id: int, payload: ItemResult, compact: bool = False, db: Session = Depends(get_db), user: CurrentUser = manage):
    task = _task(db, task_id)
    _owner(task, user)
    item = db.scalar(select(WechatSyncTaskItem).where(WechatSyncTaskItem.task_id == task.id, WechatSyncTaskItem.id == item_id).with_for_update())
    if item is None:
        raise NotFound('同步会话不存在')
    fields = ('status', 'submitted_count', 'first_message_at', 'last_message_at', 'error_code')
    if item.status != payload.expected_status:
        if all(getattr(item, name) == getattr(payload, name) for name in fields):
            return {'id': task.id, 'item': _item_output(item)} if compact else _output(db, task)
        raise Conflict('同步结果已变化，请重新读取')
    for name in fields:
        setattr(item, name, getattr(payload, name))
    db.flush()
    record_audit(db, action=AuditAction.WECHAT_SYNC, entity_type='wechat_sync_task', entity_id=task.id, actor=user.username, after={'item_id': item.id, 'status': item.status})
    return {'id': task.id, 'item': _item_output(item)} if compact else _output(db, task)


@router.post('/wechat/sync-tasks/{task_id}/items/{item_id}/batches', status_code=201, response_model=ConversationBatchOutput, response_model_exclude_unset=True)
def upload_batch(task_id: int, item_id: int, payload: ImportIn, db: Session = Depends(get_db), user: CurrentUser = manage):
    task = _task(db, task_id)
    if task.owner_id != user.id:
        raise PermissionDenied('只能上传自己的同步任务')
    item = db.scalar(select(WechatSyncTaskItem).where(WechatSyncTaskItem.task_id == task.id, WechatSyncTaskItem.id == item_id).with_for_update())
    if item is None:
        raise NotFound('同步会话不存在')
    if item.status != 'PENDING':
        raise Conflict('同步会话已结束，请重新发起任务')
    if payload.account != task.account or payload.conversation != item.source_id or payload.kind != item.kind:
        raise Validation('消息不属于同步任务所选范围')
    start = int(datetime.combine(date.fromisoformat(item.requested_since), time.min, tzinfo=timezone(timedelta(hours=8))).timestamp())
    end = int(item.requested_until.replace(tzinfo=timezone.utc).timestamp())
    if any(message.sent_at < start or message.sent_at > end for message in payload.messages):
        raise Validation('消息时间超出同步任务范围')
    conversation = import_conversation(db, payload, task.owner_id, user.username)
    if payload.messages:
        register_private_contact(db, conversation, user)
    source_ids = [message.server_id for message in payload.messages]
    rows = db.execute(select(WechatMessage.source_id, WechatMessage.id).where(
        WechatMessage.conversation_id == conversation.id, WechatMessage.source_id.in_(source_ids))).all()
    return {**output(db, conversation, user), 'message_ids': dict(rows)}
