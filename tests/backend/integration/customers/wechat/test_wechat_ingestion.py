"""WECHAT-01 微信业务会话同步及待关联流程。"""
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
    visible = seeded_client.get(f'/api/wechat/sync-tasks/{task_id}', headers=viewer_headers)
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
    assert seeded_client.get(f"/api/wechat/sync-tasks/{task['id']}", headers=other).status_code == 200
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


def test_pagination_and_viewer_read_are_audited(seeded_client, seeded_db, headers, viewer_headers):
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog

    payload = {"account": "wx-page", "conversation": "chat-page", "name": "分页", "kind": "PRIVATE",
               "messages": [{"server_id": str(i), "sent_at": 1796928090 + i, "sender": "p", "kind": "text", "content": str(i)} for i in range(1, 4)]}
    created = post_wechat_import(seeded_client, json=payload, headers=headers)
    assert created.status_code == 201, created.text
    cid = created.json()['id']
    page = seeded_client.get(f'/api/wechat/conversations/{cid}/messages', params={"limit": 2, "offset": 2}, headers=viewer_headers)
    assert page.status_code == 200, page.text
    assert page.json()['total'] == 3
    assert [item['content'] for item in page.json()['items']] == ['3']
    seeded_db.expire_all()
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == 'wechat_conversation', AuditLog.entity_id == str(cid), AuditLog.action == AuditAction.WECHAT_READ.value))
    assert audit and audit.actor == 'viewer'
    denied = seeded_client.put(f'/api/wechat/conversations/{cid}/customers', json={'customer_ids': [], 'expected_customer_ids': []}, headers=viewer_headers)
    assert denied.status_code == 403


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


def test_conversation_list_is_paginated_and_available_to_all_roles(seeded_client, headers, viewer_headers):
    for i in range(3):
        payload = {"account": "wx-list", "conversation": f"chat-{i}", "name": f"客户{i}", "kind": "PRIVATE", "messages": []}
        assert post_wechat_import(seeded_client, json=payload, headers=headers).status_code == 201
    for account in ('cmb4008205555', 'gh_news', 'brandservicesessionholder'):
        legacy = dict(payload, conversation=account, name='旧版公众号')
        assert post_wechat_import(seeded_client, json=legacy, headers=headers).status_code == 201
    result = seeded_client.get('/api/wechat/conversations', params={'limit': 2, 'offset': 2}, headers=viewer_headers)
    assert result.status_code == 200, result.text
    assert result.json()['total'] == 3
    assert len(result.json()['items']) == 1
    assert result.json()['items'][0]['account'] == 'wx-list'
    assert result.json()['items'][0]['customer_ids'] == []
    assert result.json()['items'][0]['can_manage'] is False
    own = seeded_client.get('/api/wechat/conversations', params={'limit': 2, 'offset': 2}, headers=headers)
    assert own.json()['items'][0]['can_manage'] is True
    target = own.json()['items'][0]['id']
    exact = seeded_client.get('/api/wechat/conversations', params={'conversation_id': target}, headers=viewer_headers)
    assert exact.json()['items'] == result.json()['items']
    assert exact.json()['total'] == 1


def test_conversation_message_keyword_and_latest_message_time_filters(seeded_client, headers, viewer_headers):
    cases = [
        ('first', '关联客户甲', [(100, '报价100%_ok\\'), (400, '后来再联系')]),
        ('second', '关联客户乙', [(300, '报价100xxok')]),
        ('third', '其他名称', [(250, '报价100%_ok\\'), (350, '确认')]),
        ('empty', '空会话', []),
    ]
    ids = {}
    for source, name, messages in cases:
        payload = {'account':'wx-query', 'conversation':source, 'name':name, 'kind':'PRIVATE',
                   'messages':[{'server_id':str(i), 'sent_at':timestamp, 'sender':'p', 'kind':'text', 'content':content}
                               for i, (timestamp, content) in enumerate(messages, start=1)]}
        created = post_wechat_import(seeded_client, json=payload, headers=headers)
        assert created.status_code == 201, created.text
        ids[source] = created.json()['id']

    def search(**params):
        response = seeded_client.get('/api/wechat/conversations', params=params, headers=viewer_headers)
        assert response.status_code == 200, response.text
        return response.json()

    for literal in ('%', '_', '\\'):
        result = search(message_keyword=literal)
        assert {item['id'] for item in result['items']} == {ids['first'], ids['third']}
    assert {item['id'] for item in search(keyword='关联客户')['items']} == {ids['first'], ids['second']}
    both = search(keyword='关联客户', message_keyword='报价100%_ok\\')
    assert [item['id'] for item in both['items']] == [ids['first']]
    filtered = search(message_keyword='报价', last_message_from=350, last_message_to=400, limit=1, offset=1)
    assert filtered['total'] == 2 and [item['id'] for item in filtered['items']] == [ids['first']]
    assert [item['id'] for item in search(last_message_from=400, last_message_to=400)['items']] == [ids['first']]
    assert {item['id'] for item in search(last_message_to=300)['items']} == {ids['second']}
    times = {item['id']: item['last_message_at'] for item in search()['items']}
    assert times == {ids['first']:400, ids['second']:300, ids['third']:350, ids['empty']:None}


def test_message_keyword_searches_completed_voice_and_image_recognition(seeded_client, seeded_db, headers):
    from app.domain.wechat_ai import WechatImage, WechatVoice
    cases = [
        ('voice', 'voice', 'PENDING', '未完成语音 99_88%'),
        ('done-voice', 'voice', 'COMPLETE', '已完成语音 12_34%'),
        ('image', 'image', 'PENDING', '未完成图片 99_88%'),
        ('done-image', 'image', 'COMPLETE', '已完成图片 12_34%'),
    ]
    ids = {}
    for source, kind, status, text in cases:
        body = {'account':'wx-media-query', 'conversation':source, 'name':source, 'kind':'PRIVATE',
                'messages':[{'server_id':'1', 'sent_at':200, 'sender':'p', 'kind':kind, 'content':f'[{kind}]'}]}
        created = post_wechat_import(seeded_client, json=body, headers=headers)
        assert created.status_code == 201, created.text
        ids[source] = created.json()['id']
        mid = created.json()['message_ids']['1']
        item = (WechatVoice(message_id=mid, audio_wav=b'voice', status=status, transcript=text, created_by='test', updated_by='test')
                if kind == 'voice' else WechatImage(message_id=mid, image_data=b'image', mime='image/png', status=status,
                                                     recognition_text=text, created_by='test', updated_by='test'))
        seeded_db.add(item)
    seeded_db.commit()
    for keyword in ('12_34%', '_34', '%'):
        response = seeded_client.get('/api/wechat/conversations', params={'message_keyword':keyword}, headers=headers)
        assert response.status_code == 200, response.text
        assert {item['id'] for item in response.json()['items']} == {ids['done-voice'], ids['done-image']}
    for keyword in ('未完成语音', '未完成图片'):
        assert seeded_client.get('/api/wechat/conversations', params={'message_keyword':keyword}, headers=headers).json()['total'] == 0


def test_conversation_message_filter_rejects_invalid_bounds(seeded_client, viewer_headers):
    for params in ({'last_message_from':-1}, {'last_message_to':253402300800},
                   {'last_message_from':400, 'last_message_to':399}, {'message_keyword':'x' * 129},
                   {'message_keyword':''}, {'message_keyword':'   '}, {'message_keyword':'\x00'}):
        response = seeded_client.get('/api/wechat/conversations', params=params, headers=viewer_headers)
        assert response.status_code == 422, (params, response.text)


def test_customer_links_reject_stale_expected_state(seeded_client, seeded_db, headers):
    a = create_customer(seeded_db, display_name='并发甲', actor='pytest')
    b = create_customer(seeded_db, display_name='并发乙', actor='pytest')
    seeded_db.commit()
    res = post_wechat_import(seeded_client, json={'account':'wx-version', 'conversation':'chat-version', 'name':'会话', 'kind':'GROUP', 'messages':[]}, headers=headers)
    cid = res.json()['id']
    first = seeded_client.put(f'/api/wechat/conversations/{cid}/customers', json={'customer_ids':[a.id], 'expected_customer_ids':[]}, headers=headers)
    assert first.status_code == 200
    stale = seeded_client.put(f'/api/wechat/conversations/{cid}/customers', json={'customer_ids':[b.id], 'expected_customer_ids':[]}, headers=headers)
    assert stale.status_code == 409
    current = seeded_client.get('/api/wechat/conversations', headers=headers).json()['items']
    assert next(x for x in current if x['id'] == cid)['customer_ids'] == [a.id]


def test_customer_merge_migrates_wechat_links_without_duplicate_or_losing_history(seeded_client, seeded_db, headers, viewer_headers, merge_payload):
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    from app.domain.wechat import WechatConversation, WechatConversationCustomer, WechatMessage

    source = create_customer(seeded_db, display_name='重复客户', actor='pytest')
    target = create_customer(seeded_db, display_name='保留客户', actor='pytest')
    other = create_customer(seeded_db, display_name='群内客户', actor='pytest')
    source_id, target_id, other_id = source.id, target.id, other.id
    seeded_db.commit()
    ids = []
    for chat, kind, customers in [('private', 'PRIVATE', [source_id]), ('group', 'GROUP', [source_id, target_id, other_id])]:
        payload = {'account':'wx-merge', 'conversation':chat, 'name':chat, 'kind':kind,
                   'messages':[{'server_id':'1', 'sent_at':123, 'sender':'p', 'kind':'text', 'content':'保留原文'}]}
        created = post_wechat_import(seeded_client, json=payload, headers=headers)
        assert created.status_code == 201
        cid = created.json()['id']; ids.append(cid)
        assert seeded_client.put(f'/api/wechat/conversations/{cid}/customers', json={'customer_ids':customers, 'expected_customer_ids':[]}, headers=headers).status_code == 200

    denied = seeded_client.post(f'/api/customers/{source_id}/merge', json=merge_payload(source_id, target_id, '重复'), headers=viewer_headers)
    assert denied.status_code == 403
    result = seeded_client.post(f'/api/customers/{source_id}/merge', json=merge_payload(source_id, target_id, '重复'), headers=headers)
    assert result.status_code == 200, result.text
    seeded_db.expire_all()
    assert seeded_db.get(Customer, source_id).status == 'MERGED'
    for cid, expected in zip(ids, ({target_id}, {target_id, other_id})):
        links = seeded_db.scalars(select(WechatConversationCustomer.customer_id).where(WechatConversationCustomer.conversation_id == cid)).all()
        assert set(links) == expected and len(links) == len(expected)
        assert seeded_db.get(WechatConversation, cid).owner_id == 1
        assert seeded_db.scalar(select(WechatMessage.content).where(WechatMessage.conversation_id == cid)) == '保留原文'
        audit = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == 'wechat_conversation', AuditLog.entity_id == str(cid),
                                  AuditLog.action == AuditAction.WECHAT_CUSTOMER_LINK.value).order_by(AuditLog.id.desc())).first()
        assert audit and set(audit.before_json['customer_ids']) == ({source_id} if cid == ids[0] else {source_id, target_id, other_id})
        assert set(audit.after_json['customer_ids']) == expected and audit.actor == 'admin'
    reverse = seeded_client.get('/api/wechat/conversations', params={'customer_id':target_id}, headers=headers)
    assert {row['id'] for row in reverse.json()['items']} == set(ids)

    from app.domain.wechat_ai import WechatAnalysis

    settings = {'auto_enabled': False, 'expected_auto_enabled': False,
                'registration_mode': 'ALL', 'expected_registration_mode': 'OFF'}
    assert seeded_client.put('/api/wechat/analysis-settings', json=settings, headers=headers).status_code == 200

    def sync_private(account, wxid):
        private = dict(payload, account=account, conversation=wxid, kind='PRIVATE', name='客户' + account + wxid,
                       messages=[dict(payload['messages'][0], sender=wxid)])
        response = post_wechat_import(seeded_client, json=private, headers=headers)
        assert response.status_code == 201, response.text
        return response.json()

    chats = [sync_private('wxid_first', key) for key in ('wxid_alpha', 'wxid_beta')]
    old, kept = [chat['customer_ids'][0] for chat in chats]
    for chat in chats:
        mid = seeded_db.scalar(select(WechatMessage.id).where(WechatMessage.conversation_id == chat['id']))
        seeded_db.add(WechatAnalysis(conversation_id=chat['id'], summary=f'分析{mid}', kind='BATCH_SUMMARY',
                                     evidence_ids=[mid], message_ids=[mid], created_by='pytest', updated_by='pytest'))
    seeded_db.commit()
    merged = seeded_client.post(f'/api/customers/{old}/merge',
                                json=merge_payload(old, kept, '同一人多个微信'), headers=headers)
    assert merged.status_code == 200, merged.text
    seeded_db.expire_all()
    for chat, key in zip(chats, ('wxid_alpha', 'wxid_beta')):
        assert seeded_db.get(WechatConversation, chat['id']).source_id == key
        analysis = seeded_db.scalar(select(WechatAnalysis).where(WechatAnalysis.conversation_id == chat['id']))
        message = seeded_db.get(WechatMessage, analysis.evidence_ids[0])
        assert message.content == '保留原文' and message.conversation_id == chat['id']
        assert analysis.summary == f'分析{message.id}'
        assert sync_private('wxid_second', key)['customer_ids'] == [kept]
    history = seeded_client.get('/api/wechat/conversations', params={'customer_id': kept}, headers=headers)
    assert history.json()['total'] == 4


def test_customer_merge_wechat_links_rollback_when_audit_fails(seeded_db, monkeypatch):
    import app.customers.profiles.customer_merge as merge_module
    from app.domain.enums import AuditAction
    from app.domain.wechat import WechatConversation, WechatConversationCustomer

    source = create_customer(seeded_db, display_name='回滚源', actor='pytest')
    target = create_customer(seeded_db, display_name='回滚目标', actor='pytest')
    conversation = WechatConversation(owner_id=1, account='rollback', source_id='group', name='群', kind='GROUP', created_by='pytest', updated_by='pytest')
    seeded_db.add(conversation); seeded_db.flush()
    source_id, target_id, cid = source.id, target.id, conversation.id
    seeded_db.add(WechatConversationCustomer(conversation_id=cid, customer_id=source_id)); seeded_db.commit()
    original = merge_module.record_audit
    def fail_on_customer_merge(db, **kwargs):
        if kwargs.get('action') == AuditAction.CUSTOMER_MERGE:
            raise RuntimeError('审计故障')
        return original(db, **kwargs)
    monkeypatch.setattr(merge_module, 'record_audit', fail_on_customer_merge)
    with pytest.raises(RuntimeError, match='审计故障'):
        merge_module.merge_customers(seeded_db, source_customer_id=source_id, target_customer_id=target_id, reason='重复', actor='admin')
    seeded_db.rollback()
    assert seeded_db.get(Customer, source_id).status == 'ACTIVE'
    assert seeded_db.scalars(select(WechatConversationCustomer.customer_id).where(WechatConversationCustomer.conversation_id == cid)).all() == [source_id]


@pytest.fixture
def wechat_merge_factory(v1_engine):
    from uuid import uuid4
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.domain.base import Base

    name = f'heijin_wechat_merge_test_{uuid4().hex}'
    admin = create_engine(v1_engine.url, isolation_level='AUTOCOMMIT')
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{name}"')
    engine = create_engine(v1_engine.url.set(database=name), pool_size=4)
    try:
        Base.metadata.create_all(engine)
        yield sessionmaker(bind=engine, autoflush=False)
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{name}"')
        admin.dispose()


def test_customer_merge_waits_for_new_wechat_link_then_migrates(wechat_merge_factory):
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
    from threading import Event
    from sqlalchemy import event
    from app.core.security import DEV_USERS
    from app.customers.profiles.customer_merge import merge_customers
    from app.customers.wechat.conversations.service import link_customers
    from app.domain.wechat import WechatConversation, WechatConversationCustomer

    factory = wechat_merge_factory
    with factory.begin() as db:
        source = Customer(customer_no='CUS0001', display_name='源客户', status='ACTIVE')
        target = Customer(customer_no='CUS0002', display_name='目标客户', status='ACTIVE')
        conversation = WechatConversation(owner_id=1, account='wx', source_id='chat', name='群', kind='GROUP')
        db.add_all([source, target, conversation]); db.flush()
        source_id, target_id, cid = source.id, target.id, conversation.id
    waiting = Event()
    def merge():
        with factory() as db:
            def before(_conn, _cursor, sql, _params, _context, _many):
                if 'from customers' in sql.lower() and 'for update' in sql.lower(): waiting.set()
            event.listen(db.connection(), 'before_cursor_execute', before)
            merge_customers(db, source_customer_id=source_id, target_customer_id=target_id, reason='重复', actor='admin')
            db.commit()
    with ThreadPoolExecutor(max_workers=1) as pool, factory() as db:
        link_customers(db, db.get(WechatConversation, cid), [source_id], [], DEV_USERS['admin'])
        future = pool.submit(merge)
        assert waiting.wait(10)
        with pytest.raises(FutureTimeout): future.result(timeout=0.3)
        db.commit()
        future.result(timeout=10)
    with factory() as db:
        assert db.scalars(select(WechatConversationCustomer.customer_id).where(WechatConversationCustomer.conversation_id == cid)).all() == [target_id]


def test_customer_merge_rejects_stale_wechat_link_edit(wechat_merge_factory):
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
    from threading import Event
    from sqlalchemy import event
    from app.core.errors import Conflict
    from app.core.security import DEV_USERS
    from app.customers.profiles.customer_merge import merge_customers
    from app.customers.wechat.conversations.service import link_customers
    from app.domain.wechat import WechatConversation, WechatConversationCustomer

    factory = wechat_merge_factory
    with factory.begin() as db:
        source = Customer(customer_no='CUS0001', display_name='源客户', status='ACTIVE')
        target = Customer(customer_no='CUS0002', display_name='目标客户', status='ACTIVE')
        other = Customer(customer_no='CUS0003', display_name='其他客户', status='ACTIVE')
        conversation = WechatConversation(owner_id=1, account='wx', source_id='chat', name='群', kind='GROUP')
        db.add_all([source, target, other, conversation]); db.flush()
        source_id, target_id, other_id, cid = source.id, target.id, other.id, conversation.id
        db.add(WechatConversationCustomer(conversation_id=cid, customer_id=source_id))
    waiting = Event()
    def update():
        with factory() as db:
            item = db.get(WechatConversation, cid)
            def before(_conn, _cursor, sql, _params, _context, _many):
                if 'from wechat_conversations' in sql.lower() and 'for update' in sql.lower(): waiting.set()
            event.listen(db.connection(), 'before_cursor_execute', before)
            try:
                link_customers(db, item, [other_id], [source_id], DEV_USERS['admin'])
                db.commit(); return 'accepted'
            except Conflict:
                db.rollback(); return 'conflict'
    with ThreadPoolExecutor(max_workers=1) as pool, factory() as db:
        merge_customers(db, source_customer_id=source_id, target_customer_id=target_id, reason='重复', actor='admin')
        future = pool.submit(update)
        assert waiting.wait(10)
        with pytest.raises(FutureTimeout): future.result(timeout=0.3)
        db.commit()
        assert future.result(timeout=10) == 'conflict'
    with factory() as db:
        assert db.scalars(select(WechatConversationCustomer.customer_id).where(WechatConversationCustomer.conversation_id == cid)).all() == [target_id]


def test_customer_merge_and_link_do_not_deadlock_on_customer_lock(wechat_merge_factory):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from sqlalchemy import event, text
    from app.core.errors import Validation
    from app.core.security import DEV_USERS
    from app.customers.profiles.customer_merge import merge_customers
    from app.customers.wechat.conversations.service import link_customers
    from app.domain.wechat import WechatConversation, WechatConversationCustomer

    factory = wechat_merge_factory
    with factory.begin() as db:
        source = Customer(customer_no='CUS0001', display_name='源客户', status='ACTIVE')
        target = Customer(customer_no='CUS0002', display_name='目标客户', status='ACTIVE')
        conversation = WechatConversation(owner_id=1, account='wx', source_id='chat', name='群', kind='GROUP')
        db.add_all([source, target, conversation]); db.flush()
        source_id, target_id, cid = source.id, target.id, conversation.id
        db.add(WechatConversationCustomer(conversation_id=cid, customer_id=source_id))
    waiting = Event()
    def update():
        with factory() as db:
            item = db.get(WechatConversation, cid)
            def before(_conn, _cursor, sql, _params, _context, _many):
                if 'from customers' in sql.lower() and 'for key share' in sql.lower(): waiting.set()
            event.listen(db.connection(), 'before_cursor_execute', before)
            try:
                link_customers(db, item, [source_id], [source_id], DEV_USERS['admin'])
                db.commit(); return 'accepted'
            except Validation:
                db.rollback(); return 'rejected'
    with ThreadPoolExecutor(max_workers=1) as pool, factory() as db:
        db.execute(text("SET LOCAL lock_timeout = '1500ms'"))
        db.scalars(select(Customer).where(Customer.id.in_([source_id, target_id])).order_by(Customer.id).with_for_update()).all()
        future = pool.submit(update)
        assert waiting.wait(10)
        merge_customers(db, source_customer_id=source_id, target_customer_id=target_id, reason='重复', actor='admin')
        db.commit()
        assert future.result(timeout=10) == 'rejected'
    with factory() as db:
        assert db.scalars(select(WechatConversationCustomer.customer_id).where(WechatConversationCustomer.conversation_id == cid)).all() == [target_id]


def test_customer_filter_requires_customer_read_and_respects_owner_scope(seeded_client, seeded_db, headers):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.domain.users import CustomRole, User
    role=CustomRole(code='CUSTOM_WX_SCOPE',name='微信客户范围',permissions=['wechat.read','customer.read'],is_active=True,is_deleted=False)
    owner=User(username='wx_scope',display_name='范围员工',password_hash='x',role=role.code,owner_scope='SELF',pool_ids=[],team_ids=[],is_active=True)
    other=User(username='wx_scope_other',display_name='其他员工',password_hash='x',role=role.code,owner_scope='SELF',pool_ids=[],team_ids=[],is_active=True)
    seeded_db.add_all([role,owner,other]); seeded_db.flush()
    own=create_customer(seeded_db,display_name='自己客户',actor='pytest',owner_id=owner.id)
    hidden=create_customer(seeded_db,display_name='他人客户',actor='pytest',owner_id=other.id)
    own_id,hidden_id=own.id,hidden.id
    seeded_db.commit()
    cid=post_wechat_import(seeded_client,json={'account':'wx-scope','conversation':'c','name':'会话','kind':'GROUP','messages':[]},headers=headers).json()['id']
    assert seeded_client.put(f'/api/wechat/conversations/{cid}/customers',json={'customer_ids':[own_id,hidden_id],'expected_customer_ids':[]},headers=headers).status_code==200
    auth={'Authorization':'Bearer '+build_access_token(CurrentUser(id=owner.id,username=owner.username,display_name=owner.display_name,roles=(role.code,)))}
    options = seeded_client.get('/api/customers/options/by-ids', params=[('ids', own_id), ('ids', hidden_id)], headers=auth)
    assert options.status_code == 200
    assert options.json() == [{'id': own_id, 'customer_no': own.customer_no, 'display_name': '自己客户'}]
    assert seeded_client.get('/api/customers/options/by-ids', params=[('ids', 0)], headers=auth).status_code == 422
    assert seeded_client.get('/api/wechat/conversations',params={'customer_id':own_id},headers=auth).json()['total']==1
    assert seeded_client.get('/api/wechat/conversations',params={'customer_id':hidden_id},headers=auth).status_code==404
    assert seeded_client.get('/api/wechat/conversations',params={'customer_id':99999999},headers=auth).status_code==404
    role.permissions=['wechat.read']; seeded_db.commit()
    assert seeded_client.get('/api/customers/options/by-ids', params=[('ids', own_id)], headers=auth).status_code == 403
    assert seeded_client.get('/api/wechat/conversations',params={'customer_id':own_id},headers=auth).status_code==403


def test_evidence_message_lookup_checks_conversation_and_audits(seeded_client, seeded_db, headers, viewer_headers):
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    body = {'account':'wx-evidence', 'conversation':'chat', 'name':'客户', 'kind':'PRIVATE', 'messages':[{'server_id':'1','sent_at':1796928090,'sender':'p','kind':'text','content':'依据'}]}
    conversation = post_wechat_import(seeded_client, json=body, headers=headers).json()
    cid = conversation['id']
    mid = seeded_client.get(f'/api/wechat/conversations/{cid}/messages', headers=headers).json()['items'][0]['id']
    result = seeded_client.get(f'/api/wechat/conversations/{cid}/messages/{mid}', headers=viewer_headers)
    assert result.status_code == 200 and result.json()['content'] == '依据'
    assert seeded_client.get(f'/api/wechat/conversations/{cid + 999}/messages/{mid}', headers=viewer_headers).status_code == 404
    seeded_db.expire_all()
    assert seeded_db.scalar(select(AuditLog).where(AuditLog.action == AuditAction.WECHAT_READ.value, AuditLog.actor == 'viewer', AuditLog.entity_id == str(cid))) is not None


def test_all_real_roles_can_read_team_messages_without_other_domain_permissions(seeded_client, seeded_db, headers):
    from app.core.tokens import hash_password
    from app.domain.users import CustomRole, User
    roles = ['ADMIN', 'OPERATOR', 'FINANCE', 'AUDITOR', 'VIEWER', 'EMPLOYEE', 'CUSTOM_WECHAT_TEST']
    seeded_db.add(CustomRole(code='CUSTOM_WECHAT_TEST', name='微信自定义测试角色', permissions=['wechat.read', 'wechat.export']))
    for i, role in enumerate(roles):
        seeded_db.add(User(username=f'wx_role_{i}', display_name=f'角色{i}', password_hash=hash_password('testing-password'), role=role, owner_scope='SELF', is_active=True, must_change_password=False))
    seeded_db.commit()
    body = {'account':'wx-roles','conversation':'chat','name':'客户','kind':'PRIVATE','messages':[{'server_id':'1','sent_at':1796928090,'sender':'p','kind':'text','content':'测试消息'}]}
    created = post_wechat_import(seeded_client, json=body, headers=headers)
    cid = created.json()['id']
    for i, role in enumerate(roles):
        login = seeded_client.post('/api/auth/login', json={'username':f'wx_role_{i}', 'password':'testing-password'})
        assert login.status_code == 200, (role, login.text)
        auth = {'Authorization': 'Bearer ' + login.json()['access_token']}
        result = seeded_client.get(f'/api/wechat/conversations/{cid}/messages', headers=auth)
        assert result.status_code == 200, (role, result.text)
        assert result.json()['items'][0]['content'] == '测试消息'
        if role == 'CUSTOM_WECHAT_TEST':
            assert seeded_client.get('/api/orders', headers=auth).status_code == 403


def test_viewer_can_export_messages_with_audit(seeded_client, seeded_db, headers, viewer_headers):
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    body = {'account':'wx-export','conversation':'chat','name':'客户','kind':'PRIVATE','messages':[{'server_id':'9','sent_at':1796928090,'sender':'p','kind':'text','content':'导出测试'}]}
    cid = post_wechat_import(seeded_client, json=body, headers=headers).json()['id']
    res = seeded_client.get(f'/api/wechat/conversations/{cid}/export', headers=viewer_headers)
    assert res.status_code == 200
    assert res.json()['messages'][0]['content'] == '导出测试'
    assert 'attachment' in res.headers.get('content-disposition', '')
    seeded_db.expire_all()
    assert seeded_db.scalar(select(AuditLog).where(AuditLog.action == AuditAction.WECHAT_EXPORT.value, AuditLog.actor == 'viewer', AuditLog.entity_id == str(cid))) is not None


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
    assert seeded_client.get(f'/api/wechat/conversations/{cid}/messages', headers=auth).status_code == 200
    assert seeded_client.get(f'/api/wechat/conversations/{cid}/export', headers=auth).status_code == 403


def test_conversations_filter_across_all_pages(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name='筛选客户', actor='pytest'); seeded_db.commit()
    for name, kind in [('业务群', 'GROUP'), ('业务私信', 'PRIVATE'), ('其他群', 'GROUP')]:
        created = post_wechat_import(seeded_client, json={'account':'wx-filter','conversation':name,'name':name,'kind':kind,'messages':[]}, headers=headers).json()
        if name == '业务群':
            assert seeded_client.put(f"/api/wechat/conversations/{created['id']}/customers", json={'customer_ids':[customer.id], 'expected_customer_ids':[]}, headers=headers).status_code == 200
    response = seeded_client.get('/api/wechat/conversations', params={'keyword':'业务', 'kind':'GROUP','linked':'true','limit':1}, headers=headers)
    assert response.status_code == 200
    assert response.json()['total'] == 1
    assert response.json()['items'][0]['name'] == '业务群'
    empty = seeded_client.get('/api/wechat/conversations', params={'keyword':'业务', 'kind':'GROUP','linked':'false'}, headers=headers)
    assert empty.json()['total'] == 0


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
    assert next(x for x in viewer_list if x['id']==cid)['can_manage'] is False
    assert next(x for x in employee_list if x['id']==cid)['can_manage'] is True
    linked=seeded_client.put(f'/api/wechat/conversations/{cid}/customers',json={'customer_ids':[], 'expected_customer_ids':[]},headers={'X-Dev-User':'employee'})
    assert linked.status_code==200, linked.text
    denied=seeded_client.put(f'/api/wechat/conversations/{cid}/customers',json={'customer_ids':[], 'expected_customer_ids':[]},headers=viewer_headers)
    assert denied.status_code == 403


def test_custom_manage_permission_still_respects_conversation_owner(seeded_client, seeded_db, headers):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.domain.users import CustomRole, User
    role=CustomRole(code='CUSTOM_WX_MANAGE',name='自定义微信维护',permissions=['wechat.read','wechat.manage','customer.read'],is_active=True,is_deleted=False)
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


def test_message_list_supports_newest_first_with_stable_ties(seeded_client, headers, viewer_headers):
    body = {'account': 'wx-message-order', 'conversation': 'chat', 'name': '排序测试', 'kind': 'PRIVATE', 'messages': [
        {'server_id': 'a', 'sent_at': 100, 'sender': '客户', 'kind': 'text', 'content': '同秒甲'},
        {'server_id': 'b', 'sent_at': 100, 'sender': '客户', 'kind': 'text', 'content': '同秒乙'},
        {'server_id': 'c', 'sent_at': 101, 'sender': '客户', 'kind': 'text', 'content': '较新'},
    ]}
    created = post_wechat_import(seeded_client, json=body, headers=headers)
    assert created.status_code == 201
    path = f"/api/wechat/conversations/{created.json()['id']}/messages"
    legacy = seeded_client.get(path, params={'limit': 3}, headers=viewer_headers)
    assert [row['content'] for row in legacy.json()['items']] == ['同秒甲', '同秒乙', '较新']
    first = seeded_client.get(path, params={'limit': 2, 'offset': 0, 'order': 'desc'}, headers=viewer_headers)
    second = seeded_client.get(path, params={'limit': 2, 'offset': 2, 'order': 'desc'}, headers=viewer_headers)
    assert [row['content'] for row in first.json()['items']] == ['较新', '同秒乙']
    assert [row['content'] for row in second.json()['items']] == ['同秒甲']
    assert first.json()['total'] == second.json()['total'] == 3
    assert seeded_client.get(path, params={'order': 'invalid'}, headers=viewer_headers).status_code == 422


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


def test_conversation_search_filters_once_and_skips_unused_details(seeded_client, seeded_db, headers):
    from sqlalchemy import event

    for i in range(3):
        payload = {
            'account': 'wx-page', 'conversation': f'page-{i}', 'name': f'客户{i}', 'kind': 'PRIVATE',
            'messages': [{'server_id': str(i + 1), 'sent_at': 100 + i, 'sender': 'p', 'kind': 'text',
                          'content': '确认报价' if i < 2 else '其他'}],
        }
        saved = post_wechat_import(seeded_client, json=payload, headers=headers)
        assert saved.status_code == 201, saved.text

    reads = []

    def capture(_conn, _cursor, statement, *_args):
        if statement.lstrip().startswith('SELECT'):
            reads.append(statement)

    def search(keyword, offset):
        reads.clear()
        result = seeded_client.get('/api/wechat/conversations', headers=headers,
                                   params={'message_keyword': keyword, 'limit': 1, 'offset': offset})
        assert result.status_code == 200, result.text
        return result.json()

    engine = seeded_db.get_bind().engine
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        for offset in (0, 1):
            page = search('报价', offset)
            assert page['total'] == 2 and [row['name'] for row in page['items']] == [f'客户{1 - offset}']
            assert sum('FROM wechat_conversations' in sql for sql in reads) == 1
            assert not any('FROM option_sets' in sql for sql in reads)
        for keyword, offset, total in [('无匹配', 0, 0), ('报价', 3, 2)]:
            page = search(keyword, offset)
            assert page['total'] == total and page['items'] == []
            assert not any('FROM wechat_conversation_customers' in sql or 'FROM option_sets' in sql for sql in reads)
    finally:
        event.remove(engine, 'before_cursor_execute', capture)


def test_message_page_reads_total_once_and_orders_timestamp_ties(seeded_client, seeded_db, headers):
    from sqlalchemy import event

    payload = {
        'account': 'wx-page', 'conversation': 'ties', 'name': '同秒消息', 'kind': 'PRIVATE',
        'messages': [{'server_id': str(i), 'sent_at': timestamp, 'sender': 'p', 'kind': 'text', 'content': str(i)}
                     for i, timestamp in enumerate((200, 100, 200), start=1)],
    }
    created = post_wechat_import(seeded_client, json=payload, headers=headers)
    assert created.status_code == 201, created.text
    url = f"/api/wechat/conversations/{created.json()['id']}/messages"
    reads = []

    def capture(_conn, _cursor, statement, *_args):
        if 'FROM wechat_messages' in statement:
            reads.append(statement)

    engine = seeded_db.get_bind().engine
    event.listen(engine, 'before_cursor_execute', capture)
    try:
        for order, offset, expected in [('asc', 0, ['2', '1']), ('asc', 2, ['3']),
                                        ('desc', 0, ['3', '1']), ('desc', 2, ['2']), ('asc', 5, [])]:
            reads.clear()
            response = seeded_client.get(url, params={'order': order, 'offset': offset, 'limit': 2}, headers=headers)
            assert response.status_code == 200, response.text
            page = response.json()
            assert page['total'] == 3 and [row['content'] for row in page['items']] == expected
            if expected:
                assert len(reads) == 1
    finally:
        event.remove(engine, 'before_cursor_execute', capture)
