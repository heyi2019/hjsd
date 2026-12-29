"""WECHAT-01 微信消息读取、排序与导出。"""
from wechat_test_support import grant_viewer_conversation_access, post_wechat_import
import pytest
from sqlalchemy import select


pytestmark = pytest.mark.db


def test_pagination_and_viewer_read_are_audited(seeded_client, seeded_db, headers, viewer_headers):
    grant_viewer_conversation_access(seeded_client, headers)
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


def test_evidence_message_lookup_checks_conversation_and_audits(seeded_client, seeded_db, headers, viewer_headers):
    grant_viewer_conversation_access(seeded_client, headers)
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
    """普通预设只读本人且不可导出，管理员可跨归属，自定义导出不扩大读取范围。"""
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
        if role != "ADMIN":
            assert result.status_code == 404, (role, result.text)
            assert seeded_client.get(f'/api/wechat/conversations/{cid}/export', headers=auth).status_code == (404 if role == "CUSTOM_WECHAT_TEST" else 403)
            from app.domain.wechat import WechatConversation
            user = seeded_db.scalar(select(User).where(User.username == f'wx_role_{i}'))
            seeded_db.get(WechatConversation, cid).owner_id = user.id
            seeded_db.commit()
            result = seeded_client.get(f'/api/wechat/conversations/{cid}/messages', headers=auth)
            assert seeded_client.get(f'/api/wechat/conversations/{cid}/export', headers=auth).status_code == (200 if role == "CUSTOM_WECHAT_TEST" else 403)
        assert result.status_code == 200, (role, result.text)
        assert result.json()['items'][0]['content'] == '测试消息'
        if role == 'CUSTOM_WECHAT_TEST':
            assert seeded_client.get('/api/orders', headers=auth).status_code == 403


def test_viewer_can_export_messages_with_audit(seeded_client, seeded_db, headers, viewer_headers):
    """经营查看人默认禁止导出，另授全量和导出后核对下载与审计。"""
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    body = {'account':'wx-export','conversation':'chat','name':'客户','kind':'PRIVATE','messages':[{'server_id':'9','sent_at':1796928090,'sender':'p','kind':'text','content':'导出测试'}]}
    cid = post_wechat_import(seeded_client, json=body, headers=headers).json()['id']
    assert seeded_client.get(f'/api/wechat/conversations/{cid}/export', headers=viewer_headers).status_code == 403
    grant_viewer_conversation_access(seeded_client, headers, export=True)
    res = seeded_client.get(f'/api/wechat/conversations/{cid}/export', headers=viewer_headers)
    assert res.status_code == 200
    assert res.json()['messages'][0]['content'] == '导出测试'
    assert 'attachment' in res.headers.get('content-disposition', '')
    seeded_db.expire_all()
    assert seeded_db.scalar(select(AuditLog).where(AuditLog.action == AuditAction.WECHAT_EXPORT.value, AuditLog.actor == 'viewer', AuditLog.entity_id == str(cid))) is not None


def test_message_list_supports_newest_first_with_stable_ties(seeded_client, headers, viewer_headers):
    grant_viewer_conversation_access(seeded_client, headers)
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
