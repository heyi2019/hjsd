"""WECHAT-01 微信分析的证据、人工确认与语音持久化。"""
from wechat_test_support import grant_viewer_conversation_access, post_wechat_import
import io
import wave
import pytest
from sqlalchemy import select
from app.domain.wechat import WechatMessage
from app.domain.wechat_ai import WechatAnalysis, WechatVoice

pytestmark = pytest.mark.db


def test_usage_groups_calls_by_business_operation_with_actor_and_project(seeded_client, seeded_db, headers):
    from app.domain.wechat_ai import WechatAiUsage
    rows = [
        WechatAiUsage(actor_id=1, operation='SEGMENT', operation_group='batch:9', batch_id=9, model='deepseek-flash', status='MEASURED', token_data={'input': 10, 'output': 4, 'total': 14, 'cached': 2, 'uncached': 8}),
        WechatAiUsage(actor_id=1, operation='SYNTHESIS', operation_group='batch:9', batch_id=9, model='deepseek-flash', status='UNKNOWN'),
        WechatAiUsage(actor_id=1, operation='SEGMENT', batch_id=9, model='deepseek-flash', status='MEASURED', token_data={'input': 7, 'output': 3, 'total': 10, 'cached': 0, 'uncached': 7}),
        WechatAiUsage(actor_id=1, operation='FINDER', operation_group='finder:1', model='deepseek-flash', status='MEASURED', token_data={'input': 6, 'output': 2, 'total': 8, 'cached': 1, 'uncached': 5}),
    ]
    from datetime import datetime
    rows[0].created_at = datetime(2026, 12, 1, 23, 59, 59)
    rows[1].created_at = datetime(2026, 12, 2)
    rows[2].created_at = datetime(2026, 12, 3)
    rows[3].created_at = datetime(2026, 12, 2)
    rows[3].model = "another-model"
    seeded_db.add_all(rows); seeded_db.flush()
    filtered = seeded_client.get("/api/wechat/ai-usage?from_date=2026-12-02&to_date=2026-12-02&model=deepseek-flash", headers=headers).json()
    assert filtered["totals"]["calls"] == filtered["totals"]["unknown_calls"] == 1
    assert [item["operation"] for item in filtered["by_operation"]] == ["SYNTHESIS"]
    assert [call["id"] for item in filtered["recent"] for call in item["attempts"]] == [rows[1].id]
    response = seeded_client.get('/api/wechat/ai-usage', headers=headers)
    assert response.status_code == 200
    result = response.json()['recent']
    assert len(result) == 2
    lead = next(item for item in result if item['project'] == 'ACQUISITION')
    finder = next(item for item in result if item['project'] == 'FINDER')
    assert lead['tokens']['total'] == 24 and lead['attempt_count'] == 3 and lead['unknown_calls'] == 1
    assert [call['status'] for call in lead['attempts']] == ['MEASURED', 'UNKNOWN', 'MEASURED']
    assert lead['actor_name'] and lead['created_at']
    assert finder['tokens']['total'] == 8 and finder['attempt_count'] == 1


def test_finder_retries_are_recorded_as_one_business_operation(seeded_db, monkeypatch):
    import json
    from sqlalchemy.orm import Session
    from app.domain.wechat_ai import WechatAiUsage
    from app.shared.ai.ai_usage import finder_usage
    from app.workbench.ai_finder import model_client
    monkeypatch.setattr(model_client, '_load_llm', lambda db: ('secret', 'deepseek-flash', 'https://api.deepseek.com'))
    class Reply:
        def __enter__(self): return self
        def __exit__(self, *_args): pass
        def read(self, _size):
            return json.dumps({'usage': {'prompt_tokens': 10, 'completion_tokens': 3, 'total_tokens': 13, 'prompt_cache_hit_tokens': 0, 'prompt_cache_miss_tokens': 10}, 'choices': [{'message': {'content': '{"ok": true}'}}]}).encode()
    attempts = iter([TimeoutError(), Reply()])
    def open_request(*_args, **_kwargs):
        value = next(attempts)
        if isinstance(value, Exception): raise value
        return value
    monkeypatch.setattr(model_client._LLM_OPENER, 'open', open_request)
    with finder_usage(seeded_db, 1):
        assert model_client.call_json(seeded_db, 'system', 'request') == {'ok': True}
    seeded_db.rollback()
    with Session(bind=seeded_db.get_bind()) as independent:
        items = independent.scalars(select(WechatAiUsage).order_by(WechatAiUsage.id)).all()
        assert len(items) == 2 and items[0].operation_group == items[1].operation_group
        assert [item.status for item in items] == ['UNKNOWN', 'MEASURED']
        assert all(item.operation == 'FINDER' for item in items)


def test_usage_summary_includes_unknown_and_separates_voice_from_tokens(seeded_client, seeded_db, headers):
    from decimal import Decimal
    from app.domain.wechat_ai import WechatAiUsage
    seeded_db.add_all([
        WechatAiUsage(actor_id=1, conversation_id=7, batch_id=9, operation='SEGMENT', model='deepseek-flash', status='MEASURED', token_data={'input': 1000, 'output': 500, 'total': 1500, 'cached': 400, 'uncached': 600}, estimated_yuan=Decimal('0.00521600'), price_version='deepseek-2026-12-11-peak'),
        WechatAiUsage(actor_id=1, conversation_id=7, operation='VOICE', model='asr', status='MEASURED', duration_ms=1000, estimated_yuan=Decimal('0.00021667'), price_version='deepseek-2026-12-11-peak'),
        WechatAiUsage(actor_id=1, conversation_id=7, operation='IMAGE', model='deepseek-flash', status='UNKNOWN'),
    ])
    seeded_db.flush()
    response = seeded_client.get('/api/wechat/ai-usage', headers=headers)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data['totals']['input_tokens'] == 1000
    assert data['totals']['output_tokens'] == 500
    assert data['totals']['total_tokens'] == 1500
    assert data['totals']['voice_duration_ms'] == 1000
    assert data['totals']['unknown_calls'] == 1
    assert Decimal(data['totals']['estimated_yuan']) == Decimal('0.00543267')
    groups = {row['operation']: row for row in data['by_operation']}
    assert groups['VOICE']['voice_duration_ms'] == 1000
    assert groups['IMAGE']['incomplete_calls'] == 1
    assert groups['SEGMENT']['total_tokens'] == 1500
    assert any(row['batch_id'] == 9 and row['operation'] == 'SEGMENT' for row in data['recent'])
    first = seeded_client.get('/api/wechat/ai-usage?limit=2', headers=headers).json()
    assert len(first['recent']) == 2 and first['next_before_id'] == first['recent'][-1]['id']
    second = seeded_client.get(f"/api/wechat/ai-usage?limit=2&before_id={first['next_before_id']}", headers=headers).json()
    assert len(second['recent']) == 1 and second['next_before_id'] is None
    assert first['totals']['calls'] == second['totals']['calls'] == 3
    assert {row['id'] for row in first['recent']}.isdisjoint({row['id'] for row in second['recent']})


def test_usage_ledger_survives_business_rollback_and_records_unknown_requests(seeded_db):
    import json
    from sqlalchemy.orm import Session
    from app.customers.wechat.analysis.ai_usage import record_usage
    from app.customers.wechat.analysis.deepseek import analyze_messages
    from app.customers.wechat.analysis.deepseek_client import AnalysisError
    from app.domain.wechat_ai import WechatAiUsage
    class Reply:
        def __enter__(self): return self
        def __exit__(self, *_args): pass
        def read(self, _size): return json.dumps({'usage': {'prompt_tokens': 1000, 'completion_tokens': 500, 'total_tokens': 1500, 'prompt_cache_hit_tokens': 400, 'prompt_cache_miss_tokens': 600}, 'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps({'summary': '错误', 'evidence_ids': [999]})}}]}).encode()
    rows = [{'id': 1, 'sender': '客户', 'sent_at': 123, 'content': '测试'}]
    with record_usage(seeded_db, actor_id=1, operation='SEGMENT', model='deepseek-flash', batch_id=9):
        with pytest.raises(AnalysisError): analyze_messages('secret', 'deepseek-flash', rows, open_request=lambda *_a, **_k: Reply())
        with pytest.raises(AnalysisError): analyze_messages('secret', 'deepseek-flash', rows, open_request=lambda *_a, **_k: (_ for _ in ()).throw(TimeoutError()))
    seeded_db.rollback()
    with Session(bind=seeded_db.get_bind()) as independent:
        recorded = independent.scalars(select(WechatAiUsage).order_by(WechatAiUsage.id)).all()
        assert [item.status for item in recorded] == ['MEASURED', 'UNKNOWN']
        assert recorded[0].token_data['total'] == 1500 and recorded[0].batch_id == 9
        assert recorded[1].token_data is None and recorded[1].estimated_yuan is None


@pytest.mark.parametrize('kind', ['voice', 'image'])
def test_media_recognition_concurrent_requests_replay_completed_result(v1_engine, monkeypatch, kind):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from uuid import uuid4
    from sqlalchemy import text
    from sqlalchemy.orm import sessionmaker
    import app.customers.wechat.media.media_router as media
    from app.core.errors import Conflict
    from app.core.security import DEV_USERS
    from app.domain.base import Base
    from app.domain.foundation import AuditLog
    from app.domain.users import Team
    from app.domain.wechat import WechatConversation
    from app.domain.wechat_ai import WechatImage

    schema='wx_media_race_'+uuid4().hex[:12]
    with v1_engine.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    isolated=v1_engine.execution_options(schema_translate_map={None:schema})
    tables=[Team.__table__, WechatConversation.__table__, WechatMessage.__table__, WechatVoice.__table__, WechatImage.__table__, AuditLog.__table__]
    try:
        Base.metadata.create_all(bind=isolated,tables=tables)
        factory=sessionmaker(bind=isolated,autoflush=False)
        with factory.begin() as db:
            conv=WechatConversation(owner_id=1,account='wx',source_id='chat',name='测试',kind='PRIVATE',created_by='test',updated_by='test')
            db.add(conv); db.flush()
            msg=WechatMessage(conversation_id=conv.id,source_id='1',sent_at=123,sender='a',kind=kind,content='媒体')
            db.add(msg); db.flush(); mid=msg.id
            item=(WechatVoice(message_id=mid,audio_wav=b'audio',created_by='test',updated_by='test') if kind=='voice'
                  else WechatImage(message_id=mid,image_data=b'image',mime='image/png',created_by='test',updated_by='test'))
            db.add(item)
        monkeypatch.setattr(media, '_settings', lambda db: ('secret','test'))
        monkeypatch.setattr(media, '_recognition_settings', lambda db: {'voice_enabled':True,'image_enabled':True})
        calls=[]; started=Event(); release=Event()
        def model(*args):
            calls.append(1); started.set()
            assert release.wait(timeout=10)
            return {'text':'识别结果'}
        monkeypatch.setattr(media, 'transcribe_wav' if kind=='voice' else 'recognize_image', model)
        endpoint=media.transcribe if kind=='voice' else media.process_image
        def work():
            with factory.begin() as db:
                return endpoint(mid,db,DEV_USERS['admin'])
        with ThreadPoolExecutor(max_workers=2) as pool:
            first=pool.submit(work)
            assert started.wait(timeout=10)
            second=pool.submit(work)
            with pytest.raises(Conflict):
                second.result(timeout=10)
            release.set()
            result=first.result(timeout=10)
        assert len(calls)==1
        assert result == {'message_id':mid,'status':'COMPLETE','text':'识别结果'}
        with factory.begin() as db:
            assert endpoint(mid,db,DEV_USERS['admin']) == result
        assert len(calls)==1
        # A known failure persists and a subsequent request can retry.
        model_type=WechatVoice if kind=='voice' else WechatImage
        model_attr='transcribe_wav' if kind=='voice' else 'recognize_image'
        with factory.begin() as db:
            item=db.scalar(select(model_type).where(model_type.message_id==mid))
            item.status='PENDING'
        from app.customers.wechat.analysis.deepseek_client import AnalysisError
        def fail(*args): raise AnalysisError('temporary')
        monkeypatch.setattr(media, model_attr, fail)
        with factory.begin() as db:
            assert endpoint(mid,db,DEV_USERS['admin']).status_code == 502
        with factory() as db:
            assert db.scalar(select(model_type).where(model_type.message_id==mid)).status == 'FAILED'
        monkeypatch.setattr(media, model_attr, model)
        with factory.begin() as db:
            assert endpoint(mid,db,DEV_USERS['admin']) == result
        assert len(calls)==2
        # A process/transaction interruption releases the lock and allows recovery;
        # the external service may already have charged for the rolled-back call.
        with factory.begin() as db:
            db.scalar(select(model_type).where(model_type.message_id==mid)).status='PENDING'
        with factory() as db:
            assert endpoint(mid,db,DEV_USERS['admin']) == result
            db.rollback()
        with factory.begin() as db:
            assert endpoint(mid,db,DEV_USERS['admin']) == result
        assert len(calls)==4
    finally:
        with v1_engine.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))


def test_analysis_history_confirmation_and_voice(seeded_client, seeded_db, headers, monkeypatch):
    import app.customers.wechat.analysis.analysis_router as ai
    import app.customers.wechat.media.media_router as media
    monkeypatch.setattr(ai, '_settings', lambda db: ('secret', 'test'))
    monkeypatch.setattr(media, '_settings', lambda db: ('secret', 'test'))
    monkeypatch.setattr(ai, 'analyze_messages', lambda key, model, rows, **_kwargs: {'summary': rows[0]['content'], 'evidence_ids':[rows[0]['id']]})
    transcription_calls = []
    monkeypatch.setattr(media, 'transcribe_wav', lambda key, audio: transcription_calls.append('voice') or {'text':'语音预算五千'})
    body={'account':'wx-ai','conversation':'chat-ai','name':'测试','kind':'PRIVATE','messages':[{'server_id':'4','sent_at':123,'sender':'a','kind':'voice','content':'[语音]'}]}
    created=post_wechat_import(seeded_client,json=body,headers=headers)
    assert created.status_code == 201, created.text
    cid=created.json()['id']
    seeded_db.expire_all()
    mid=seeded_db.scalar(select(WechatMessage.id).where(WechatMessage.conversation_id == cid))
    audio=io.BytesIO()
    with wave.open(audio, 'wb') as wav:
        wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(8000); wav.writeframes(b'\x00\x00'*8000)
    upload=seeded_client.put(f'/api/wechat/messages/{mid}/voice',content=audio.getvalue(),headers=headers)
    assert upload.status_code == 200, upload.text
    assert seeded_client.put('/api/wechat/recognition-settings', json={'voice_enabled':True,'image_enabled':False,'expected':{'voice_enabled':False,'image_enabled':False}}, headers=headers).status_code == 200
    transcript=seeded_client.post(f'/api/wechat/messages/{mid}/transcriptions',headers=headers)
    assert transcript.json()['text'] == '语音预算五千'
    same=seeded_client.put(f'/api/wechat/messages/{mid}/voice',content=audio.getvalue(),headers=headers)
    assert same.status_code == 200 and same.json()['status'] == 'COMPLETE'
    changed=audio.getvalue()[:-2]+b'\x01\x00'
    assert seeded_client.put(f'/api/wechat/messages/{mid}/voice',content=changed,headers=headers).status_code == 422
    assert seeded_client.get(f'/api/wechat/messages/{mid}/recognition',headers=headers).json()['voice']['text'] == '语音预算五千'
    assert seeded_client.put('/api/wechat/recognition-settings', json={'voice_enabled':False,'image_enabled':False,'expected':{'voice_enabled':True,'image_enabled':False}}, headers=headers).status_code == 200
    assert seeded_client.post(f'/api/wechat/messages/{mid}/transcriptions',headers=headers).status_code == 422
    assert seeded_client.get(f'/api/wechat/messages/{mid}/recognition',headers=headers).json()['voice']['text'] == '语音预算五千'
    assert transcription_calls == ['voice']
    key = {**headers, "Idempotency-Key": "same-analysis"}
    result = seeded_client.post(f'/api/wechat/conversations/{cid}/analyses', json={'message_ids': [mid]}, headers=key)
    retry = seeded_client.post(f'/api/wechat/conversations/{cid}/analyses', json={'message_ids': [mid]}, headers=key)
    assert retry.json() == result.json()
    assert result.status_code == 201, result.text
    first=result.json()
    assert first['summary'] == '语音预算五千' and first['evidence_ids'] == [mid]
    confirmed=seeded_client.post(f"/api/wechat/analyses/{first['id']}/confirm",json={'summary':'人工确认', 'expected_manual_summary':None},headers=headers)
    assert confirmed.status_code == 200
    conflict=seeded_client.post(f"/api/wechat/analyses/{first['id']}/confirm",json={'summary':'另一个修改', 'expected_manual_summary':None},headers=headers)
    assert conflict.status_code == 409
    again=seeded_client.post(f'/api/wechat/conversations/{cid}/analyses',json={'message_ids':[mid]},headers=headers)
    assert again.status_code == 201
    seeded_db.expire_all()
    assert seeded_db.get(WechatAnalysis, first['id']).manual_summary == '人工确认'
    assert seeded_db.scalar(select(WechatVoice).where(WechatVoice.message_id == mid)).transcript == '语音预算五千'


def test_long_analysis_covers_each_selected_message(seeded_client, seeded_db, headers, monkeypatch):
    import app.customers.wechat.analysis.analysis_router as ai
    import app.customers.wechat.media.media_router as media
    monkeypatch.setattr(ai, '_settings', lambda db: ('secret', 'test'))
    monkeypatch.setattr(media, '_settings', lambda db: ('secret', 'test'))
    sizes = []
    def analyze(key, model, rows, **_kwargs):
        sizes.append(len(rows))
        return {'summary': '第%d段' % len(sizes), 'evidence_ids': [rows[0]['id']]}
    monkeypatch.setattr(ai, 'analyze_messages', analyze)
    base={'account':'wx-long','conversation':'chat-long','name':'测试','kind':'PRIVATE'}
    messages=[{'server_id':str(i),'sent_at':100+i,'sender':'a','kind':'text','content':'内容'} for i in range(1, 502)]
    first=post_wechat_import(seeded_client,json={**base, 'messages':messages[:500]},headers=headers)
    assert first.status_code == 201
    second=post_wechat_import(seeded_client,json={**base, 'messages':messages[500:]},headers=headers)
    assert second.status_code == 201
    cid=first.json()['id']; seeded_db.expire_all()
    ids=list(seeded_db.scalars(select(WechatMessage.id).where(WechatMessage.conversation_id == cid).order_by(WechatMessage.id)))
    result=seeded_client.post(f'/api/wechat/conversations/{cid}/analyses',json={'message_ids':ids},headers=headers)
    assert result.status_code == 201, result.text
    assert sizes == [200, 200, 101]
    assert result.json()['message_ids'] == ids


def test_model_failure_persists_failed_analysis(seeded_client, seeded_db, headers, monkeypatch):
    import app.customers.wechat.analysis.analysis_router as ai
    import app.customers.wechat.media.media_router as media
    from app.customers.wechat.analysis.deepseek_client import AnalysisError
    monkeypatch.setattr(ai, '_settings', lambda db: ('secret', 'test'))
    monkeypatch.setattr(media, '_settings', lambda db: ('secret', 'test'))
    def fail(*args, **_kwargs): raise AnalysisError('调用失败')
    monkeypatch.setattr(ai, 'analyze_messages', fail)
    body={'account':'wx-failed','conversation':'c','name':'测试','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':123,'sender':'a','kind':'text','content':'x'}]}
    created=post_wechat_import(seeded_client,json=body,headers=headers)
    cid=created.json()['id']; seeded_db.expire_all()
    mid=seeded_db.scalar(select(WechatMessage.id).where(WechatMessage.conversation_id==cid))
    failed=seeded_client.post(f'/api/wechat/conversations/{cid}/analyses',json={'message_ids':[mid]},headers=headers)
    assert failed.status_code == 502
    seeded_db.expire_all()
    task=seeded_db.scalar(select(WechatAnalysis).where(WechatAnalysis.conversation_id==cid))
    assert task.status == 'FAILED' and task.summary == '' and task.message_ids == [mid]


def test_recognition_switches_and_image_processing(seeded_client, seeded_db, headers, monkeypatch):
    import base64
    import app.customers.wechat.media.media_router as media
    monkeypatch.setattr(media, '_settings', lambda db: ('secret', 'deepseek-flash'))
    called=[]
    monkeypatch.setattr(media, 'transcribe_wav', lambda *args: called.append('voice'))
    monkeypatch.setattr(media, 'recognize_image', lambda *args: called.append('image') or {'text':'这是游戏截图'})
    initial=seeded_client.get('/api/wechat/recognition-settings',headers=headers)
    assert initial.json() == {'voice_enabled':False,'image_enabled':False}
    body={'account':'wx-settings','conversation':'c','name':'测试','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':123,'sender':'a','kind':'voice','content':'[语音]'},{'server_id':'2','sent_at':124,'sender':'a','kind':'image','content':'[图片]'}]}
    cid=post_wechat_import(seeded_client,json=body,headers=headers).json()['id']
    seeded_db.expire_all(); msgs=seeded_db.scalars(select(WechatMessage).where(WechatMessage.conversation_id==cid).order_by(WechatMessage.sent_at)).all(); voice_id,image_id=[m.id for m in msgs]
    audio=io.BytesIO()
    with wave.open(audio, 'wb') as wav:
        wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(8000); wav.writeframes(b'\x00\x00'*8000)
    assert seeded_client.put(f'/api/wechat/messages/{voice_id}/voice',content=audio.getvalue(),headers=headers).status_code == 200
    assert seeded_client.post(f'/api/wechat/messages/{voice_id}/transcriptions',headers=headers).status_code == 422
    png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
    assert seeded_client.put(f'/api/wechat/messages/{image_id}/image',content=png,headers=headers).status_code == 200
    assert seeded_client.post(f'/api/wechat/messages/{image_id}/image-recognitions',headers=headers).status_code == 422
    assert called == []
    settings=seeded_client.put('/api/wechat/recognition-settings',json={'voice_enabled':False,'image_enabled':True,'expected':{'voice_enabled':False,'image_enabled':False}},headers=headers)
    assert settings.status_code == 200
    result=seeded_client.post(f'/api/wechat/messages/{image_id}/image-recognitions',headers=headers)
    assert result.status_code == 200 and result.json()['text']=='这是游戏截图'
    same=seeded_client.put(f'/api/wechat/messages/{image_id}/image',content=png,headers=headers)
    assert same.status_code==200 and same.json()['status']=='COMPLETE'
    assert seeded_client.put(f'/api/wechat/messages/{image_id}/image',content=png+b'changed',headers=headers).status_code==422
    assert seeded_client.get(f'/api/wechat/messages/{image_id}/recognition',headers=headers).json()['image']['text']=='这是游戏截图'
    assert called == ['image']
    settings=seeded_client.put('/api/wechat/recognition-settings',json={'voice_enabled':False,'image_enabled':False,'expected':{'voice_enabled':False,'image_enabled':True}},headers=headers)
    assert settings.status_code == 200
    assert seeded_client.post(f'/api/wechat/messages/{image_id}/image-recognitions',headers=headers).status_code == 422
    assert seeded_client.get(f'/api/wechat/messages/{image_id}/recognition',headers=headers).json()['image']['text']=='这是游戏截图'
    assert called == ['image']


def test_legacy_attachment_upload_is_discarded_without_persisting_original(seeded_client, seeded_db, headers):
    body={'account':'wx-attachment','conversation':'c','name':'测试','kind':'PRIVATE','messages':[
        {'server_id':str(i),'sent_at':123+i,'sender':'a','kind':kind,'content':'[媒体]'}
        for i, kind in enumerate(('file', 'video', 'image', 'voice'), 1)]}
    cid=post_wechat_import(seeded_client,json=body,headers=headers).json()['id']
    seeded_db.expire_all(); mids=seeded_db.scalars(select(WechatMessage.id).where(WechatMessage.conversation_id==cid)).all()
    for mid in mids:
        upload=seeded_client.put(f'/api/wechat/messages/{mid}/attachments', params={'filename':'订单.txt','identity_confirmed':True},content=b'hello',headers=headers)
        assert upload.status_code == 200 and upload.json() == {'stored': False}


def test_custom_role_revoked_read_cannot_access_recognition(seeded_client, seeded_db, headers):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.domain.users import CustomRole, User
    body={'account':'wx-role','conversation':'c','name':'测试','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':123,'sender':'a','kind':'file','content':'[文件]'}]}
    cid=post_wechat_import(seeded_client,json=body,headers=headers).json()['id']
    seeded_db.expire_all(); mid=seeded_db.scalar(select(WechatMessage.id).where(WechatMessage.conversation_id==cid))
    role=CustomRole(code='CUSTOM_WX_TEST',name='微信访问测试',permissions=['wechat.read','wechat.read.all'],is_active=True,is_deleted=False)
    user=User(username='wx_test_reader',display_name='微信测试',password_hash='x',role=role.code,owner_scope='SELF',pool_ids=[],team_ids=[],is_active=True)
    seeded_db.add_all([role,user]); seeded_db.commit()
    token=build_access_token(CurrentUser(id=user.id,username=user.username,display_name=user.display_name,roles=(role.code,)))
    auth={'Authorization':'Bearer '+token}
    assert seeded_client.get(f'/api/wechat/messages/{mid}/recognition',headers=auth).status_code == 200
    role.permissions=[]; seeded_db.commit()
    assert seeded_client.get(f'/api/wechat/messages/{mid}/recognition',headers=auth).status_code == 403


def test_owner_without_read_cannot_use_analysis_or_transcription_to_bypass_read_permission(seeded_client, seeded_db, headers, monkeypatch):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.domain.users import CustomRole, User
    import app.customers.wechat.analysis.analysis_router as analysis
    import app.customers.wechat.media.media_router as media
    called=[]
    monkeypatch.setattr(analysis, 'analyze_messages', lambda *a: called.append('analysis'))
    monkeypatch.setattr(media, 'transcribe_wav', lambda *a: called.append('voice'))
    monkeypatch.setattr(media, 'recognize_image', lambda *a: called.append('image'))
    role=CustomRole(code='CUSTOM_NO_READ',name='无微信查看',permissions=['wechat.read','wechat.manage','wechat.export'],is_active=True,is_deleted=False)
    user=User(username='wx_no_read',display_name='无查看',password_hash='x',role=role.code,owner_scope='SELF',pool_ids=[],team_ids=[],is_active=True)
    seeded_db.add_all([role,user]); seeded_db.commit()
    auth={'Authorization':'Bearer '+build_access_token(CurrentUser(id=user.id,username=user.username,display_name=user.display_name,roles=(role.code,)))}
    body={'account':'wx-private','conversation':'c','name':'测试','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':123,'sender':'a','kind':'voice','content':'[语音]'}, {'server_id':'2','sent_at':124,'sender':'a','kind':'image','content':'[图片]'}]}
    cid=post_wechat_import(seeded_client,json=body,headers=auth).json()['id']
    role.permissions=['wechat.export']; seeded_db.commit()
    seeded_db.expire_all(); mids=list(seeded_db.scalars(select(WechatMessage.id).where(WechatMessage.conversation_id==cid).order_by(WechatMessage.id)))
    assert seeded_client.post(f'/api/wechat/conversations/{cid}/analyses',json={'message_ids':[mids[0]]},headers=auth).status_code == 403
    assert seeded_client.post(f'/api/wechat/messages/{mids[0]}/transcriptions',headers=auth).status_code == 403
    assert seeded_client.post(f'/api/wechat/messages/{mids[1]}/image-recognitions',headers=auth).status_code == 403
    assert seeded_client.get(f'/api/wechat/messages/{mids[0]}/voice/download',headers=auth).status_code == 403
    assert seeded_client.get(f'/api/wechat/messages/{mids[1]}/image/download',headers=auth).status_code == 403
    # Even the conversation owner cannot invoke paid services or upload media
    # when the configurable write permission is removed from their role.
    role.permissions=['wechat.read', 'option-set.manage']; seeded_db.commit()
    assert seeded_client.get(f'/api/wechat/messages/{mids[0]}/recognition',headers=auth).status_code == 200
    assert seeded_client.post(f'/api/wechat/conversations/{cid}/analyses',json={'message_ids':[mids[0]]},headers=auth).status_code == 403
    assert seeded_client.post(f'/api/wechat/messages/{mids[0]}/transcriptions',headers=auth).status_code == 403
    assert seeded_client.post(f'/api/wechat/messages/{mids[1]}/image-recognitions',headers=auth).status_code == 403
    assert seeded_client.put(f'/api/wechat/messages/{mids[0]}/voice',content=b'voice',headers=auth).status_code == 403
    assert seeded_client.put(f'/api/wechat/messages/{mids[1]}/image',content=b'image',headers=auth).status_code == 403
    assert seeded_client.put(f'/api/wechat/messages/{mids[1]}/attachments',content=b'file',headers=auth).status_code == 403
    assert seeded_client.post('/api/wechat/batch-analyses',json={'conversation_ids':[cid]},headers={**auth,'Idempotency-Key':'no-manage'}).status_code == 403
    assert seeded_client.put('/api/wechat/recognition-settings',json={'voice_enabled':True,'image_enabled':False,'expected':{'voice_enabled':False,'image_enabled':False}},headers=auth).status_code == 403
    assert seeded_client.put('/api/wechat/analysis-settings',json={'auto_enabled':True,'expected_auto_enabled':False},headers=auth).status_code == 403
    assert called == []


def test_media_metadata_queries_do_not_load_binary_or_chat_body(seeded_client, seeded_db, headers):
    from sqlalchemy import event
    from app.domain.wechat_ai import WechatImage, WechatVoice
    body = {'account': 'metadata-only', 'conversation': 'chat', 'name': '合成客户', 'kind': 'PRIVATE', 'messages': [
        {'server_id': '1', 'sent_at': 100, 'sender': '客户', 'kind': 'voice', 'content': '合成语音正文'},
        {'server_id': '2', 'sent_at': 101, 'sender': '客户', 'kind': 'image', 'content': '合成图片正文'}]}
    imported = post_wechat_import(seeded_client, json=body, headers=headers)
    assert imported.status_code == 201
    voice_id, image_id = imported.json()['message_ids']['1'], imported.json()['message_ids']['2']
    data = b'x' * (2 * 1024 * 1024)
    seeded_db.add_all([
        WechatVoice(message_id=voice_id, audio_wav=data, status='COMPLETE', transcript='合成转写'),
        WechatImage(message_id=image_id, image_data=data, mime='image/png', status='COMPLETE', recognition_text='合成识别'),
    ])
    seeded_db.commit()
    statements = []
    def capture(_conn, _cursor, sql, _params, _context, _many):
        if sql.lstrip().upper().startswith('SELECT'): statements.append(sql.lower())
    engine = seeded_db.get_bind()
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        voice = seeded_client.get(f'/api/wechat/messages/{voice_id}/recognition', headers=headers)
        image = seeded_client.get(f'/api/wechat/messages/{image_id}/recognition', headers=headers)
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
    assert voice.status_code == image.status_code == 200
    assert voice.json()['voice'] == {'status': 'COMPLETE', 'text': '合成转写'}
    assert image.json()['image'] == {'status': 'COMPLETE', 'text': '合成识别'}
    assert not any('wechat_voices.audio_wav' in sql or 'wechat_images.image_data' in sql or 'wechat_messages.content' in sql for sql in statements)


def test_analysis_uses_recognized_text_without_loading_media_binary(seeded_client, seeded_db, headers, monkeypatch):
    from sqlalchemy import event
    import app.customers.wechat.analysis.analysis_router as single
    import app.customers.wechat.batch.batch_execution as batch
    from app.domain.wechat_ai import WechatImage, WechatVoice
    body = {'account': 'analysis-metadata', 'conversation': 'chat', 'name': '合成客户', 'kind': 'PRIVATE', 'messages': [
        {'server_id': '1', 'sent_at': 100, 'sender': '客户', 'kind': 'voice', 'content': '[语音]'},
        {'server_id': '2', 'sent_at': 101, 'sender': '客户', 'kind': 'image', 'content': '[图片]'}]}
    imported = post_wechat_import(seeded_client, json=body, headers=headers).json()
    cid, voice_id, image_id = imported['id'], imported['message_ids']['1'], imported['message_ids']['2']
    data = b'x' * (2 * 1024 * 1024)
    seeded_db.add_all([WechatVoice(message_id=voice_id, audio_wav=data, status='COMPLETE', transcript='合成转写'),
                       WechatImage(message_id=image_id, image_data=data, mime='image/png', status='COMPLETE', recognition_text='合成识别')])
    seeded_db.commit()
    calls = []
    def model(_key, _model, rows, **_kwargs):
        calls.append([row['content'] for row in rows])
        return {'summary': '合成结论', 'evidence_ids': [rows[0]['id']]}
    for module in (single, batch):
        monkeypatch.setattr(module, '_settings', lambda _db: ('synthetic', 'test'))
        monkeypatch.setattr(module, 'analyze_messages', model)
    statements = []
    def capture(_conn, _cursor, sql, _params, _context, _many):
        if sql.lstrip().upper().startswith('SELECT'): statements.append(sql.lower())
    engine = seeded_db.get_bind()
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        single_result = seeded_client.post(f'/api/wechat/conversations/{cid}/analyses', json={'message_ids': [voice_id, image_id]}, headers=headers)
        created = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [cid]}, headers={**headers, 'Idempotency-Key': 'media-projection'})
        assert created.status_code == 201
        batch_result = seeded_client.post(f"/api/wechat/batch-analyses/{created.json()['id']}/process", json={}, headers=headers)
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
    assert single_result.status_code == 201 and batch_result.status_code == 200
    assert calls == [['合成转写', '合成识别'], ['合成转写', '合成识别']]
    assert not any('wechat_voices.audio_wav' in sql or 'wechat_images.image_data' in sql for sql in statements)


def test_export_analysis_includes_manual_confirmation_and_enforces_permissions(seeded_client, seeded_db, headers, viewer_headers):
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    from app.domain.users import CustomRole, User
    from app.core.tokens import hash_password
    from app.domain.wechat_ai import WechatAnalysis
    body = {'account': 'wx-analysis-export', 'conversation': 'chat', 'name': '合成客户', 'kind': 'PRIVATE',
            'messages': [{'server_id': '1', 'sent_at': 100, 'sender': '客户', 'kind': 'text', 'content': '合成对话'}]}
    result = post_wechat_import(seeded_client, json=body, headers=headers).json()
    cid, mid = result['id'], result['message_ids']['1']
    seeded_db.add(WechatAnalysis(conversation_id=cid, summary='模型摘要', manual_summary='人工确认',
        evidence_ids=[mid], message_ids=[mid], lead_data={'business_types': ['COOP'], 'intention': 'HIGH'},
        status='COMPLETE', kind='BATCH_SUMMARY', created_by='test', updated_by='test'))
    seeded_db.add(CustomRole(code='CUSTOM_WX_READ_ONLY', name='仅微信查看', permissions=['wechat.read']))
    seeded_db.add(User(username='wx_analysis_read_only', display_name='只读', password_hash=hash_password('testing-password'),
                       role='CUSTOM_WX_READ_ONLY', owner_scope='SELF', is_active=True, must_change_password=False))
    seeded_db.commit()
    login = seeded_client.post('/api/auth/login', json={'username': 'wx_analysis_read_only', 'password': 'testing-password'})
    assert login.status_code == 200
    readonly = {'Authorization': 'Bearer ' + login.json()['access_token']}
    path = f'/api/wechat/conversations/{cid}/analyses/export'
    assert seeded_client.get(path, headers=readonly).status_code == 403
    assert seeded_client.get(path, headers=viewer_headers).status_code == 403
    grant_viewer_conversation_access(seeded_client, headers, export=True)
    response = seeded_client.get(path, headers=viewer_headers)
    assert response.status_code == 200 and 'attachment' in response.headers.get('content-disposition', '')
    item = response.json()['analyses'][0]
    assert (item['summary'], item['manual_summary'], item['evidence_ids'], item['message_ids']) == ('模型摘要', '人工确认', [mid], [mid])
    assert item['lead_data']['intention'] == 'HIGH' and item['kind'] == 'BATCH_SUMMARY'
    seeded_db.expire_all()
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == AuditAction.WECHAT_EXPORT.value,
        AuditLog.actor == 'viewer', AuditLog.entity_id == str(cid)).order_by(AuditLog.id.desc()))
    assert audit is not None
    assert '模型摘要' not in str(audit.after_json) and '人工确认' not in str(audit.after_json)


def test_acquisition_uses_public_terms_and_only_reviewed_suggestions(seeded_client, seeded_db, headers, monkeypatch):
    """实际分析请求只把释义与专项示例作为参考，不写进消息或证据。"""
    import json
    from app.customers.wechat.analysis import analysis_router
    from app.customers.wechat.analysis import deepseek
    from app.settings.field_definitions.games.game_types import list_game_types
    from app.settings.field_definitions.games.game_catalog import CatalogDraft, save_entry

    game = list_game_types(seeded_db)[0]
    save_entry(seeded_db, game.id, CatalogDraft(kind="term", name="全皮肤", aliases=["满图鉴"]), "admin")
    question = game.name + "满图鉴怎么卖"
    data = {"account": "wx-context", "conversation": "lead", "name": "测试", "kind": "PRIVATE",
            "messages": [{"server_id": "7", "sent_at": 123, "sender": "a", "kind": "text", "content": question}]}
    cid = post_wechat_import(seeded_client, json=data, headers=headers).json()["id"]
    mid = seeded_db.scalar(select(WechatMessage.id).where(WechatMessage.conversation_id == cid))
    path = "/api/ai-training/acquisition"
    sample = seeded_client.post(path, headers=headers, json={"feedback": "correct", "game_id": game.id,
        "input": question, "output": "错误意向", "correction": "先问区服", "request_id": "lead-feedback"}).json()
    monkeypatch.setattr(analysis_router, "_settings", lambda _: ("unused", "test"))
    prompts = []

    def simulate(req, opener):
        system, user = json.loads(req.data)["messages"]
        prompts.append(system["content"])
        assert "先问区服" not in user["content"] and "全皮肤" not in user["content"]
        return {"choices": [{"message": {"content": json.dumps({"summary": "询价", "evidence_ids": [mid]})}}]}

    monkeypatch.setattr(deepseek, "request_model", simulate)
    for version, status in enumerate((None, "withdrawn", "approved")):
        if status:
            response = seeded_client.post(f'{path}/{sample["id"]}/review', headers=headers,
                                          json={"version": version, "status": status})
            assert response.status_code == 200, response.text
        response = seeded_client.post(f"/api/wechat/conversations/{cid}/analyses",
                                      json={"message_ids": [mid]}, headers=headers)
        assert response.status_code == 201, response.text
        assert response.json()["evidence_ids"] == [mid]
        assert "全皮肤" in prompts[-1] and "错误意向" not in prompts[-1]
        assert ("先问区服" in prompts[-1]) == (status != "withdrawn")
