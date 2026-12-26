"""微信会话批量分析、进度与恢复。"""
from app.customers.wechat.response_schemas import BatchCompact, BatchList, BatchOutput, BatchSettings
from fastapi import APIRouter, Depends, Header, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from app.core.database import get_db
from .batch_processing import claim_next, model_call
from app.core.errors import Conflict, ErrorCode, NotFound, PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_AI_SETTINGS, PERM_WECHAT_READ, PERM_WECHAT_MANAGE
from app.customers.wechat.schemas import MAX_BATCH_CONVERSATIONS
from app.customers.wechat.contacts.customer_registration import RegistrationMode, register_private_contact, registration_mode
from app.customers.wechat.analysis.ai_common import _owner, _settings, analysis_context, analysis_settings
from app.customers.wechat.analysis.ai_usage import record_usage
from app.customers.wechat.analysis.analysis_input import MAX_SEGMENT_MESSAGES, annotate_senders
from app.customers.wechat.analysis.analysis_queries import message_segments, synthesis_inputs
from app.customers.wechat.batch.batch_snapshot import conversation_snapshot, conversation_snapshots
from app.customers.wechat.batch.input_fingerprint import FingerprintInputError, segment_matches
from app.customers.wechat.analysis.deepseek import analyze_messages, synthesize_analyses
from app.customers.wechat.analysis.deepseek_client import AnalysisError
from app.customers.wechat.analysis.lead_rules import snapshot_lead_rules
from app.domain.enums import AuditAction
from app.domain.options import OptionSet
from app.domain.wechat import WechatConversation, WechatMessage
from app.domain.wechat_ai import WechatAnalysis, WechatBatchAnalysis, WechatBatchAnalysisItem
from app.settings.auth.session import get_current_user, require_permissions
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import WECHAT_BATCH_ANALYSIS_SETTINGS_CODE
from app.shared.idempotency import reserve_idempotency

router = APIRouter(tags=['微信批量分析'])

BATCH_CONFIG = WECHAT_BATCH_ANALYSIS_SETTINGS_CODE

class BatchSettingsUpdate(BaseModel):
    auto_enabled: bool
    expected_auto_enabled: bool
    registration_mode: RegistrationMode | None = None
    expected_registration_mode: RegistrationMode | None = None

class BatchCreate(BaseModel):
    conversation_ids: list[int] = Field(min_length=1, max_length=MAX_BATCH_CONVERSATIONS)

class BatchProcess(BaseModel):
    retry_failed: bool = False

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

def _batch_item_output(item):
    return {'conversation_id':item.conversation_id,'status':item.status,'processed':item.processed,'total':item.total,'cursor':item.cursor,'max_message_id':item.max_message_id}

def _batch_status(statuses):
    return 'COMPLETE' if not statuses or statuses <= {'COMPLETE', 'SKIPPED'} else 'RUNNING' if statuses & {'PENDING', 'RUNNING', 'SYNTHESIZING'} else 'PARTIAL'


def _batch_output(db, task, items=None):
    if items is None:
        items=db.scalars(select(WechatBatchAnalysisItem).where(WechatBatchAnalysisItem.batch_id==task.id).order_by(WechatBatchAnalysisItem.id)).all()
    statuses={i.status for i in items}
    status = _batch_status(statuses)
    return {'id':task.id,'status':status,'items':[_batch_item_output(i) for i in items], 'rule_snapshot':task.rule_snapshot}


def _process_output(db, task, item, compact):
    if not compact:
        return _batch_output(db, task)
    statuses = set(db.scalars(select(WechatBatchAnalysisItem.status).where(WechatBatchAnalysisItem.batch_id == task.id).distinct()).all())
    return {'id': task.id, 'status': _batch_status(statuses), 'item': _batch_item_output(item) if item else None}

def _get_batch(db, batch_id, user):
    task=db.get(WechatBatchAnalysis,batch_id)
    if task is None: raise NotFound('批量分析任务不存在')
    if not user.is_admin and task.owner_id != user.id: raise PermissionDenied('只能处理自己的分析任务')
    return task

def _input_changed(db, item):
    if item.input_snapshot is None:
        return False
    try:
        snapshot = item.input_snapshot
        bounded = isinstance(snapshot, dict) and snapshot.get('bounded') is True
        expected = {key: value for key, value in snapshot.items() if key != 'bounded'} if bounded else snapshot
        return conversation_snapshot(db, item.conversation_id, max_message_id=item.max_message_id if bounded else None) != expected
    except FingerprintInputError:
        return True

def _mark_stale(db, task, item, compact=False):
    item.status = 'STALE'
    db.flush()
    return _process_output(db, task, item, compact)

@router.post('/wechat/batch-analyses', status_code=201, response_model=BatchOutput, response_model_exclude_unset=True)
def create_batch(payload: BatchCreate, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE), idempotency_key: str = Header(alias="Idempotency-Key"), automatic: bool = Header(default=False, alias="X-Wechat-Automatic")):
    automatic = automatic is True
    if automatic is True and not _batch_enabled(db): raise Validation('自动分析已关闭')
    if len(set(payload.conversation_ids)) != len(payload.conversation_ids): raise Validation('会话不可重复')
    requested = db.scalars(select(WechatConversation).where(WechatConversation.id.in_(payload.conversation_ids))).all()
    by_id = {item.id: item for item in requested}
    for cid in payload.conversation_ids:
        if cid not in by_id: raise NotFound('微信会话不存在')
        _owner(by_id[cid], user)
    scope = 'wechat.batch.create.auto' if automatic else 'wechat.batch.create'
    record, previous = reserve_idempotency(db, user_id=user.id, scope=scope, key=idempotency_key, payload=payload)
    if previous is not None:
        if previous.get('id') is None: return JSONResponse(status_code=200, content=previous)
        return _batch_output(db, _get_batch(db, previous['id'], user))
    # 锁定顺序一致，防止重叠会话的并发创建互相死锁。
    locked = db.scalars(select(WechatConversation).where(WechatConversation.id.in_(payload.conversation_ids)).order_by(WechatConversation.id).with_for_update().execution_options(populate_existing=True)).all()
    locked_by_id = {item.id: item for item in locked}
    for cid in payload.conversation_ids:
        if cid not in locked_by_id: raise NotFound('微信会话不存在')
        _owner(locked_by_id[cid], user)
    active = db.scalar(select(WechatBatchAnalysisItem).where(
        WechatBatchAnalysisItem.conversation_id.in_(payload.conversation_ids),
        WechatBatchAnalysisItem.status.in_(['PENDING', 'RUNNING', 'SYNTHESIZING']),
    ).order_by(WechatBatchAnalysisItem.id))
    if active is not None:
        raise Conflict('会话已有未完成的分析任务，请先恢复该任务', code=ErrorCode.WECHAT_ANALYSIS_IN_PROGRESS, details={'task_id': active.batch_id})
    try:
        snapshots = conversation_snapshots(db, payload.conversation_ids)
    except FingerprintInputError as exc:
        raise Validation(str(exc)) from exc
    skipped = set()
    if not automatic:
        snapshots = {cid: {**snapshot, 'bounded': True} for cid, snapshot in snapshots.items()}
    if automatic:
        latest_rows = db.execute(select(WechatAnalysis.conversation_id, func.max(WechatAnalysis.id))
            .where(WechatAnalysis.conversation_id.in_(payload.conversation_ids), WechatAnalysis.status == 'COMPLETE',
                   WechatAnalysis.kind.in_(['SINGLE', 'BATCH_SUMMARY'])).group_by(WechatAnalysis.conversation_id)).all()
        latest = dict(latest_rows)
        previous = {}
        if latest:
            for analysis_id, snapshot in db.execute(select(WechatBatchAnalysisItem.summary_analysis_id, WechatBatchAnalysisItem.input_snapshot)
                    .where(WechatBatchAnalysisItem.summary_analysis_id.in_(latest.values()), WechatBatchAnalysisItem.status == 'COMPLETE')):
                previous.setdefault(analysis_id, []).append(snapshot)
        for cid, snapshot in snapshots.items():
            prior = previous.get(latest.get(cid), [])
            if not snapshot['total'] or (prior and all(value == snapshot for value in prior)):
                skipped.add(cid)
        if len(skipped) == len(payload.conversation_ids):
            record.response = {'id': None, 'status': 'UP_TO_DATE', 'items': []}
            return JSONResponse(status_code=200, content=record.response)
    task=WechatBatchAnalysis(owner_id=user.id, rule_snapshot=snapshot_lead_rules(db), created_by=user.username, updated_by=user.username)
    db.add(task); db.flush()
    for cid in payload.conversation_ids:
        total, max_id = snapshots[cid]['total'], snapshots[cid]['max_message_id']
        db.add(WechatBatchAnalysisItem(batch_id=task.id,conversation_id=cid,max_message_id=max_id or 0,total=total,processed=0,cursor=0,status='SKIPPED' if cid in skipped else 'PENDING' if total else 'COMPLETE', input_snapshot=snapshots.get(cid)))
    db.flush()
    record_audit(db,action=AuditAction.WECHAT_ANALYZE,entity_type='wechat_batch_analysis',entity_id=task.id,actor=user.username,after={'conversations':len(payload.conversation_ids)})
    record.response = {'id':task.id}
    return _batch_output(db,task)

@router.get('/wechat/batch-analyses', response_model=BatchList, response_model_exclude_unset=True)
def list_batches(unfinished: bool = False, limit: int = Query(default=100, ge=1, le=100),
                 before_id: int | None = Query(default=None, gt=0), db: Session = Depends(get_db),
                 user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    statement = select(WechatBatchAnalysis).where(WechatBatchAnalysis.owner_id == user.id)
    if unfinished:
        statement = statement.where(select(WechatBatchAnalysisItem.id).where(
            WechatBatchAnalysisItem.batch_id == WechatBatchAnalysis.id,
            WechatBatchAnalysisItem.status.notin_(['COMPLETE', 'SKIPPED'])).exists())
    if before_id is not None:
        statement = statement.where(WechatBatchAnalysis.id < before_id)
    tasks = db.scalars(statement.order_by(WechatBatchAnalysis.id.desc()).limit(limit)).all()
    grouped = {task.id: [] for task in tasks}
    if grouped:
        items = db.scalars(select(WechatBatchAnalysisItem).where(WechatBatchAnalysisItem.batch_id.in_(grouped))
                           .order_by(WechatBatchAnalysisItem.id)).all()
        for item in items:
            grouped[item.batch_id].append(item)
    return {'items': [_batch_output(db, task, grouped[task.id]) for task in tasks],
            'next_before_id': tasks[-1].id if len(tasks) == limit else None}

@router.get('/wechat/batch-analyses/{batch_id}', response_model=BatchOutput, response_model_exclude_unset=True)
def get_batch(batch_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    return _batch_output(db,_get_batch(db,batch_id,user))

@router.post('/wechat/batch-analyses/{batch_id}/process', response_model=BatchOutput | BatchCompact, response_model_exclude_unset=True)
def process_batch(batch_id: int, payload: BatchProcess, compact: bool = False, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE), automatic: bool = Header(default=False, alias="X-Wechat-Automatic")):
    task=_get_batch(db,batch_id,user)
    if automatic is True and not _batch_enabled(db): raise Validation('自动分析已关闭')
    item = claim_next(db, task.id, payload.retry_failed)
    if item is None: return _process_output(db, task, None, compact)
    conversation = db.get(WechatConversation, item.conversation_id)
    if conversation is None: raise NotFound('微信会话不存在')
    if item.processed == item.total and item.total > 0:
        if _input_changed(db, item): return _mark_stale(db, task, item, compact)
        parts = db.scalars(select(WechatAnalysis).where(
            WechatAnalysis.id.in_(item.part_ids), WechatAnalysis.conversation_id == item.conversation_id,
        ).order_by(WechatAnalysis.id)).all()
        if len(parts) != len(item.part_ids):
            item.status='FAILED'; db.flush()
            return JSONResponse(status_code=502,content={'code':'WECHAT_ANALYSIS_FAILED','message':'分析分段缺失','details':{'status':'FAILED'}})
        inputs = synthesis_inputs(db, conversation, parts, item.max_message_id)
        try:
            key, model, provider = analysis_settings(db, _settings)
            if item.input_snapshot is not None and item.analysis_model not in (None, model): return _mark_stale(db, task, item, compact)
            with model_call(db, item, model), record_usage(db, actor_id=task.owner_id, operation='SYNTHESIS', model=model, conversation_id=item.conversation_id, batch_id=task.id):
                provider = {**provider, **analysis_context(db, inputs)}
                result = (synthesize_analyses(key, model, inputs, rules=task.rule_snapshot, **provider) if task.rule_snapshot is not None
                          else synthesize_analyses(key, model, inputs, **provider))
        except (AnalysisError, Validation):
            item.status='FAILED'; db.flush()
            return JSONResponse(status_code=502,content={'code':'WECHAT_ANALYSIS_FAILED','message':'会话综合失败，可重试','details':{'status':'FAILED'}})
        if _input_changed(db, item): return _mark_stale(db, task, item, compact)
        all_ids=[mid for part in parts for mid in part.message_ids]
        summary = WechatAnalysis(conversation_id=item.conversation_id,summary=result['summary'],evidence_ids=result['evidence_ids'],message_ids=all_ids,lead_data=result.get('lead_data'),kind='BATCH_SUMMARY',created_by=user.username,updated_by=user.username)
        db.add(summary); db.flush()
        register_private_contact(db, conversation, user, summary)
        item.summary_analysis_id = summary.id
        item.status='COMPLETE'; db.flush()
        record_audit(db,action=AuditAction.WECHAT_ANALYZE,entity_type='wechat_batch_analysis',entity_id=task.id,actor=user.username,after={'conversation_id':item.conversation_id,'status':'COMPLETE'})
        return _process_output(db, task, item, compact)
    messages = db.scalars(select(WechatMessage).where(
        WechatMessage.conversation_id == item.conversation_id,
        WechatMessage.id > item.cursor, WechatMessage.id <= item.max_message_id,
    ).order_by(WechatMessage.id).limit(MAX_SEGMENT_MESSAGES)).all()
    if not messages:
        if item.input_snapshot is not None: return _mark_stale(db, task, item, compact)
        if item.processed != item.total: item.status='FAILED'
        else: item.status='COMPLETE'
        db.flush()
        return _process_output(db, task, item, compact)
    try:
        rows = next(message_segments(db, messages))
    except Validation:
        item.status = 'FAILED'
        db.flush()
        return JSONResponse(status_code=502, content={
            'code': 'WECHAT_ANALYSIS_FAILED', 'message': '单条消息过长', 'details': {'status': 'FAILED'},
        })
    if item.input_snapshot is not None:
        segments = item.input_snapshot.get('segments') if isinstance(item.input_snapshot, dict) else None
        index = len(item.part_ids or [])
        if not isinstance(segments, list) or index >= len(segments) or not segment_matches(rows, segments[index]):
            return _mark_stale(db, task, item, compact)
    try:
        key, model, provider = analysis_settings(db, _settings)
        if item.input_snapshot is not None and item.analysis_model not in (None, model): return _mark_stale(db, task, item, compact)
        with model_call(db, item, model), record_usage(db, actor_id=task.owner_id, operation='SEGMENT', model=model, conversation_id=item.conversation_id, batch_id=task.id):
            model_rows = annotate_senders(rows, conversation)
            provider = {**provider, **analysis_context(db, model_rows)}
            result = (analyze_messages(key, model, model_rows, rules=task.rule_snapshot, **provider) if task.rule_snapshot is not None
                      else analyze_messages(key, model, model_rows, **provider))
    except (AnalysisError, Validation):
        item.status='FAILED'; db.flush()
        record_audit(db,action=AuditAction.WECHAT_ANALYZE,entity_type='wechat_batch_analysis',entity_id=task.id,actor=user.username,after={'conversation_id':item.conversation_id,'status':'FAILED'})
        return JSONResponse(status_code=502,content={'code':'WECHAT_ANALYSIS_FAILED','message':'批量分析失败，可重试','details':{'status':'FAILED'}})
    if item.input_snapshot is not None:
        # 当前分段回写前只复核这批消息，完整历史仍在综合前后核对。
        fresh = db.scalars(select(WechatMessage).where(
            WechatMessage.conversation_id == item.conversation_id,
            WechatMessage.id.in_([row["id"] for row in rows]),
        ).order_by(WechatMessage.id).execution_options(populate_existing=True)).all()
        try:
            current = next(message_segments(db, fresh), [])
        except Validation:
            return _mark_stale(db, task, item, compact)
        if not segment_matches(current, segments[index]):
            return _mark_stale(db, task, item, compact)
    part = WechatAnalysis(
        conversation_id=item.conversation_id, summary=result['summary'], evidence_ids=result['evidence_ids'],
        message_ids=[row['id'] for row in rows], lead_data=result.get('lead_data'), kind='BATCH_SEGMENT',
        created_by=user.username, updated_by=user.username,
    )
    db.add(part); db.flush()
    item.part_ids=[*(item.part_ids or []), part.id]
    item.cursor = rows[-1]['id']
    item.processed += len(rows)
    item.status='SYNTHESIZING' if item.processed == item.total else 'RUNNING'
    db.flush()
    return _process_output(db, task, item, compact)
