"""WECHAT-01 微信同步导入与权限。"""
from wechat_test_support import post_wechat_import
import pytest
from sqlalchemy import func, select
from app.customers.profiles.customer_ops.writes import create_customer
from app.domain.parties import Customer


pytestmark = pytest.mark.db


def test_sync_task_api_idempotent_scoped_and_auditable(seeded_client, seeded_db, headers, viewer_headers):
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    from app.domain.wechat import WechatSyncTask
    payload = {'device_id': 'synthetic-device', 'account': 'synthetic-account', 'items': [
        {'source_id': 'selected', 'name': '合成客户', 'kind': 'PRIVATE', 'requested_since': '2026-12-01', 'requested_until': '2026-12-11T12:00:00Z'}]}
    auth = {**headers, 'Idempotency-Key': 'synthetic-sync-001'}
    created = seeded_client.post('/api/wechat/sync-tasks', json=payload, headers=auth)
    assert created.status_code == 201, created.text
    task = created.json(); task_id = task['id']; item_id = task['items'][0]['id']
    assert task['status'] == 'RUNNING' and task['items'][0]['status'] == 'PENDING'
    repeat = seeded_client.post('/api/wechat/sync-tasks', json=payload, headers=auth)
    assert repeat.status_code == 201 and repeat.json()['id'] == task_id
    altered = {**payload, 'account': 'different'}
    assert seeded_client.post('/api/wechat/sync-tasks', json=altered, headers=auth).status_code == 409
    update = {'expected_status': 'PENDING', 'status': 'PARTIAL', 'submitted_count': 2, 'first_message_at': 100,
              'last_message_at': 200, 'error_code': 'ATTACHMENT_INCOMPLETE'}
    assert seeded_client.put(f'/api/wechat/sync-tasks/{task_id}/items/{item_id}', json=update, headers=viewer_headers).status_code == 403
    saved = seeded_client.put(f'/api/wechat/sync-tasks/{task_id}/items/{item_id}', json=update, headers=headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()['status'] == 'PARTIAL' and saved.json()['items'][0]['submitted_count'] == 2
    assert seeded_client.put(f'/api/wechat/sync-tasks/{task_id}/items/{item_id}', json=update, headers=headers).status_code == 200
    changed = {**update, 'submitted_count': 3}
    assert seeded_client.put(f'/api/wechat/sync-tasks/{task_id}/items/{item_id}', json=changed, headers=headers).status_code == 409
    assert seeded_client.put(f'/api/wechat/sync-tasks/{task_id}/items/999999', json=update, headers=headers).status_code == 404
    url = f'/api/wechat/sync-tasks/{task_id}'
    assert seeded_client.get(url, headers=viewer_headers).status_code == 404
    visible = seeded_client.get(url, headers=headers)
    assert visible.status_code == 200
    item = visible.json()['items'][0]
    assert item['source_id'] == 'selected' and item['status'] == 'PARTIAL'
    assert (item['submitted_count'], item['first_message_at'], item['last_message_at']) == (2, 100, 200)
    assert item['error_code'] == 'ATTACHMENT_INCOMPLETE'
    assert seeded_db.scalar(select(func.count()).select_from(WechatSyncTask)) == 1
    assert seeded_db.scalar(select(func.count()).select_from(AuditLog).where(AuditLog.action == AuditAction.WECHAT_SYNC.value, AuditLog.entity_type == 'wechat_sync_task')) >= 2


def test_sync_task_local_day_bounds_and_employee_ownership(seeded_client):
    body = {'device_id': 'device-1', 'account': 'wx', 'items': [
        {'source_id': 'chat', 'name': '合成会话', 'kind': 'PRIVATE', 'requested_since': '2026-12-12', 'requested_until': '2026-12-12T00:30:00+08:00'}]}
    owner = {'X-Dev-User': 'operator', 'Idempotency-Key': 'local-day-task'}
    response = seeded_client.post('/api/wechat/sync-tasks', json=body, headers=owner)
    assert response.status_code == 201, response.text
    task = response.json(); item = task['items'][0]
    payload = {'expected_status': 'PENDING', 'status': 'COMPLETE', 'submitted_count': 0}
    other = {'X-Dev-User': 'employee'}
    assert seeded_client.get(f"/api/wechat/sync-tasks/{task['id']}", headers=other).status_code == 404
    for actor, expected in ((owner, [task['id']]), (other, [])):
        page = seeded_client.get('/api/wechat/sync-tasks?limit=1', headers=actor)
        assert [row['id'] for row in page.json()['items']] == expected
    assert seeded_client.put(f"/api/wechat/sync-tasks/{task['id']}/items/{item['id']}", json=payload, headers=other).status_code == 403
    assert seeded_client.put(f"/api/wechat/sync-tasks/{task['id']}/items/{item['id']}", json=payload, headers=owner).status_code == 200


def test_sync_task_batch_enforces_account_session_time_and_owner(seeded_client, headers):
    from datetime import datetime, timezone
    body = {'device_id': 'device-test', 'account': 'account-a', 'items': [
        {'source_id': 'selected', 'name': '业务客户', 'kind': 'PRIVATE', 'requested_since': '2026-12-01', 'requested_until': '2026-12-11T12:00:00Z'}]}
    created = seeded_client.post('/api/wechat/sync-tasks', json=body, headers={**headers, 'Idempotency-Key': 'scoped-batch'})
    assert created.status_code == 201, created.text
    task = created.json(); path = f"/api/wechat/sync-tasks/{task['id']}/items/{task['items'][0]['id']}/batches"
    inside = int(datetime(2026, 12, 10, tzinfo=timezone.utc).timestamp())
    message = {'server_id': '1', 'sent_at': inside, 'sender': 'customer', 'kind': 'text', 'content': '合成业务消息'}
    payload = {'account': 'account-a', 'conversation': 'selected', 'name': '业务客户', 'kind': 'PRIVATE', 'messages': [message]}
    for invalid in ({**payload, 'account': 'other'}, {**payload, 'conversation': 'private'},
                    {**payload, 'kind': 'GROUP'}, {**payload, 'messages': [{**message, 'sent_at': inside - 20 * 86400}]},
                    {**payload, 'messages': [{**message, 'sent_at': int(datetime(2026, 12, 11, 12, 0, 1, tzinfo=timezone.utc).timestamp())}]}):
        assert seeded_client.post(path, json=invalid, headers=headers).status_code in (403, 422)
    assert seeded_client.post(path, json=payload, headers={'X-Dev-User': 'operator'}).status_code == 403
    first = seeded_client.post(path, json=payload, headers=headers)
    assert first.status_code == 201, first.text
    repeat = seeded_client.post(path, json=payload, headers=headers)
    assert repeat.status_code == 201 and repeat.json()['message_ids'] == first.json()['message_ids']
    messages = seeded_client.get(f"/api/wechat/conversations/{first.json()['id']}/messages", headers=headers).json()
    assert messages['total'] == 1 and messages['items'][0]['content'] == '合成业务消息'
    result = {'expected_status': 'PENDING', 'status': 'COMPLETE', 'submitted_count': 1,
              'first_message_at': inside, 'last_message_at': inside, 'error_code': None}
    assert seeded_client.put(f"/api/wechat/sync-tasks/{task['id']}/items/{task['items'][0]['id']}", json=result, headers=headers).status_code == 200
    assert seeded_client.post(path, json=payload, headers=headers).status_code == 409


def test_direct_import_cannot_bypass_sync_task_scope(seeded_client, headers):
    payload = {'account': 'private-account', 'conversation': 'unselected', 'name': '未选会话', 'kind': 'PRIVATE', 'messages': []}
    response = seeded_client.post('/api/wechat/conversations/import', json=payload, headers=headers)
    assert response.status_code in (404, 405)
    listing = seeded_client.get('/api/wechat/conversations', headers=headers)
    assert listing.json()['total'] == 0


def test_selected_conversation_import_is_idempotent_and_can_link_multiple_customers(seeded_client, seeded_db, headers):
    setting = {'auto_enabled': False, 'expected_auto_enabled': False, 'registration_mode': 'ALL',
               'expected_registration_mode': 'OFF'}
    endpoint = '/api/wechat/analysis-settings'
    assert seeded_client.put(endpoint, json=setting, headers=headers).status_code == 200
    assert seeded_client.put(endpoint, json=setting, headers=headers).status_code == 409
    first = create_customer(seeded_db, display_name="客户甲", actor="pytest")
    second = create_customer(seeded_db, display_name="客户乙", actor="pytest")
    seeded_db.commit()
    payload = {
        "account": "wx_test", "conversation": "group_test", "name": "交易群", "kind": "GROUP",
        "messages": [{"server_id": "100", "sent_at": 1796928090, "sender": "customer", "kind": "text", "content": "预算五千"}],
    }
    res = post_wechat_import(seeded_client, json=payload, headers=headers)
    assert res.status_code == 201, res.text
    cid = res.json()['id']
    listing = seeded_client.get('/api/wechat/conversations', headers=headers)
    assert next(item for item in listing.json()['items'] if item['id'] == cid)['source_id'] == 'group_test'
    assert res.json()['customer_ids'] == []
    assert res.json()['message_ids']['100'] > 0
    again = post_wechat_import(seeded_client, json=payload, headers=headers)
    assert again.status_code in (200, 201), again.text
    assert again.json()['id'] == cid
    details = seeded_client.get(f'/api/wechat/conversations/{cid}/messages', headers=headers)
    assert details.status_code == 200, details.text
    assert [m['content'] for m in details.json()['items']] == ['预算五千']
    assert details.json()['items'][0]['id'] == res.json()['message_ids']['100']
    assert details.json()['items'][0]['source_id'] == '100'
    link = seeded_client.put(f'/api/wechat/conversations/{cid}/customers', json={'customer_ids': [first.id, second.id], 'expected_customer_ids': []}, headers=headers)
    assert link.status_code == 200, link.text
    assert set(link.json()['customer_ids']) == {first.id, second.id}
    seeded_db.expire_all()
    assert seeded_db.scalar(select(func.count()).select_from(Customer).where(Customer.id.in_([first.id, second.id]))) == 2

    def sync(account, source, name):
        private = dict(payload, account=account, conversation=source, name=name, kind='PRIVATE',
                       messages=[dict(payload['messages'][0], sender=source)])
        result = post_wechat_import(seeded_client, json=private, headers=headers)
        assert result.status_code == 201, result.text
        return result.json()

    cards = f'/api/wechat/conversations/{cid}/customer-cards'
    group = seeded_client.get(cards, headers=headers).json()
    assert {c['name'] for c in group['items']} == {'客户甲', '客户乙'}
    assert not group['can_register'] and seeded_client.post(cards, headers=headers).status_code == 403
    off = dict(setting, registration_mode='OFF', expected_registration_mode='ALL')
    assert seeded_client.put(endpoint, json=off, headers=headers).status_code == 200
    waiting = sync('wxid_old', 'wxid_manualnew', '小窗建档')
    cards = f"/api/wechat/conversations/{waiting['id']}/customer-cards"
    assert seeded_client.get(cards, headers=headers).json()['can_register']
    assert seeded_client.post(cards, headers={'X-Dev-User': 'employee'}).status_code == 403
    created = seeded_client.post(cards, headers=headers)
    assert created.status_code == 200, created.text
    assert seeded_client.post(cards, headers=headers).json() == created.json()
    card = created.json()['items'][0]
    assert card['transactions'] == []
    assert card['orders'] == 0 and card['name'] == '小窗建档' and 'phone' not in card
    from desktop.customers.wechat_collector.reply.title_match import pasted_matches, title_directory

    class ReplyClient:
        def get(self, path):
            response = seeded_client.get('/api' + path, headers=headers)
            assert response.status_code == 200, response.text
            return response.json()

    client = ReplyClient()
    page = title_directory(client)
    assert page['total'] == len(page['items'])
    (matched,), unique = pasted_matches(client, page['items'], '小窗建档')
    assert unique
    assert matched['id'] == waiting['id']
    assert client.get(f"/wechat/conversations/{matched['id']}/customer-cards")['items'] == [card]
    assert seeded_client.put(endpoint, json=setting, headers=headers).status_code == 200
    old = sync('wxid_old', 'wxid_client', '微信客户')
    assert len(old['customer_ids']) == 1
    customer = seeded_db.get(Customer, old['customer_ids'][0])
    assert customer.wechat == 'wxid_client' and customer.source == '微信' and '微信' in customer.tags
    assert sync('wxid_old', 'wxid_client', '新备注')['name'] == '新备注'
    changed = sync('wxid_new', 'wxid_client', '不同备注')
    assert changed['id'] != old['id'] and changed['customer_ids'] == old['customer_ids']
    assert sync('wxid_old', 'wxid_other', '微信客户')['customer_ids'] == []
    assert sync('wxid_old', 'gh_demo', '公众号')['customer_ids'] == []
    assert sync('wxid_old', 'wxid_old', '自己')['customer_ids'] == []
    path = f"/api/wechat/conversations/{changed['id']}/customers"
    assert seeded_client.put(path, headers=headers, json={'customer_ids': [], 'expected_customer_ids': old['customer_ids']}).status_code == 200
    assert sync('wxid_new', 'wxid_client', '不同备注')['customer_ids'] == []
    manual = create_customer(seeded_db, display_name='手工客户', owner_id=customer.owner_id, actor='pytest')
    seeded_db.commit()
    waiting = sync('wxid_old', 'wxid_manual', '手工客户')
    assert waiting['customer_ids'] == []
    path = f"/api/wechat/conversations/{waiting['id']}/customers"
    assert seeded_client.put(path, headers=headers, json={'customer_ids': [manual.id], 'expected_customer_ids': []}).status_code == 200
    assert sync('wxid_new', 'wxid_manual', '另一个备注')['customer_ids'] == [manual.id]


def test_unauthenticated_import_is_rejected(client):
    res = post_wechat_import(client, json={})
    assert res.status_code == 401


def test_source_id_conflict_does_not_overwrite_history(seeded_client, headers):
    body = {"account": "wx-conflict", "conversation": "chat", "name": "测试", "kind": "PRIVATE",
            "messages": [{"server_id": "12", "sent_at": 1796928090, "sender": "p", "kind": "text", "content": "原内容"}]}
    created = post_wechat_import(seeded_client, json=body, headers=headers)
    assert created.status_code == 201
    cid = created.json()['id']
    body['messages'][0]['content'] = '不同内容'
    conflicting = post_wechat_import(seeded_client, json=body, headers=headers)
    assert conflicting.status_code == 409
    page = seeded_client.get(f'/api/wechat/conversations/{cid}/messages', headers=headers)
    assert [x['content'] for x in page.json()['items']] == ['原内容']


def test_custom_role_wechat_permissions_can_be_revoked(seeded_client, seeded_db, headers):
    from app.core.tokens import hash_password
    from app.domain.users import CustomRole, User
    role = CustomRole(code='CUSTOM_WX_DENY', name='微信权限测试', permissions=[])
    seeded_db.add(role)
    seeded_db.add(User(username='wx_denied', display_name='权限测试', password_hash=hash_password('testing-password'), role=role.code, owner_scope='SELF', is_active=True, must_change_password=False))
    seeded_db.commit()
    body = {'account':'wx-perm','conversation':'chat','name':'客户','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':1796928090,'sender':'p','kind':'text','content':'测试'}]}
    cid = post_wechat_import(seeded_client, json=body, headers=headers).json()['id']
    token = seeded_client.post('/api/auth/login', json={'username':'wx_denied','password':'testing-password'}).json()['access_token']
    auth = {'Authorization':'Bearer '+token}
    assert seeded_client.get(f'/api/wechat/conversations/{cid}/messages', headers=auth).status_code == 403
    assert seeded_client.get('/api/wechat/conversations', params={'message_keyword':'测试', 'last_message_from':0}, headers=auth).status_code == 403
    role.permissions = ['wechat.read']
    seeded_db.commit()
    assert seeded_client.get(f'/api/wechat/conversations/{cid}/messages', headers=auth).status_code == 404
    role.permissions = ['wechat.read', 'wechat.read.all']
    seeded_db.commit()
    assert seeded_client.get(f'/api/wechat/conversations/{cid}/messages', headers=auth).status_code == 200
    assert seeded_client.get(f'/api/wechat/conversations/{cid}/export', headers=auth).status_code == 403


def test_collector_voice_sync_to_erp_and_transcription(seeded_client, headers, monkeypatch):
    import io
    import wave
    import app.customers.wechat.media.media_router as ai
    from desktop.customers.wechat_collector.collector import Collector
    monkeypatch.setattr(ai, '_settings', lambda db: ('synthetic-key', 'test'))
    monkeypatch.setattr(ai, 'transcribe_wav', lambda key, audio: {'text':'预算五千'})
    setting = seeded_client.put('/api/wechat/recognition-settings', json={'voice_enabled':True, 'image_enabled':False, 'expected':{'voice_enabled':False,'image_enabled':False}}, headers=headers)
    assert setting.status_code == 200, setting.text
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as wav:
        wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(8000); wav.writeframes(b'\x00\x00' * 8000)
    def runner(_args):
        return {'messages':[{'server_id':202,'chat_username':'voice-chat','create_time':1796928090,'sender_username':'client','msg_type':'voice','content':'[语音]'}], 'skipped_shards':[]}
    def upload(body):
        result = post_wechat_import(seeded_client, json=body, headers=headers)
        assert result.status_code == 201, result.text
        return result.json()
    def voice(_account, _chat, _source, target):
        result = seeded_client.put(f'/api/wechat/messages/{target}/voice', content=buf.getvalue(), headers=headers)
        assert result.status_code == 200, result.text
        transcription = seeded_client.post(f'/api/wechat/messages/{target}/transcriptions', headers=headers)
        assert transcription.status_code == 200 and transcription.json()['text'] == '预算五千'
    collector = Collector(runner, upload, voice_handler=voice)
    assert collector.sync('synthetic-wx', {'username':'voice-chat','display_name':'测试','is_group':False}, '2026-12-01') == 1
    messages = seeded_client.get(f'/api/wechat/conversations/{collector.conversation_id}/messages', headers=headers).json()['items']
    recognition = seeded_client.get(f"/api/wechat/messages/{messages[0]['id']}/recognition", headers=headers)
    assert recognition.json()['voice']['text'] == '预算五千'


def test_viewer_cannot_import_and_employee_can_manage_own_conversation(seeded_client, headers, viewer_headers):
    payload={'account':'wx-manage','conversation':'c','name':'测试','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':123,'sender':'a','kind':'text','content':'业务'}]}
    denied=post_wechat_import(seeded_client,json=payload,headers=viewer_headers)
    assert denied.status_code == 403
    own=post_wechat_import(seeded_client,json=payload,headers={'X-Dev-User':'employee'})
    assert own.status_code == 201, own.text
    cid=own.json()['id']
    viewer_list=seeded_client.get('/api/wechat/conversations',headers=viewer_headers).json()['items']
    employee_list=seeded_client.get('/api/wechat/conversations',headers={'X-Dev-User':'employee'}).json()['items']
    assert all(x['id'] != cid for x in viewer_list)
    assert next(x for x in employee_list if x['id']==cid)['can_manage'] is True
    linked=seeded_client.put(f'/api/wechat/conversations/{cid}/customers',json={'customer_ids':[], 'expected_customer_ids':[]},headers={'X-Dev-User':'employee'})
    assert linked.status_code==200, linked.text
    denied=seeded_client.put(f'/api/wechat/conversations/{cid}/customers',json={'customer_ids':[], 'expected_customer_ids':[]},headers=viewer_headers)
    assert denied.status_code == 403


def test_custom_manage_permission_still_respects_conversation_owner(seeded_client, seeded_db, headers):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.domain.users import CustomRole, User
    role=CustomRole(code='CUSTOM_WX_MANAGE',name='自定义微信维护',permissions=['wechat.read','wechat.read.all','wechat.manage','customer.read'],is_active=True,is_deleted=False)
    user=User(username='wx_custom_manager',display_name='自定义维护',password_hash='x',role=role.code,owner_scope='SELF',pool_ids=[],team_ids=[],is_active=True)
    seeded_db.add_all([role,user]); seeded_db.commit()
    auth={'Authorization':'Bearer '+build_access_token(CurrentUser(id=user.id,username=user.username,display_name=user.display_name,roles=(role.code,)))}
    payload={'account':'wx-custom','conversation':'c','name':'测试','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':123,'sender':'a','kind':'text','content':'业务'}]}
    own=post_wechat_import(seeded_client,json=payload,headers=auth)
    assert own.status_code == 201, own.text
    cid=own.json()['id']
    assert seeded_client.put(f'/api/wechat/conversations/{cid}/customers',json={'customer_ids':[], 'expected_customer_ids':[]},headers=auth).status_code == 200
    other=post_wechat_import(seeded_client,json={**payload,'account':'wx-other'},headers=headers)
    assert other.status_code == 201
    assert seeded_client.put(f"/api/wechat/conversations/{other.json()['id']}/customers",json={'customer_ids':[], 'expected_customer_ids':[]},headers=auth).status_code == 403
    role.permissions=['wechat.read']; seeded_db.commit()
    assert post_wechat_import(seeded_client,json=payload,headers=auth).status_code == 403


def test_sync_history_fetches_page_items_without_query_per_task(seeded_client, seeded_db, headers):
    from datetime import datetime
    from sqlalchemy import event
    from app.domain.wechat import WechatSyncTask, WechatSyncTaskItem
    for i in range(12):
        task = WechatSyncTask(owner_id=1, request_key=f'bulk-{i}', device_id='device', account=f'account-{i}', created_by='test', updated_by='test')
        seeded_db.add(task); seeded_db.flush()
        for j in range(2):
            seeded_db.add(WechatSyncTaskItem(task_id=task.id, source_id=f'chat-{j}', name=f'会话{j}', kind='PRIVATE',
                requested_since='2026-12-01', requested_until=datetime(2026, 12, 11),
                status='COMPLETE' if j == 0 else 'FAILED', submitted_count=j,
                error_code=None if j == 0 else 'READ_FAILED'))
    seeded_db.commit()
    statements = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().upper().startswith('SELECT'): statements.append(statement)
    engine = seeded_db.get_bind()
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        counts = []
        for limit in (1, 10):
            statements.clear()
            response = seeded_client.get('/api/wechat/sync-tasks', params={'limit': limit}, headers=headers)
            assert response.status_code == 200
            tasks = response.json()['items']
            assert len(tasks) == limit and all(len(task['items']) == 2 and task['status'] == 'PARTIAL' for task in tasks)
            assert all([item['source_id'] for item in task['items']] == ['chat-0', 'chat-1'] for task in tasks)
            counts.append(len(statements))
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
    assert counts[0] == counts[1]


def test_sync_result_compact_response_confirms_one_item_and_preserves_legacy(seeded_client, headers, viewer_headers):
    payload = {'device_id': 'device', 'account': 'account', 'items': [
        {'source_id': f'chat-{i}', 'name': f'客户{i}', 'kind': 'PRIVATE', 'requested_since': '2026-12-01', 'requested_until': '2026-12-11T12:00:00Z'} for i in range(2)]}
    created = seeded_client.post('/api/wechat/sync-tasks', json=payload, headers={**headers, 'Idempotency-Key': 'compact-test'})
    assert created.status_code == 201
    task = created.json()
    path = f"/api/wechat/sync-tasks/{task['id']}/items/{task['items'][0]['id']}"
    result = {'expected_status': 'PENDING', 'status': 'COMPLETE', 'submitted_count': 2,
              'first_message_at': 100, 'last_message_at': 200, 'error_code': None}
    assert seeded_client.put(path + '?compact=true', json=result, headers=viewer_headers).status_code == 403
    response = seeded_client.put(path + '?compact=true', json=result, headers=headers)
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {'id', 'item'} and body['id'] == task['id']
    assert body['item']['source_id'] == 'chat-0' and body['item']['submitted_count'] == 2
    assert seeded_client.put(path + '?compact=true', json=result, headers=headers).json() == body
    legacy = seeded_client.put(path, json=result, headers=headers)
    assert legacy.status_code == 200 and len(legacy.json()['items']) == 2
    assert legacy.json()['items'][1]['status'] == 'PENDING'


def test_sync_task_status_distinguishes_all_failed_from_partial(seeded_client, seeded_db, headers):
    from datetime import datetime
    from app.domain.wechat import WechatSyncTask, WechatSyncTaskItem

    cases = [(['FAILED', 'FAILED'], 'FAILED'), (['COMPLETE', 'FAILED'], 'PARTIAL'),
             (['PARTIAL', 'FAILED'], 'PARTIAL'), (['COMPLETE', 'COMPLETE'], 'COMPLETE'),
             (['FAILED', 'PENDING'], 'RUNNING')]
    expected = {}
    for index, (states, status) in enumerate(cases):
        task = WechatSyncTask(owner_id=1, request_key=f'status-{index}', device_id='device', account='account', created_by='test', updated_by='test')
        seeded_db.add(task); seeded_db.flush()
        for item_index, state in enumerate(states):
            seeded_db.add(WechatSyncTaskItem(task_id=task.id, source_id=f'chat-{item_index}', name='合成会话', kind='PRIVATE',
                requested_since='2026-12-01', requested_until=datetime(2026, 12, 11), status=state,
                submitted_count=0, error_code='READ_FAILED' if state == 'FAILED' else 'ATTACHMENT_INCOMPLETE' if state == 'PARTIAL' else None))
        expected[task.id] = status
    seeded_db.commit()
    response = seeded_client.get('/api/wechat/sync-tasks', headers=headers)
    assert response.status_code == 200, response.text
    assert {item['id']: item['status'] for item in response.json()['items'] if item['id'] in expected} == expected
    failed_id = next(task_id for task_id, status in expected.items() if status == 'FAILED')
    assert seeded_client.get(f'/api/wechat/sync-tasks/{failed_id}', headers=headers).json()['status'] == 'FAILED'
