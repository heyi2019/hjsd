"""微信会话分析和人工确认。"""
from app.customers.wechat.response_schemas import Analysis, AnalysisConfirmation, AnalysisExport
from fastapi import APIRouter, Depends, Header
from app.shared.idempotency import reserve_idempotency
from app.core.write_revision import write_revision
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.time import now_second
from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser, PERM_WECHAT_READ, PERM_WECHAT_MANAGE, PERM_WECHAT_EXPORT
from app.customers.wechat.analysis.ai_common import _owner, _settings, analysis_context, analysis_settings
from app.customers.wechat.analysis.ai_usage import record_usage
from app.customers.wechat.analysis.analysis_input import annotate_senders
from app.customers.wechat.analysis.analysis_queries import message_segments
from app.customers.wechat.analysis.deepseek import analyze_messages
from app.customers.wechat.analysis.deepseek_client import AnalysisError
from app.customers.wechat.analysis.lead_rules import snapshot_lead_rules
from app.customers.wechat.conversations.service import get_conversation
from app.domain.enums import AuditAction
from app.domain.wechat import WechatMessage
from app.domain.wechat_ai import WechatAnalysis
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit

router = APIRouter(tags=['微信分析'])

class AnalysisRequest(BaseModel):
    message_ids: list[int] = Field(min_length=1, max_length=5000)

class Confirmation(BaseModel):
    summary: str = Field(min_length=1, max_length=10000)
    expected_manual_summary: str | None

@router.post('/wechat/conversations/{conversation_id}/analyses', status_code=201, response_model=Analysis, response_model_exclude_unset=True)
def analyze(conversation_id: int, payload: AnalysisRequest, idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
            db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    conversation = get_conversation(db, conversation_id, user)
    _owner(conversation, user)
    if len(set(payload.message_ids)) != len(payload.message_ids): raise Validation('消息不可重复')
    messages = db.scalars(select(WechatMessage).where(WechatMessage.conversation_id == conversation_id, WechatMessage.id.in_(payload.message_ids)).order_by(WechatMessage.sent_at, WechatMessage.id)).all()
    if len(messages) != len(payload.message_ids): raise NotFound('消息不存在')
    record = None
    if idempotency_key:
        record, replay = reserve_idempotency(db, user_id=user.id, scope=f"wechat/{conversation_id}/analysis",
                                             key=idempotency_key, payload=payload)
        if replay is not None:
            _owner(get_conversation(db, conversation_id, user), user)
            if replay.get("code") == "WECHAT_ANALYSIS_FAILED":
                return JSONResponse(status_code=502, content=replay)
            return replay
    # 同一批消息即使从另一台设备发起，也仅允许一个在途模型请求。
    lock_key = int(write_revision("wechat-analysis", conversation_id, sorted(payload.message_ids))[:15], 16)
    if not db.scalar(select(func.pg_try_advisory_xact_lock(lock_key))):
        raise Conflict("这些消息正在分析，请稍后查看分析记录")
    batches = list(message_segments(db, messages))
    try:
        key, model, provider = analysis_settings(db, _settings)
        rule_snapshot = snapshot_lead_rules(db)
        with record_usage(db, actor_id=user.id, operation='ANALYZE', model=model, conversation_id=conversation_id):
            results = [analyze_messages(key, model, annotate_senders(batch, conversation), rules=rule_snapshot, direct_reply=len(batches) == 1, **provider, **analysis_context(db, batch)) for batch in batches]
    except (AnalysisError, Validation):
        item = WechatAnalysis(conversation_id=conversation_id, summary='', evidence_ids=[], message_ids=[m.id for m in messages], status='FAILED', created_by=user.username, updated_by=user.username)
        db.add(item); db.flush()
        record_audit(db, action=AuditAction.WECHAT_ANALYZE, entity_type='wechat_conversation', entity_id=conversation_id, actor=user.username, after={'analysis_id':item.id, 'status':'FAILED'})
        failure = {'code':'WECHAT_ANALYSIS_FAILED', 'message':'分析失败，请检查模型配置后重试', 'details':{'analysis_id':item.id}}
        if record is not None:
            record.response = failure
        return JSONResponse(status_code=502, content=failure)
    summary = '\n'.join(x['summary'] for x in results)
    evidence = list(dict.fromkeys(i for x in results for i in x['evidence_ids']))
    item = WechatAnalysis(conversation_id=conversation_id, summary=summary, evidence_ids=evidence, message_ids=[m.id for m in messages], lead_data=results[0].get('lead_data') if len(results) == 1 else None, created_by=user.username, updated_by=user.username)
    db.add(item); db.flush()
    record_audit(db, action=AuditAction.WECHAT_ANALYZE, entity_type='wechat_conversation', entity_id=conversation_id, actor=user.username, after={'analysis_id':item.id, 'message_count':len(messages)})
    response = {'id':item.id, 'summary':item.summary, 'evidence_ids':item.evidence_ids, 'message_ids':item.message_ids, 'manual_summary':item.manual_summary, 'lead_data':item.lead_data, 'status':item.status, 'kind':item.kind}
    if record is not None:
        record.response = response
    return response

@router.get('/wechat/conversations/{conversation_id}/analyses', response_model=list[Analysis], response_model_exclude_unset=True)
def list_analyses(conversation_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ)):
    get_conversation(db, conversation_id, user)
    rows = db.scalars(select(WechatAnalysis).where(WechatAnalysis.conversation_id == conversation_id).order_by(WechatAnalysis.id.desc()).limit(100)).all()
    return [{'id':x.id, 'summary':x.summary, 'evidence_ids':x.evidence_ids, 'message_ids':x.message_ids, 'manual_summary':x.manual_summary, 'manual_confirmed_by':x.updated_by if x.manual_summary is not None else None, 'manual_confirmed_at':x.updated_at.isoformat() if x.manual_summary is not None else None, 'lead_data':x.lead_data, 'status':x.status, 'kind':x.kind} for x in rows]


@router.get('/wechat/conversations/{conversation_id}/analyses/export', response_model=AnalysisExport, response_model_exclude_unset=True)
def export_analyses(conversation_id: int, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_EXPORT)):
    conversation = get_conversation(db, conversation_id, user)
    rows = db.scalars(select(WechatAnalysis).where(WechatAnalysis.conversation_id == conversation_id).order_by(WechatAnalysis.id)).all()
    record_audit(db, action=AuditAction.WECHAT_EXPORT, entity_type='wechat_conversation', entity_id=conversation_id,
                 actor=user.username, after={'export': 'analyses', 'count': len(rows)})
    data = {'version': 1, 'conversation': {'id': conversation.id, 'name': conversation.name, 'kind': conversation.kind,
                                           'account': conversation.account, 'source_id': conversation.source_id, 'owner_id': conversation.owner_id},
            'analyses': [{'id': row.id, 'kind': row.kind, 'status': row.status, 'summary': row.summary,
                          'manual_summary': row.manual_summary, 'lead_data': row.lead_data, 'evidence_ids': row.evidence_ids,
                          'message_ids': row.message_ids, 'created_at': row.created_at.isoformat(),
                          'updated_at': row.updated_at.isoformat(), 'created_by': row.created_by, 'updated_by': row.updated_by} for row in rows]}
    return JSONResponse(content=data, headers={'Content-Disposition': f'attachment; filename=wechat-analysis-{conversation_id}.json', 'Cache-Control': 'no-store'})

@router.post('/wechat/analyses/{analysis_id}/confirm', response_model=AnalysisConfirmation, response_model_exclude_unset=True)
def confirm(analysis_id: int, payload: Confirmation, db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)):
    item = db.scalar(select(WechatAnalysis).where(WechatAnalysis.id == analysis_id).with_for_update())
    if item is None: raise NotFound('分析不存在')
    _owner(get_conversation(db, item.conversation_id, user), user)
    if item.status != 'COMPLETE': raise Validation('仅已完成的分析可以确认')
    if item.manual_summary != payload.expected_manual_summary: raise Conflict('分析内容已被修改，请重新读取')
    item.manual_summary = payload.summary
    item.updated_by = user.username
    item.updated_at = now_second()
    db.flush()
    record_audit(db, action=AuditAction.WECHAT_ANALYSIS_CONFIRM, entity_type='wechat_conversation', entity_id=item.conversation_id, actor=user.username, after={'analysis_id':item.id})
    return {'id':item.id, 'manual_summary':item.manual_summary, 'manual_confirmed_by':item.updated_by, 'manual_confirmed_at':item.updated_at.isoformat()}
