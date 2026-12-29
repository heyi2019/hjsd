"""WECHAT-01 微信会话目录筛选和分页。"""
from wechat_test_support import grant_viewer_conversation_access, post_wechat_import
import pytest
from app.customers.profiles.customer_ops.writes import create_customer


pytestmark = pytest.mark.db


def test_conversation_list_is_paginated_and_available_to_all_roles(seeded_client, headers, viewer_headers):
    """显式授权全量查看后，经营查看人可分页检索跨归属会话。"""
    grant_viewer_conversation_access(seeded_client, headers)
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
    grant_viewer_conversation_access(seeded_client, headers)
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


def test_customer_filter_requires_customer_read_and_respects_owner_scope(seeded_client, seeded_db, headers):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.domain.users import CustomRole, User
    role=CustomRole(code='CUSTOM_WX_SCOPE',name='微信客户范围',permissions=['wechat.read','wechat.read.all','customer.read'],is_active=True,is_deleted=False)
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
