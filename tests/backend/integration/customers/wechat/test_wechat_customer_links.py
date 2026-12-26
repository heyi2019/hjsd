"""WECHAT-01 微信客户关联和合并并发。"""
from wechat_test_support import post_wechat_import
import pytest
from sqlalchemy import select
from app.customers.profiles.customer_ops.writes import create_customer
from app.domain.parties import Customer


pytestmark = pytest.mark.db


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
