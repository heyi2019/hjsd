"""WECHAT-01 批量分析记录范围、进度和失败重试。"""
from wechat_test_support import grant_viewer_conversation_access, post_wechat_import
import pytest
from sqlalchemy import select
from app.domain.wechat import WechatMessage

pytestmark = pytest.mark.db


def test_batch_selection_matches_visible_filters_and_rechecks_ownership(seeded_client, seeded_db, headers, viewer_headers):
    from app.domain.wechat import WechatConversation

    owner = {"X-Dev-User": "employee"}
    path = "/api/wechat/conversations"
    selection = path + "/manageable-ids"

    def create(source, auth, text="采购%渠道", timestamp=123):
        payload = {"account": "wx", "conversation": source, "name": "采购客户", "kind": "PRIVATE",
                   "messages": [{"server_id": "msg", "sent_at": timestamp, "sender": "客户", "kind": "text", "content": text}]}
        result = post_wechat_import(seeded_client, json=payload, headers=auth)
        assert result.status_code == 201, result.text
        return result.json()["id"]

    own, other = create("own", owner), create("other", headers)
    create("outside", owner, timestamp=200)
    create("different", owner, "采购X渠道")
    params = {"keyword": "采购", "message_keyword": "采购%渠道", "last_message_from": 123, "last_message_to": 150,
              "kind": "PRIVATE", "linked": False, "followup_state": "UNRECORDED"}
    items = seeded_client.get(path, params=params, headers=owner).json()["items"]
    assert [row["id"] for row in items if row["can_manage"]] == [own]
    assert seeded_client.get(selection, params=params, headers=owner).json() == [own]
    assert seeded_client.get(selection, params=params, headers=headers).json() == [other, own]
    assert seeded_client.get(selection, params=params, headers=viewer_headers).status_code == 403
    assert seeded_client.get(selection, params={**params, "last_message_to": 1}, headers=owner).status_code == 422
    seeded_db.get(WechatConversation, own).owner_id = seeded_db.get(WechatConversation, other).owner_id
    seeded_db.commit()
    submitted = seeded_client.post("/api/wechat/batch-analyses", json={"conversation_ids": [own]},
                                   headers={**owner, "Idempotency-Key": "owner-changed"})
    assert submitted.status_code == 403


def test_batch_selection_limits_manageable_ids_without_truncating(seeded_client, seeded_db, headers):
    from app.domain.wechat import WechatConversation

    def conversation(source):
        return WechatConversation(owner_id=1, account="wx", source_id=source, name="测试", kind="PRIVATE",
                                  created_by="test", updated_by="test")

    seeded_db.add_all(conversation(str(index)) for index in range(1000))
    seeded_db.add_all([conversation("gh_ignored"), conversation("filehelper")])
    seeded_db.commit()
    path = "/api/wechat/conversations/manageable-ids"
    result = seeded_client.get(path, headers=headers)
    assert result.status_code == 200, result.text
    assert len(set(result.json())) == 1000
    seeded_db.add(conversation("overflow"))
    seeded_db.commit()
    overflow = seeded_client.get(path, headers=headers)
    assert overflow.status_code == 422 and "1000" in overflow.text


def test_manual_and_batch_analysis_send_conversation_and_sender_roles(seeded_client, seeded_db, headers, monkeypatch):
    import app.customers.wechat.analysis.analysis_router as manual
    import app.customers.wechat.batch.batch_execution as batch
    calls = []
    def analyze(_key, _model, rows, **_kwargs):
        calls.append(rows)
        return {'summary': '测试', 'evidence_ids': [rows[0]['id']]}
    for module in (manual, batch):
        monkeypatch.setattr(module, '_settings', lambda _db: ('secret', 'test'))
        monkeypatch.setattr(module, 'analyze_messages', analyze)
    body = {'account': 'wxid_self123_abcd', 'conversation': 'wxid_peer456', 'name': '客户', 'kind': 'PRIVATE',
            'messages': [{'server_id': '1', 'sent_at': 123, 'sender': 'wxid_self123', 'kind': 'text', 'content': '我提供服务'},
                         {'server_id': '2', 'sent_at': 124, 'sender': 'wxid_peer456', 'kind': 'text', 'content': '我想了解'}]}
    imported = post_wechat_import(seeded_client, json=body, headers=headers)
    assert imported.status_code == 201
    cid = imported.json()['id']
    ids = list(seeded_db.scalars(select(WechatMessage.id).where(WechatMessage.conversation_id == cid).order_by(WechatMessage.id)))
    assert seeded_client.post(f'/api/wechat/conversations/{cid}/analyses', json={'message_ids': ids}, headers=headers).status_code == 201
    task = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [cid]}, headers={**headers, 'Idempotency-Key': 'sender-context'})
    assert task.status_code == 201
    assert seeded_client.post(f"/api/wechat/batch-analyses/{task.json()['id']}/process", json={'retry_failed': False}, headers=headers).status_code == 200
    assert len(calls) == 2
    for rows in calls:
        assert [row['sender_role'] for row in rows] == ['SELF', 'COUNTERPARTY']
        assert {row['conversation_kind'] for row in rows} == {'PRIVATE'}


def test_automatic_snapshot_detects_recognition_changes_and_active_task(seeded_client, seeded_db, headers, monkeypatch):
    import app.customers.wechat.batch.batch_execution as ai
    from app.domain.wechat_ai import WechatVoice

    calls = []
    monkeypatch.setattr(ai, '_settings', lambda _db: ('secret', 'test'))
    monkeypatch.setattr(ai, 'analyze_messages', lambda key, model, rows, **kwargs: calls.append(rows) or {'summary': '片段', 'evidence_ids': [rows[0]['id']]})
    monkeypatch.setattr(ai, 'synthesize_analyses', lambda key, model, parts, **kwargs: {'summary': '整体', 'evidence_ids': parts[0]['evidence_ids']})
    body = {'account': 'wx-snapshot', 'conversation': 'voice', 'name': '语音客户', 'kind': 'PRIVATE',
            'messages': [{'server_id': '1', 'sent_at': 123, 'sender': '客户', 'kind': 'voice', 'content': '[语音]'}]}
    cid = post_wechat_import(seeded_client, json=body, headers=headers).json()['id']
    mid = seeded_db.scalar(select(WechatMessage.id).where(WechatMessage.conversation_id == cid))
    voice = WechatVoice(message_id=mid, audio_wav=b'audio', status='PENDING', transcript=None, created_by='test', updated_by='test')
    seeded_db.add(voice)
    seeded_db.commit()
    assert seeded_client.put('/api/wechat/analysis-settings', json={'auto_enabled': True, 'expected_auto_enabled': False}, headers=headers).status_code == 200
    auto_headers = {**headers, 'X-Wechat-Automatic': 'true'}
    def start(key):
        return seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [cid]}, headers={**auto_headers, 'Idempotency-Key': key})
    first = start('snapshot-first')
    assert first.status_code == 201
    first_id = first.json()['id']
    conflict = start('snapshot-conflict')
    assert conflict.status_code == 409
    assert conflict.json()['details']['task_id'] == first_id
    seeded_db.refresh(voice)
    voice.status, voice.transcript = 'COMPLETE', '预算五千'
    seeded_db.commit()
    stale = seeded_client.post(f'/api/wechat/batch-analyses/{first_id}/process', json={}, headers=auto_headers)
    assert stale.status_code == 200 and stale.json()['items'][0]['status'] == 'STALE'
    assert calls == []
    second = start('snapshot-second')
    assert second.status_code == 201
    second_id = second.json()['id']
    for _ in range(2):
        assert seeded_client.post(f'/api/wechat/batch-analyses/{second_id}/process', json={}, headers=auto_headers).status_code == 200
    assert calls[0][0]['content'] == '预算五千'
    assert start('snapshot-unchanged').json()['status'] == 'UP_TO_DATE'


@pytest.mark.parametrize("automatic", [False, True])
def test_batch_snapshot_rechecks_earlier_segments(seeded_client, seeded_db, headers, monkeypatch, automatic):
    import app.customers.wechat.batch.batch_execution as ai
    from app.domain.wechat_ai import WechatVoice, WechatAnalysis

    calls = []
    monkeypatch.setattr(ai, '_settings', lambda _db: ('secret', 'test'))
    monkeypatch.setattr(ai, 'analyze_messages', lambda key, model, rows, **kwargs: calls.append('part') or {'summary': '片段', 'evidence_ids': [rows[0]['id']]})
    monkeypatch.setattr(ai, 'synthesize_analyses', lambda *args, **kwargs: calls.append('summary') or {'summary': '整体', 'evidence_ids': []})
    messages = [{'server_id': str(i + 1), 'sent_at': 100 + i, 'sender': '客户',
                 'kind': 'voice' if i == 0 else 'text', 'content': '[语音]' if i == 0 else '咨询'} for i in range(201)]
    result = post_wechat_import(seeded_client, json={'account': 'wx-recheck', 'conversation': 'chat',
        'name': '客户', 'kind': 'PRIVATE', 'messages': messages}, headers=headers)
    assert result.status_code == 201
    cid = result.json()['id']
    mid = seeded_db.scalar(select(WechatMessage.id).where(WechatMessage.conversation_id == cid).order_by(WechatMessage.id).limit(1))
    voice = WechatVoice(message_id=mid, audio_wav=b'audio', status='PENDING', created_by='test', updated_by='test')
    seeded_db.add(voice); seeded_db.commit()
    if automatic:
        assert seeded_client.put('/api/wechat/analysis-settings', json={'auto_enabled': True, 'expected_auto_enabled': False}, headers=headers).status_code == 200
    auto_headers = {**headers, **({'X-Wechat-Automatic': 'true'} if automatic else {})}
    task = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [cid]},
        headers={**auto_headers, 'Idempotency-Key': 'recheck-earlier'}).json()['id']
    def process():
        return seeded_client.post(f'/api/wechat/batch-analyses/{task}/process', json={}, headers=auto_headers)
    assert process().json()['items'][0]['status'] == 'RUNNING'
    seeded_db.refresh(voice); voice.status, voice.transcript = 'COMPLETE', '新的预算'; seeded_db.commit()
    assert process().json()['items'][0]['status'] == 'SYNTHESIZING'
    assert process().json()['items'][0]['status'] == 'STALE'
    assert calls == ['part', 'part']
    assert seeded_db.scalar(select(WechatAnalysis.id).where(WechatAnalysis.conversation_id == cid, WechatAnalysis.kind == 'BATCH_SUMMARY')) is None


def test_automatic_batch_skips_only_unchanged_latest_complete_input(seeded_client, seeded_db, headers, monkeypatch):
    import app.customers.wechat.batch.batch_execution as ai
    from sqlalchemy import func
    from app.domain.wechat_ai import WechatBatchAnalysis

    calls = []
    config = {'model': 'model-a'}
    monkeypatch.setattr(ai, '_settings', lambda _db: ('secret', config['model']))
    monkeypatch.setattr(ai, 'analyze_messages', lambda key, model, rows, **kwargs: calls.append(('part', model)) or {'summary': '业务片段', 'evidence_ids': [rows[0]['id']]})
    monkeypatch.setattr(ai, 'synthesize_analyses', lambda key, model, parts, **kwargs: calls.append(('summary', model)) or {'summary': '整体结论', 'evidence_ids': parts[0]['evidence_ids']})
    source = {'account': 'wx-autodedup', 'conversation': 'chat', 'name': '自动防重', 'kind': 'PRIVATE',
              'messages': [{'server_id': '1', 'sent_at': 100, 'sender': '客户', 'kind': 'text', 'content': '想长期合作'}]}
    imported = post_wechat_import(seeded_client, json=source, headers=headers)
    assert imported.status_code == 201
    cid = imported.json()['id']
    assert seeded_client.put('/api/wechat/analysis-settings', json={'auto_enabled': True, 'expected_auto_enabled': False}, headers=headers).status_code == 200
    def start(key, automatic=True):
        return seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [cid]}, headers={**headers, 'Idempotency-Key': key, **({'X-Wechat-Automatic': 'true'} if automatic else {})})
    first = start('auto-first')
    assert first.status_code == 201, first.text
    first_id = first.json()['id']
    for _ in range(2):
        assert seeded_client.post(f'/api/wechat/batch-analyses/{first_id}/process', json={}, headers={**headers, 'X-Wechat-Automatic': 'true'}).status_code == 200
    assert calls == [('part', 'model-a'), ('summary', 'model-a')]
    count = seeded_db.scalar(select(func.count()).select_from(WechatBatchAnalysis))
    config['model'] = 'model-b'  # Configuration changes alone do not trigger automatic spending.
    unchanged = start('auto-unchanged')
    assert unchanged.status_code == 200 and unchanged.json() == {'id': None, 'status': 'UP_TO_DATE', 'items': []}
    assert start('auto-unchanged').json() == unchanged.json()
    assert seeded_db.scalar(select(func.count()).select_from(WechatBatchAnalysis)) == count
    assert calls == [('part', 'model-a'), ('summary', 'model-a')]
    # Explicit manual reanalysis remains available, but its newer result must not be
    # silently equated to an older task's fingerprint on the next automatic run.
    manual = start('manual-newer', automatic=False)
    assert manual.status_code == 201
    for _ in range(2):
        assert seeded_client.post(f"/api/wechat/batch-analyses/{manual.json()['id']}/process", json={}, headers=headers).status_code == 200
    next_auto = start('auto-after-manual')
    assert next_auto.status_code == 201 and next_auto.json()['status'] == 'RUNNING'


def test_latest_whole_conversation_analysis_can_be_filtered_without_promoting_segments(seeded_client, headers, monkeypatch):
    import app.customers.wechat.batch.batch_execution as ai

    monkeypatch.setattr(ai, '_settings', lambda db: ('secret', 'test'))
    monkeypatch.setattr(ai, 'analyze_messages', lambda key, model, rows, **_kwargs: {'summary': '片段', 'evidence_ids': [rows[0]['id']]})
    lead = {'business_types': ['BUY'], 'intention': 'HIGH', 'demand': '预算五千', 'follow_up': '确认区服'}
    monkeypatch.setattr(ai, 'synthesize_analyses', lambda key, model, parts, **_kwargs: {'summary': '整体需求', 'evidence_ids': parts[0]['evidence_ids'], 'lead_data': lead})
    config = {'auto_enabled': False, 'expected_auto_enabled': False, 'registration_mode': 'HIGH', 'expected_registration_mode': 'OFF'}
    assert seeded_client.put('/api/wechat/analysis-settings', json=config, headers=headers).status_code == 200
    def create(name):
        source = 'wxid_filter1' if name == '已分析' else 'wxid_filter2'
        body = {'account': 'wx-filter', 'conversation': source, 'name': name, 'kind': 'PRIVATE',
                'messages': [{'server_id': '1', 'sent_at': 123, 'sender': source, 'kind': 'text', 'content': '预算五千'}]}
        result = post_wechat_import(seeded_client, json=body, headers=headers)
        assert result.status_code == 201
        assert not result.json()['customer_ids']
        return result.json()['id']
    analyzed, pending = create('已分析'), create('待分析')
    seeded_client.put('/api/wechat/analysis-settings', json={'auto_enabled': True, 'expected_auto_enabled': False}, headers=headers)
    task = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [analyzed]}, headers={**headers, 'Idempotency-Key': 'filter-test'}).json()['id']
    # A partial segment must never qualify as a whole-conversation lead.
    assert seeded_client.post(f'/api/wechat/batch-analyses/{task}/process', json={}, headers=headers).status_code == 200
    segment_only = seeded_client.get('/api/wechat/conversations', params={'intention': 'HIGH'}, headers=headers)
    assert segment_only.json()['items'] == []
    assert seeded_client.post(f'/api/wechat/batch-analyses/{task}/process', json={}, headers=headers).status_code == 200
    result = seeded_client.get('/api/wechat/conversations', params={'intention': 'HIGH', 'business_type': 'BUY'}, headers=headers)
    assert result.status_code == 200, result.text
    assert [x['id'] for x in result.json()['items']] == [analyzed]
    assert len(result.json()['items'][0]['customer_ids']) == 1
    assert result.json()['items'][0]['latest_analysis']['intention'] == 'HIGH'
    assert result.json()['items'][0]['latest_analysis']['demand'] == '预算五千'
    all_items = seeded_client.get('/api/wechat/conversations', headers=headers).json()['items']
    assert next(x for x in all_items if x['id'] == pending)['latest_analysis'] is None
    assert seeded_client.get('/api/wechat/conversations', params={'intention': 'LOW'}, headers=headers).json()['items'] == []


def test_latest_completed_whole_result_wins_and_legacy_is_unknown(seeded_client, seeded_db, headers):
    from app.domain.wechat_ai import WechatAnalysis
    def create(name):
        result = post_wechat_import(seeded_client, json={'account': 'wx-latest', 'conversation': name, 'name': name, 'kind': 'GROUP', 'messages': []}, headers=headers)
        assert result.status_code == 201
        return result.json()['id']
    current, legacy, unseen = create('当前'), create('旧结果'), create('尚未分析')
    def add(cid, kind, status, lead):
        seeded_db.add(WechatAnalysis(conversation_id=cid, summary='结果', evidence_ids=[1], message_ids=[1], kind=kind, status=status, lead_data=lead, created_by='test', updated_by='test'))
        seeded_db.flush()
    add(current, 'BATCH_SUMMARY', 'COMPLETE', {'business_types': ['BUY'], 'intention': 'HIGH', 'demand': None, 'follow_up': None})
    add(current, 'BATCH_SUMMARY', 'COMPLETE', {'business_types': ['SELL'], 'intention': 'MEDIUM', 'demand': None, 'follow_up': None})
    add(current, 'BATCH_SEGMENT', 'COMPLETE', {'business_types': ['BUY'], 'intention': 'HIGH', 'demand': None, 'follow_up': None})
    add(current, 'BATCH_SUMMARY', 'FAILED', None)
    add(legacy, 'BATCH_SUMMARY', 'COMPLETE', None)
    seeded_db.commit()
    high = seeded_client.get('/api/wechat/conversations', params={'intention': 'HIGH'}, headers=headers)
    assert high.status_code == 200 and high.json()['total'] == 0
    sell = seeded_client.get('/api/wechat/conversations', params={'business_type': 'SELL', 'limit': 1}, headers=headers)
    assert sell.status_code == 200 and sell.json()['total'] == 1 and sell.json()['items'][0]['id'] == current
    assert sell.json()['items'][0]['latest_analysis']['intention'] == 'MEDIUM'
    selected = seeded_client.get('/api/wechat/conversations/manageable-ids',
                                 params={'business_type': 'SELL', 'intention': 'MEDIUM'}, headers=headers)
    assert selected.json() == [current]
    unknown = seeded_client.get('/api/wechat/conversations', params={'intention': 'UNKNOWN'}, headers=headers)
    assert unknown.status_code == 200 and [x['id'] for x in unknown.json()['items']] == [legacy]
    assert next(x for x in seeded_client.get('/api/wechat/conversations', headers=headers).json()['items'] if x['id'] == unseen)['latest_analysis'] is None
    assert seeded_client.get('/api/wechat/conversations', params={'intention': 'GUESS'}, headers=headers).status_code == 422


def test_analysis_marks_uncovered_messages_without_hiding_previous_intention(seeded_client, seeded_db, headers, viewer_headers):
    from app.domain.wechat_ai import WechatAnalysis
    lead = {'business_types': ['BUY'], 'intention': 'HIGH', 'demand': '预算五千', 'follow_up': None}
    def create(name):
        body = {'account': 'wx-coverage', 'conversation': name, 'name': name, 'kind': 'PRIVATE',
                'messages': [{'server_id': 'first', 'sent_at': 200, 'sender': '客户', 'kind': 'text', 'content': '预算五千'}]}
        response = post_wechat_import(seeded_client, json=body, headers=headers)
        assert response.status_code == 201
        value = response.json()
        return body, value['id'], value['message_ids']['first']
    body, stale, stale_message = create('有新消息')
    _, fresh, fresh_message = create('分析完整')
    _, pending, _ = create('没有分析')
    _, malformed, malformed_message = create('覆盖数据损坏')
    gap_body = {'account': 'wx-coverage', 'conversation': '覆盖缺口', 'name': '覆盖缺口', 'kind': 'PRIVATE', 'messages': [
        {'server_id': 'old', 'sent_at': 50, 'sender': '客户', 'kind': 'text', 'content': '历史内容'},
        {'server_id': 'new', 'sent_at': 300, 'sender': '客户', 'kind': 'text', 'content': '预算五千'},
    ]}
    gap_result = post_wechat_import(seeded_client, json=gap_body, headers=headers)
    assert gap_result.status_code == 201
    gap, gap_message = gap_result.json()['id'], gap_result.json()['message_ids']['new']
    assert gap_result.json()['message_ids']['old'] < gap_message
    for cid, message in [(stale, stale_message), (fresh, fresh_message), (gap, gap_message)]:
        seeded_db.add(WechatAnalysis(conversation_id=cid, summary='买号意向', evidence_ids=[message], message_ids=[message],
                                    kind='BATCH_SUMMARY', status='COMPLETE', lead_data=lead, created_by='test', updated_by='test'))
    # An invalid legacy JSON null is unknown coverage, not a reason to hide new messages.
    seeded_db.add(WechatAnalysis(conversation_id=malformed, summary='历史结果', evidence_ids=[malformed_message], message_ids=None,
                                kind='BATCH_SUMMARY', status='COMPLETE', lead_data=lead, created_by='test', updated_by='test'))
    seeded_db.commit()
    grant_viewer_conversation_access(seeded_client, headers)
    initial = seeded_client.get('/api/wechat/conversations', headers=viewer_headers)
    assert initial.status_code == 200
    initial_by_id = {item['id']: item for item in initial.json()['items']}
    assert initial_by_id[stale]['latest_analysis']['has_new_messages'] is False
    assert initial_by_id[fresh]['latest_analysis']['has_new_messages'] is False
    assert initial_by_id[gap]['latest_analysis']['has_new_messages'] is True
    assert initial_by_id[malformed]['latest_analysis']['has_new_messages'] is True
    assert initial_by_id[malformed]['latest_analysis']['message_count'] == 0
    assert initial_by_id[pending]['latest_analysis'] is None
    # Backfilled older timestamp is still uncovered even though it is not the newest by time.
    extra = {**body, 'messages': [{'server_id': 'late', 'sent_at': 100, 'sender': '客户', 'kind': 'text', 'content': '补充需求'}]}
    assert post_wechat_import(seeded_client, json=extra, headers=headers).status_code == 201
    filtered = seeded_client.get('/api/wechat/conversations', params={'intention': 'HIGH', 'business_type': 'BUY'}, headers=viewer_headers)
    assert filtered.status_code == 200
    by_id = {item['id']: item for item in filtered.json()['items']}
    assert set(by_id) == {stale, fresh, gap, malformed}
    assert by_id[stale]['latest_analysis']['has_new_messages'] is True
    assert by_id[stale]['latest_analysis']['summary'] == '买号意向'
    assert by_id[fresh]['latest_analysis']['has_new_messages'] is False
    assert by_id[gap]['latest_analysis']['has_new_messages'] is True

    # Expanding the page must not perform one database query per conversation.
    from sqlalchemy import event
    engine = seeded_db.get_bind()
    statements = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().upper().startswith('SELECT'):
            statements.append(statement)
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        counts = []
        for limit in (1, 20):
            statements.clear()
            response = seeded_client.get('/api/wechat/conversations', params={'limit': limit}, headers=viewer_headers)
            assert response.status_code == 200
            counts.append(len(statements))
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
    assert counts[0] > 0 and counts[0] == counts[1]


def test_batch_analyses_snapshots_and_resumes_after_failure(seeded_client, seeded_db, headers, monkeypatch):
    import app.customers.wechat.batch.batch_execution as ai
    from app.customers.wechat.analysis.deepseek_client import AnalysisError
    monkeypatch.setattr(ai, '_settings', lambda db: ('secret','test'))
    calls=[]
    def model(key, model_name, rows, **_kwargs):
        calls.append([x['id'] for x in rows])
        if len(calls)==2: raise AnalysisError('temporary')
        return {'summary':'已分析','evidence_ids':[rows[0]['id']]}
    monkeypatch.setattr(ai, 'analyze_messages', model)
    synth_calls=[]
    def synth(key, model_name, parts, **_kwargs):
        synth_calls.append(parts)
        if len(synth_calls)==1: raise AnalysisError('synthesis failed')
        return {'summary':'最终结论','evidence_ids':[parts[-1]['evidence_ids'][0]]}
    monkeypatch.setattr(ai, 'synthesize_analyses', synth)
    base={'account':'wx-batch','conversation':'group','name':'测试','kind':'GROUP'}
    messages=[{'server_id':str(i),'sent_at':100+i,'sender':'a','kind':'text','content':'x'} for i in range(1,302)]
    created=post_wechat_import(seeded_client,json={**base,'messages':messages},headers=headers); assert created.status_code==201
    cid=created.json()['id']
    settings=seeded_client.put('/api/wechat/analysis-settings',json={'auto_enabled':True,'expected_auto_enabled':False},headers=headers); assert settings.status_code==200
    batch=seeded_client.post('/api/wechat/batch-analyses',json={'conversation_ids':[cid]},headers={**headers,'Idempotency-Key':'batch-test'}); assert batch.status_code==201
    bid=batch.json()['id']
    replay=seeded_client.post('/api/wechat/batch-analyses',json={'conversation_ids':[cid]},headers={**headers,'Idempotency-Key':'batch-test'}); assert replay.status_code==201 and replay.json()['id']==bid
    conflict=seeded_client.post('/api/wechat/batch-analyses',json={'conversation_ids':[cid,99999]},headers={**headers,'Idempotency-Key':'batch-test'}); assert conflict.status_code in (404,409)
    post_wechat_import(seeded_client,json={**base,'messages':[{'server_id':'9999','sent_at':9999,'sender':'b','kind':'text','content':'new'}]},headers=headers)
    one=seeded_client.post(f'/api/wechat/batch-analyses/{bid}/process',json={},headers=headers); assert one.status_code==200
    assert one.json()['items'][0]['processed'] == 200 and one.json()['items'][0]['total'] == 301
    off=seeded_client.put('/api/wechat/analysis-settings',json={'auto_enabled':False,'expected_auto_enabled':True},headers=headers); assert off.status_code==200
    stopped=seeded_client.post(f'/api/wechat/batch-analyses/{bid}/process',json={},headers={**headers, 'X-Wechat-Automatic': 'true'}); assert stopped.status_code==422 and len(calls)==1
    on=seeded_client.put('/api/wechat/analysis-settings',json={'auto_enabled':True,'expected_auto_enabled':False},headers=headers); assert on.status_code==200
    failed=seeded_client.post(f'/api/wechat/batch-analyses/{bid}/process',json={},headers=headers); assert failed.status_code==502
    assert failed.json()['details']['status'] == 'FAILED'
    state=seeded_client.get(f'/api/wechat/batch-analyses/{bid}',headers=headers).json()
    assert state['items'][0]['processed']==200 and state['items'][0]['status']=='FAILED'
    retry=seeded_client.post(f'/api/wechat/batch-analyses/{bid}/process',json={'retry_failed':True},headers=headers); assert retry.status_code==200
    assert retry.json()['status']=='RUNNING' and retry.json()['items'][0]['status']=='SYNTHESIZING' and retry.json()['items'][0]['processed']==301
    final=seeded_client.post(f'/api/wechat/batch-analyses/{bid}/process',json={},headers=headers)
    assert final.status_code==502
    state=seeded_client.get(f'/api/wechat/batch-analyses/{bid}',headers=headers).json()
    assert state['status']=='PARTIAL' and state['items'][0]['processed']==301
    final=seeded_client.post(f'/api/wechat/batch-analyses/{bid}/process',json={'retry_failed':True},headers=headers)
    assert final.status_code==200 and final.json()['status']=='COMPLETE'
    assert len(synth_calls)==2 and len(synth_calls[0])==2
    assert len(calls[0])==200 and len(calls[2])==101 and set(calls[0]).isdisjoint(calls[2])


def test_batch_analyses_disabled_cannot_call_model(seeded_client, headers, monkeypatch):
    import app.customers.wechat.batch.batch_execution as ai
    called=[]
    monkeypatch.setattr(ai, 'analyze_messages', lambda *a: called.append(True))
    body={'account':'wx-batchoff','conversation':'c','name':'测试','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':123,'sender':'a','kind':'text','content':'x'}]}
    cid=post_wechat_import(seeded_client,json=body,headers=headers).json()['id']
    result=seeded_client.post('/api/wechat/batch-analyses',json={'conversation_ids':[cid]},headers={**headers,'Idempotency-Key':'disabled-key', 'X-Wechat-Automatic':'true'})
    assert result.status_code==422 and called==[]


def test_manual_batch_can_start_and_continue_when_automatic_analysis_is_off(seeded_client, headers, monkeypatch):
    import app.customers.wechat.batch.batch_execution as ai
    monkeypatch.setattr(ai, '_settings', lambda db: ('secret', 'test'))
    monkeypatch.setattr(ai, 'analyze_messages', lambda _key, _model, rows, **_kwargs: {'summary':'已分析', 'evidence_ids':[rows[0]['id']]})
    monkeypatch.setattr(ai, 'synthesize_analyses', lambda _key, _model, parts, **_kwargs: {'summary':'最终结论', 'evidence_ids':parts[0]['evidence_ids']})
    body={'account':'wx-manual','conversation':'c','name':'测试','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':123,'sender':'a','kind':'text','content':'预算五千'}]}
    cid=post_wechat_import(seeded_client,json=body,headers=headers).json()['id']
    created=seeded_client.post('/api/wechat/batch-analyses',json={'conversation_ids':[cid]},headers={**headers,'Idempotency-Key':'manual-off'})
    assert created.status_code==201
    bid=created.json()['id']
    auto=seeded_client.post(f'/api/wechat/batch-analyses/{bid}/process',json={},headers={**headers,'X-Wechat-Automatic':'true'})
    assert auto.status_code==422
    progress=seeded_client.get(f'/api/wechat/batch-analyses/{bid}',headers=headers).json()
    assert progress['items'][0]['processed']==0
    first=seeded_client.post(f'/api/wechat/batch-analyses/{bid}/process',json={},headers=headers)
    assert first.status_code==200 and first.json()['items'][0]['processed']==1
    final=seeded_client.post(f'/api/wechat/batch-analyses/{bid}/process',json={},headers=headers)
    assert final.status_code==200 and final.json()['status']=='COMPLETE'


def test_create_rejects_missing_key_and_same_key_different_valid_body(seeded_client, headers):
    first={'account':'wx-idem','conversation':'a','name':'甲','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':123,'sender':'a','kind':'text','content':'a'}]}
    second={**first,'conversation':'b'}
    aid=post_wechat_import(seeded_client,json=first,headers=headers).json()['id']
    bid=post_wechat_import(seeded_client,json=second,headers=headers).json()['id']
    seeded_client.put('/api/wechat/analysis-settings',json={'auto_enabled':True,'expected_auto_enabled':False},headers=headers)
    assert seeded_client.post('/api/wechat/batch-analyses',json={'conversation_ids':[aid]},headers=headers).status_code==422
    h={**headers,'Idempotency-Key':'same-key'}
    assert seeded_client.post('/api/wechat/batch-analyses',json={'conversation_ids':[aid]},headers=h).status_code==201
    result=seeded_client.post('/api/wechat/batch-analyses',json={'conversation_ids':[bid]},headers=h)
    assert result.status_code==409 and result.json()['code']=='IDEMPOTENCY_KEY_CONFLICT'


@pytest.mark.parametrize('automatic,unique_keys', [(False, False), (True, True)])
def test_concurrent_create_inserts_exactly_one_task(v1_engine, automatic, unique_keys):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from uuid import uuid4
    from sqlalchemy import func, text
    from sqlalchemy.orm import sessionmaker
    from app.core.security import DEV_USERS
    from app.core.errors import Conflict
    from app.customers.wechat.batch.batch_router import BatchCreate, create_batch
    from app.domain.base import Base
    from app.domain.foundation import IdempotencyRecord, AuditLog
    from app.domain.users import Team
    from app.domain.options import OptionSet
    from app.domain.wechat import WechatConversation, WechatMessage
    from app.domain.wechat_ai import WechatAnalysis, WechatBatchAnalysis, WechatBatchAnalysisItem, WechatVoice, WechatImage
    schema='wx_race_'+uuid4().hex[:12]
    with v1_engine.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    isolated=v1_engine.execution_options(schema_translate_map={None:schema})
    tables=[Team.__table__,OptionSet.__table__,WechatConversation.__table__,WechatMessage.__table__,WechatAnalysis.__table__,WechatVoice.__table__,WechatImage.__table__,WechatBatchAnalysis.__table__,WechatBatchAnalysisItem.__table__,IdempotencyRecord.__table__,AuditLog.__table__]
    try:
        Base.metadata.create_all(bind=isolated,tables=tables)
        factory=sessionmaker(bind=isolated,autoflush=False)
        with factory.begin() as db:
            db.add(OptionSet(code='WECHAT_BATCH_ANALYSIS_SETTINGS',label='设置',group='SYSTEM',options=[{'auto_enabled':True}],created_by='test',updated_by='test'))
            conversation=WechatConversation(owner_id=1,account='wx',source_id='chat',name='测试',kind='PRIVATE',created_by='test',updated_by='test')
            db.add(conversation); db.flush(); cid=conversation.id
            db.add(WechatMessage(conversation_id=cid,source_id='1',sent_at=123,sender='a',kind='text',content='x'))
        barrier=Barrier(2)
        def work(index):
            try:
                with factory.begin() as db:
                    barrier.wait(timeout=10)
                    key = f'concurrent-key-{index}' if unique_keys else 'concurrent-key'
                    return ('created', create_batch(BatchCreate(conversation_ids=[cid]),db,DEV_USERS['admin'],key,automatic=automatic)['id'])
            except Conflict as exc:
                return ('conflict', exc.details['task_id'])
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(work,range(2)))
        assert results[0][1] == results[1][1]
        assert sorted(status for status, _ in results) == (['conflict', 'created'] if unique_keys else ['created', 'created'])
        with factory() as db:
            assert db.scalar(select(func.count()).select_from(WechatBatchAnalysis)) == 1
            assert db.scalar(select(func.count()).select_from(WechatBatchAnalysisItem)) == 1
            assert db.scalar(select(func.count()).select_from(IdempotencyRecord)) == 1
    finally:
        with v1_engine.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))


def test_analysis_list_flags_recognition_completed_after_summary(seeded_client, seeded_db, headers):
    from datetime import datetime, timedelta
    from app.domain.wechat_ai import WechatAnalysis, WechatImage, WechatVoice

    at = datetime(2026, 1, 1, 12, 0, 0)
    def add_case(name, kind, delta, status='COMPLETE'):
        body = {'account': 'wx-media-freshness', 'conversation': name, 'name': name, 'kind': 'PRIVATE',
                'messages': [{'server_id': '1', 'sent_at': 123, 'sender': '客户', 'kind': kind, 'content': '[媒体]'}]}
        result = post_wechat_import(seeded_client, json=body, headers=headers).json()
        cid, mid = result['id'], result['message_ids']['1']
        seeded_db.add(WechatAnalysis(conversation_id=cid, summary='旧结论', evidence_ids=[mid], message_ids=[mid],
                                    kind='BATCH_SUMMARY', status='COMPLETE', created_at=at, updated_at=at))
        common = {'message_id': mid, 'status': status, 'created_at': at + timedelta(seconds=delta), 'updated_at': at + timedelta(seconds=delta)}
        if kind == 'voice': seeded_db.add(WechatVoice(**common, audio_wav=b'audio', transcript='预算五千' if status == 'COMPLETE' else None))
        else: seeded_db.add(WechatImage(**common, image_data=b'image', mime='image/png', recognition_text='截图内容' if status == 'COMPLETE' else None))
        return cid
    voice = add_case('语音更新', 'voice', 1)
    image = add_case('图片同秒', 'image', 0)
    earlier = add_case('识别在分析前', 'image', -1)
    pending = add_case('未识别', 'voice', 1, 'PENDING')
    seeded_db.commit()
    response = seeded_client.get('/api/wechat/conversations', headers=headers)
    assert response.status_code == 200
    found = {item['id']: item['latest_analysis'] for item in response.json()['items']}
    assert found[voice]['has_updated_recognition'] is True
    assert found[image]['has_updated_recognition'] is True
    assert found[earlier]['has_updated_recognition'] is False
    assert found[pending]['has_updated_recognition'] is False


def test_batch_summary_reads_segment_times_in_one_query_and_orders_by_message_time(
    seeded_client, seeded_db, headers, monkeypatch,
):
    from sqlalchemy import event
    import app.customers.wechat.batch.batch_execution as batch
    from app.domain.wechat import WechatConversation

    conversation = WechatConversation(owner_id=1, account='wx-segments', source_id='chat', name='测试', kind='GROUP')
    seeded_db.add(conversation)
    seeded_db.flush()
    # 每两条恰好 50000 字，导入顺序与发送时间相反。
    for index, sent_at in enumerate((301, 300, 201, 200, 101, 100)):
        seeded_db.add(WechatMessage(conversation_id=conversation.id, source_id=str(index), sent_at=sent_at,
                                    sender='客户', kind='text', content='文' * 25000))
    seeded_db.commit()
    parts_seen = []

    def synthesize(_key, _model, parts, **_kwargs):
        parts_seen.extend(parts)
        return {'summary': '汇总', 'evidence_ids': parts[0]['evidence_ids']}

    monkeypatch.setattr(batch, '_settings', lambda db: ('secret', 'test'))
    monkeypatch.setattr(batch, 'analyze_messages', lambda key, model, rows, **kwargs: {
        'summary': str(rows[0]['sent_at']), 'evidence_ids': [rows[0]['id']],
    })
    monkeypatch.setattr(batch, 'synthesize_analyses', synthesize)
    task = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [conversation.id]},
                              headers={**headers, 'Idempotency-Key': 'segment-order'})
    assert task.status_code == 201, task.text
    path = f"/api/wechat/batch-analyses/{task.json()['id']}/process"
    for count in (2, 4, 6):
        response = seeded_client.post(path, json={}, headers=headers)
        assert response.json()['items'][0]['processed'] == count

    reads = []

    def capture(_conn, _cursor, sql, _params, _context, _many):
        if 'from wechat_messages' in sql.lower():
            reads.append(sql)

    engine = seeded_db.get_bind()
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        result = seeded_client.post(path, json={}, headers=headers)
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
    assert result.json()['status'] == 'COMPLETE'
    assert [(part['summary'], part['start_time'], part['end_time']) for part in parts_seen] == [
        ('101', 100, 101), ('201', 200, 201), ('301', 300, 301),
    ]
    # 模型前后各校验一次快照，所有分段至多再查一次时间。
    assert 1 <= len(reads) <= 3


def test_batch_creation_queries_do_not_grow_per_conversation(seeded_client, seeded_db, headers):
    from sqlalchemy import event
    from app.domain.wechat import WechatConversation, WechatMessage
    conversations = []
    for index in range(12):
        row = WechatConversation(owner_id=1, account='batch-performance', source_id=f'chat-{index}',
                                 name=f'客户{index}', kind='PRIVATE', created_by='test', updated_by='test')
        seeded_db.add(row); seeded_db.flush()
        seeded_db.add(WechatMessage(conversation_id=row.id, source_id='1', sent_at=100 + index,
                                    sender='客户', kind='text', content='合成业务消息'))
        conversations.append(row.id)
    seeded_db.commit()
    assert seeded_client.put('/api/wechat/analysis-settings', json={'auto_enabled': True, 'expected_auto_enabled': False}, headers=headers).status_code == 200
    statements = []
    def capture(_conn, _cursor, sql, _params, _context, _many):
        if sql.lstrip().upper().startswith('SELECT'): statements.append(sql)
    engine = seeded_db.get_bind()
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        counts = []
        for index, ids in enumerate((conversations[:1], conversations[1:11])):
            statements.clear()
            response = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': ids},
                headers={**headers, 'X-Wechat-Automatic': 'true', 'Idempotency-Key': f'perf-{index}'})
            assert response.status_code == 201, response.text
            assert {item['conversation_id'] for item in response.json()['items']} == set(ids)
            assert all(item['total'] == 1 and item['status'] == 'PENDING' for item in response.json()['items'])
            counts.append(len(statements))
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
    assert counts[0] == counts[1]


def test_batch_creation_rejects_mixed_owners_without_creating_task(seeded_client, seeded_db):
    from sqlalchemy import func
    from app.domain.wechat_ai import WechatBatchAnalysis
    ids = []
    for user in ('operator', 'employee'):
        response = post_wechat_import(seeded_client, headers={'X-Dev-User': user}, json={
            'account': 'wx-owned', 'conversation': f'chat-{user}', 'name': user, 'kind': 'PRIVATE',
            'messages': [{'server_id': '1', 'sent_at': 100, 'sender': '客户', 'kind': 'text', 'content': '合成'}]})
        assert response.status_code == 201, response.text
        ids.append(response.json()['id'])
    before = seeded_db.scalar(select(func.count()).select_from(WechatBatchAnalysis))
    auth = {'X-Dev-User': 'operator', 'Idempotency-Key': 'mixed-owner'}
    rejected = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': ids}, headers=auth)
    assert rejected.status_code == 403
    assert seeded_db.scalar(select(func.count()).select_from(WechatBatchAnalysis)) == before
    missing = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [ids[0], 9999999]},
                                 headers={**auth, 'Idempotency-Key': 'missing-conversation'})
    assert missing.status_code == 404
    assert seeded_db.scalar(select(func.count()).select_from(WechatBatchAnalysis)) == before


def test_unfinished_batch_list_pages_past_recent_completed_tasks(seeded_client, seeded_db, headers):
    from app.domain.wechat import WechatConversation
    from app.domain.wechat_ai import WechatBatchAnalysis, WechatBatchAnalysisItem
    conversation = WechatConversation(owner_id=1, account='wx-batch-pages', source_id='chat', name='合成客户', kind='PRIVATE')
    seeded_db.add(conversation); seeded_db.flush()
    unfinished_ids = []
    for index in range(103):
        task = WechatBatchAnalysis(owner_id=1, created_by='test', updated_by='test')
        seeded_db.add(task); seeded_db.flush()
        status = 'FAILED' if index < 3 else 'COMPLETE'
        seeded_db.add(WechatBatchAnalysisItem(batch_id=task.id, conversation_id=conversation.id,
            max_message_id=1, cursor=0, total=1, processed=0, part_ids=[], status=status))
        if status == 'FAILED': unfinished_ids.append(task.id)
    seeded_db.commit()
    first = seeded_client.get('/api/wechat/batch-analyses', params={'unfinished': 'true', 'limit': 2}, headers=headers)
    assert first.status_code == 200
    data = first.json()
    assert [item['id'] for item in data['items']] == list(reversed(unfinished_ids))[:2]
    assert data['next_before_id'] == unfinished_ids[-2]
    second = seeded_client.get('/api/wechat/batch-analyses', params={'unfinished': 'true', 'limit': 2, 'before_id': data['next_before_id']}, headers=headers)
    assert [item['id'] for item in second.json()['items']] == [unfinished_ids[0]]
    assert second.json()['next_before_id'] is None
    legacy = seeded_client.get('/api/wechat/batch-analyses', headers=headers)
    assert len(legacy.json()['items']) == 100


def test_automatic_batch_accepts_1000_synthetic_conversations_without_model_calls(seeded_client, seeded_db, headers, monkeypatch):
    import time
    from sqlalchemy import func, insert
    import app.customers.wechat.batch.batch_execution as batch_router
    from app.domain.wechat import WechatConversation, WechatMessage
    from app.domain.wechat_ai import WechatBatchAnalysis
    conversations = [{'owner_id': 1, 'account': 'synthetic-scale', 'source_id': f'chat-{i}',
                      'name': f'合成客户{i}', 'kind': 'PRIVATE', 'created_by': 'test', 'updated_by': 'test'} for i in range(1000)]
    ids = list(seeded_db.scalars(insert(WechatConversation).returning(WechatConversation.id), conversations))
    seeded_db.execute(insert(WechatMessage), [{'conversation_id': cid, 'source_id': '1', 'sent_at': 100,
                                               'sender': '客户', 'kind': 'text', 'content': '合成业务消息'} for cid in ids])
    seeded_db.commit()
    assert seeded_client.put('/api/wechat/analysis-settings', json={'auto_enabled': True, 'expected_auto_enabled': False}, headers=headers).status_code == 200
    monkeypatch.setattr(batch_router, 'analyze_messages', lambda *_args, **_kwargs: pytest.fail('创建任务不得调用模型'))
    auth = {**headers, 'X-Wechat-Automatic': 'true', 'Idempotency-Key': 'scale-1000'}
    started = time.perf_counter()
    response = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': ids}, headers=auth)
    elapsed = time.perf_counter() - started
    assert response.status_code == 201, response.text
    task = response.json()
    assert len(task['items']) == 1000 and {item['conversation_id'] for item in task['items']} == set(ids)
    assert all(item['status'] == 'PENDING' and item['total'] == 1 for item in task['items'])
    repeated = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': ids}, headers=auth)
    assert repeated.status_code == 201 and repeated.json()['id'] == task['id']
    assert seeded_db.scalar(select(func.count()).select_from(WechatBatchAnalysis)) == 1
    over_limit = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': ids + [ids[0]]},
                                    headers={**auth, 'Idempotency-Key': 'scale-over-limit'})
    assert over_limit.status_code == 422
    print(f'1000 个合成会话创建耗时 {elapsed:.2f} 秒；未调用模型。')


def test_batch_process_compact_returns_one_updated_item_and_legacy_still_works(seeded_client, headers, monkeypatch):
    import app.customers.wechat.batch.batch_execution as ai
    monkeypatch.setattr(ai, '_settings', lambda _db: ('secret', 'test'))
    monkeypatch.setattr(ai, 'analyze_messages', lambda _key, _model, rows, **_kwargs: {'summary': '片段', 'evidence_ids': [rows[0]['id']]})
    monkeypatch.setattr(ai, 'synthesize_analyses', lambda _key, _model, parts, **_kwargs: {'summary': '整体', 'evidence_ids': parts[0]['evidence_ids']})
    ids = []
    for i in range(2):
        response = post_wechat_import(seeded_client, headers=headers, json={'account': 'compact-analysis', 'conversation': f'chat-{i}',
            'name': f'客户{i}', 'kind': 'PRIVATE', 'messages': [{'server_id': '1', 'sent_at': 100,
            'sender': '客户', 'kind': 'text', 'content': '合成'}]})
        assert response.status_code == 201
        ids.append(response.json()['id'])
    created = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': ids},
                                 headers={**headers, 'Idempotency-Key': 'compact-analysis'})
    assert created.status_code == 201
    task_id = created.json()['id']
    path = f'/api/wechat/batch-analyses/{task_id}/process'
    first = seeded_client.post(path + '?compact=true', json={}, headers=headers)
    assert first.status_code == 200
    assert set(first.json()) == {'id', 'status', 'item'}
    assert first.json()['id'] == task_id and first.json()['status'] == 'RUNNING'
    assert first.json()['item']['conversation_id'] == ids[0] and first.json()['item']['status'] == 'SYNTHESIZING'
    second = seeded_client.post(path + '?compact=true', json={}, headers=headers)
    assert second.status_code == 200 and second.json()['item']['status'] == 'COMPLETE'
    assert second.json()['status'] == 'RUNNING'
    legacy = seeded_client.post(path, json={}, headers=headers)
    assert legacy.status_code == 200 and len(legacy.json()['items']) == 2
    assert legacy.json()['items'][1]['status'] == 'SYNTHESIZING'


def test_manual_confirmation_remains_visible_after_new_analysis(seeded_client, seeded_db, headers):
    from datetime import datetime
    from app.domain.wechat_ai import WechatAnalysis

    result = post_wechat_import(seeded_client, json={'account': 'wx-confirm', 'conversation': 'chat', 'name': '客户', 'kind': 'PRIVATE', 'messages': []}, headers=headers)
    cid = result.json()['id']
    old = WechatAnalysis(conversation_id=cid, summary='旧AI', manual_summary='人工历史判断', evidence_ids=[], message_ids=[], kind='BATCH_SUMMARY', status='COMPLETE', created_by='test', updated_by='员工甲', updated_at=datetime(2026, 1, 1))
    new = WechatAnalysis(conversation_id=cid, summary='新AI判断', evidence_ids=[], message_ids=[], kind='BATCH_SUMMARY', status='COMPLETE', created_by='test', updated_by='test')
    seeded_db.add_all([old, new]); seeded_db.commit()
    old_id, new_id = old.id, new.id
    def row():
        response = seeded_client.get('/api/wechat/conversations', headers=headers)
        assert response.status_code == 200, response.text
        return next(item for item in response.json()['items'] if item['id'] == cid)
    initial = row()
    assert initial['latest_analysis']['summary'] == '新AI判断'
    assert initial['latest_manual_confirmation'] == {'analysis_id': old_id, 'summary': '人工历史判断', 'confirmed_by': '员工甲', 'confirmed_at': '2026-01-01T00:00:00', 'is_latest_analysis': False}
    response = seeded_client.post(f'/api/wechat/analyses/{new_id}/confirm', json={'summary': '人工新判断', 'expected_manual_summary': None}, headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()['manual_confirmed_by'] and response.json()['manual_confirmed_at']
    current = row()['latest_manual_confirmation']
    assert current['analysis_id'] == new_id and current['summary'] == '人工新判断' and current['is_latest_analysis'] is True
    analyses = seeded_client.get(f'/api/wechat/conversations/{cid}/analyses', headers=headers).json()
    confirmed = next(item for item in analyses if item['id'] == new_id)
    assert confirmed['manual_confirmed_by'] == response.json()['manual_confirmed_by']
    assert confirmed['manual_confirmed_at'] == response.json()['manual_confirmed_at']
    assert next(item for item in analyses if item['id'] == old_id)['manual_summary'] == '人工历史判断'


def test_batch_model_call_allows_row_lock_and_rejects_duplicate_work(concurrent_customer_factory, monkeypatch):
    """模型调用期间允许独立连接锁行，重复处理提示任务进行中，失败可重试。"""
    from app.core.security import CurrentUser
    from app.customers.wechat.batch import batch_execution as ai
    from app.domain.wechat import WechatConversation
    from app.domain.wechat_ai import WechatBatchAnalysis, WechatBatchAnalysisItem, WechatAnalysis

    factory = concurrent_customer_factory
    user = CurrentUser(id=1, username="pytest", roles=("ADMIN",))
    with factory.begin() as db:
        conversation = WechatConversation(owner_id=1, account="test", source_id="peer", name="群聊", kind="GROUP",
                                          created_by="pytest", updated_by="pytest")
        task = WechatBatchAnalysis(owner_id=1, created_by="pytest", updated_by="pytest")
        db.add_all([conversation, task])
        db.flush()
        message = WechatMessage(conversation_id=conversation.id, source_id="1", sent_at=123,
                                sender="客户", kind="text", content="咨询")
        db.add(message)
        db.flush()
        batch_id = task.id
        db.add(WechatBatchAnalysisItem(batch_id=batch_id, conversation_id=conversation.id,
                                       max_message_id=message.id, total=1))

    calls = []

    def process(db, retry=False):
        return ai.process_task(batch_id, ai.BatchProcess(retry_failed=retry), compact=True,
                                db=db, user=user, automatic=False)

    def model(key, name, rows, **kwargs):
        with factory.begin() as other:
            current = other.scalar(select(WechatBatchAnalysisItem).where(
                WechatBatchAnalysisItem.batch_id == batch_id).with_for_update(nowait=True))
            calls.append(current.status)
            with pytest.raises(ai.Conflict, match="任务正在处理中"):
                process(other, retry=True)
        if len(calls) == 1:
            raise ai.AnalysisError("retry")
        return {"summary": "摘要", "evidence_ids": []}

    monkeypatch.setattr(ai, "_settings", lambda db: ("secret", "test"))
    monkeypatch.setattr(ai, "analyze_messages", model)
    monkeypatch.setattr(ai, "synthesize_analyses", model)
    with factory.begin() as db:
        assert process(db).status_code == 502
    with factory.begin() as db:
        assert process(db, retry=True)["item"]["status"] == "SYNTHESIZING"
    with factory.begin() as db:
        assert process(db)["status"] == "COMPLETE"
    with factory.begin() as db:
        assert process(db)["item"] is None
        assert sorted(db.scalars(select(WechatAnalysis.kind))) == ["BATCH_SEGMENT", "BATCH_SUMMARY"]
    assert calls == ["PENDING", "FAILED", "SYNTHESIZING"]
