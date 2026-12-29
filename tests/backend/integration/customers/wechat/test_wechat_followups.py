"""WECHAT-01 微信人工跟进：状态配置、客户范围和并发写入。"""
from wechat_test_support import post_wechat_import
import pytest
from sqlalchemy import event, select

from app.customers.profiles.customer_ops.writes import create_customer
from app.domain.options import OptionSet

pytestmark = pytest.mark.db
CODE = 'WECHAT_FOLLOWUP_STATUS'


@pytest.fixture
def followup_context(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor='pytest')
    source = create_customer(seeded_db, display_name='客户甲', actor='pytest')
    target = create_customer(seeded_db, display_name='客户乙', actor='pytest')
    other = create_customer(seeded_db, display_name='未关联客户', actor='pytest')
    seeded_db.commit()
    response = post_wechat_import(seeded_client, headers=headers,
        json={'account':'wx-followup','conversation':'group','name':'交易群','kind':'GROUP','messages':[]})
    assert response.status_code == 201
    cid = response.json()['id']
    linked = seeded_client.put(f'/api/wechat/conversations/{cid}/customers', headers=headers,
        json={'customer_ids':[source.id, target.id], 'expected_customer_ids':[]})
    assert linked.status_code == 200
    return seeded_client, seeded_db, headers, cid, source.id, target.id, other.id


def add_status(client, headers, label):
    response = client.post(f'/api/option-sets/{CODE}/items', headers=headers, json={'label':label})
    assert response.status_code == 201, response.text
    return next(item['value'] for item in response.json()['options'] if item['label'] == label)


def post_followup(client, headers, cid, key, **payload):
    return client.post(f'/api/wechat/conversations/{cid}/followups', headers={**headers,'Idempotency-Key':key}, json=payload)


def test_followup_status_dictionary_is_configurable_without_overwriting_existing_values(seeded_db, seeded_client, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor='pytest'); seeded_db.flush()
    initial = seeded_client.get(f'/api/option-sets/{CODE}', headers=headers)
    assert initial.status_code == 200 and initial.json()['options'] == []
    value = add_status(seeded_client, headers, '待跟进')
    current = seeded_client.get(f'/api/option-sets/{CODE}', headers=headers).json()['options']
    assert seeded_client.put(f'/api/option-sets/{CODE}', headers=headers, json={'options':[], 'expected_options':current}).status_code == 422
    disabled = [{**current[0], 'label':'待联系', 'disabled':True}]
    changed = seeded_client.put(f'/api/option-sets/{CODE}', headers=headers, json={'options':disabled, 'expected_options':current})
    assert changed.status_code == 200 and changed.json()['options'][0]['value'] == value
    stale = seeded_client.put(f'/api/option-sets/{CODE}', headers=headers, json={'options':current, 'expected_options':current})
    assert stale.status_code == 409
    seed_catalog(seeded_db, actor='pytest'); seeded_db.flush()
    assert seeded_client.get(f'/api/option-sets/{CODE}', headers=headers).json()['options'] == disabled


def test_followups_are_manual_customer_scoped_append_only_and_idempotent(followup_context):
    client, db, headers, cid, a, b, other = followup_context
    code = add_status(client, headers, '待跟进')
    first = post_followup(client, headers, cid, 'first', customer_id=a, expected_latest_id=None,
                          change_status=True, status_code=code, note='准备联系')
    assert first.status_code == 201, first.text
    first_id = first.json()['id']
    replay = post_followup(client, headers, cid, 'first', customer_id=a, expected_latest_id=None,
                           change_status=True, status_code=code, note='准备联系')
    assert replay.status_code == 201 and replay.json() == first.json()
    conflict = post_followup(client, headers, cid, 'first', customer_id=a, expected_latest_id=None,
                             change_status=True, status_code=code, note='不同内容')
    assert conflict.status_code == 409
    stale = post_followup(client, headers, cid, 'stale', customer_id=a, expected_latest_id=None,
                          change_status=False, note='旧页面')
    assert stale.status_code == 409
    second = post_followup(client, headers, cid, 'second', customer_id=a, expected_latest_id=first_id,
                           change_status=False, note='已联系')
    assert second.status_code == 201 and second.json()['status_code'] == code
    general = post_followup(client, headers, cid, 'general', expected_latest_id=None, change_status=False, note='会话级记录')
    assert general.status_code == 201 and general.json()['customer_id'] is None
    assert post_followup(client, headers, cid, 'b', customer_id=b, expected_latest_id=None,
                         change_status=True, status_code=code, note='客户乙').status_code == 201
    assert post_followup(client, headers, cid, 'other', customer_id=other, expected_latest_id=None,
                         change_status=False, note='未关联').status_code == 422
    latest = client.get(f'/api/wechat/customers/{a}/latest-followup', headers=headers)
    assert latest.status_code == 200
    assert latest.json()['id'] == second.json()['id'] and latest.json()['conversation_id'] == cid
    assert client.get(f'/api/wechat/customers/{other}/latest-followup', headers=headers).json() is None
    history = client.get(f'/api/wechat/conversations/{cid}/followups', params={'customer_id':a}, headers=headers).json()
    assert history['total'] == 2 and history['latest_id'] == second.json()['id']
    assert [item['note'] for item in history['items']] == ['已联系', '准备联系']
    assert history['current_status_code'] == code and history['current_status_label'] == '待跟进'
    older = client.get(f'/api/wechat/conversations/{cid}/followups', params={'customer_id':a, 'limit':1, 'offset':1}, headers=headers).json()
    assert older['total'] == 2 and older['latest_id'] == second.json()['id'] and older['items'][0]['id'] == first_id
    assert client.get(f'/api/wechat/conversations/{cid}/followups', headers=headers).json()['total'] == 1
    assert client.get(f'/api/wechat/conversations/{cid}/followups', params={'customer_id':b}, headers=headers).json()['total'] == 1

    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    db.expire_all()
    audit = db.scalar(select(AuditLog).where(AuditLog.entity_type == 'wechat_followup', AuditLog.entity_id == str(first_id)))
    assert audit and audit.action == AuditAction.WECHAT_FOLLOWUP_CREATE.value
    assert '准备联系' not in repr((audit.before_json, audit.after_json, audit.reason))


def test_followup_status_disable_preserves_history_and_rejects_new_assignments(followup_context):
    client, _db, headers, cid, a, b, _ = followup_context
    code = add_status(client, headers, '待联系')
    first = post_followup(client, headers, cid, 'one', customer_id=a, expected_latest_id=None,
                          change_status=True, status_code=code, note='已记录').json()
    options = client.get(f'/api/option-sets/{CODE}', headers=headers).json()['options']
    changed = [{**options[0], 'label':'后续联系', 'disabled':True}]
    assert client.put(f'/api/option-sets/{CODE}', headers=headers, json={'options':changed,'expected_options':options}).status_code == 200
    rejected = post_followup(client, headers, cid, 'disabled', customer_id=b, expected_latest_id=None,
                             change_status=True, status_code=code, note='不能选停用项')
    assert rejected.status_code == 422
    kept = post_followup(client, headers, cid, 'keep', customer_id=a, expected_latest_id=first['id'],
                         change_status=False, note='补充')
    assert kept.status_code == 201 and kept.json()['status_code'] == code
    history = client.get(f'/api/wechat/conversations/{cid}/followups', params={'customer_id':a}, headers=headers).json()
    assert history['items'][-1]['status_label'] == '待联系'
    assert history['current_status_label'] == '后续联系'
    deleted = client.put(f'/api/option-sets/{CODE}', headers=headers, json={'options':[], 'expected_options':changed})
    assert deleted.status_code == 422


def test_followup_history_remains_traceable_after_customer_merge(followup_context, merge_payload):
    client, _db, headers, cid, source, target, _ = followup_context
    code = add_status(client, headers, '待联系')
    old = post_followup(client, headers, cid, 'old', customer_id=source, expected_latest_id=None,
                        change_status=True, status_code=code, note='来源历史').json()
    merged = client.post(f'/api/customers/{source}/merge', headers=headers, json=merge_payload(source, target, '重复'))
    assert merged.status_code == 200, merged.text
    result = client.get(f'/api/wechat/conversations/{cid}/followups', params={'customer_id':target}, headers=headers)
    assert result.status_code == 200
    history = result.json()
    assert history['total'] == 1 and history['items'][0]['id'] == old['id']
    assert history['items'][0]['customer_id'] == source
    assert history['latest_id'] is None and history['current_status_code'] is None
    from app.domain.parties import Customer
    assert history['items'][0]['source_customer_no'] == _db.get(Customer, source).customer_no
    profile = f'/api/wechat/customers/{target}'
    assert client.get(profile + '/followups', headers=headers).json()['items'] == history['items']
    assert client.get(profile + '/latest-followup', headers=headers).json() == history['items'][0]
    new = post_followup(client, headers, cid, 'new', customer_id=target, expected_latest_id=None,
                        change_status=False, note='合并后跟进')
    assert new.status_code == 201 and new.json()['status_code'] is None


def test_followup_list_filters_do_not_mix_conversation_and_customer_states(followup_context):
    client, _db, headers, cid, a, _b, _other = followup_context
    code = add_status(client, headers, '待联系')
    customer = post_followup(client, headers, cid, 'customer', customer_id=a, expected_latest_id=None,
                            change_status=True, status_code=code, note='客户状态')
    assert customer.status_code == 201
    def listing(**params):
        result = client.get('/api/wechat/conversations', headers=headers, params=params)
        assert result.status_code == 200, result.text
        return result.json()
    assert listing(followup_state='SET')['total'] == 0
    assert listing(followup_state='UNRECORDED')['items'][0]['id'] == cid
    scoped = listing(customer_id=a, followup_status=code)
    assert scoped['total'] == 1 and scoped['items'][0]['latest_followup']['customer_id'] == a
    general = post_followup(client, headers, cid, 'general', expected_latest_id=None, change_status=False, note='会话级记录')
    assert general.status_code == 201
    assert listing(followup_state='UNSET')['items'][0]['id'] == cid
    assert listing(followup_state='UNRECORDED')['total'] == 0
    changed = post_followup(client, headers, cid, 'set', expected_latest_id=general.json()['id'],
                           change_status=True, status_code=code)
    assert changed.status_code == 201
    assert listing(followup_state='SET', followup_status=code)['items'][0]['id'] == cid
    invalid = client.get('/api/wechat/conversations', headers=headers, params={'followup_state':'UNSET','followup_status':code})
    assert invalid.status_code == 422


def test_followup_permissions_require_owner_and_visible_customer(followup_context):
    from app.core.security import CurrentUser, stored_grants
    from app.core.tokens import build_access_token
    from app.domain.users import CustomRole, User
    client, db, headers, cid, a, _b, _other = followup_context
    role = CustomRole(code='CUSTOM_FOLLOWUP_SCOPE', name='跟进范围', permissions=['wechat.read','wechat.manage','customer.read'], is_active=True, is_deleted=False)
    owner = User(username='followup_owner', display_name='维护人', password_hash='x', role=role.code, owner_scope='SELF', pool_ids=[], team_ids=[], is_active=True)
    other = User(username='followup_other', display_name='其他人', password_hash='x', role=role.code, owner_scope='SELF', pool_ids=[], team_ids=[], is_active=True)
    db.add_all([role,owner,other]); db.flush()
    own_customer = create_customer(db, display_name='本人员工客户', actor='pytest', owner_id=owner.id)
    hidden_customer = create_customer(db, display_name='他人员工客户', actor='pytest', owner_id=other.id)
    own_id, hidden_id = own_customer.id, hidden_customer.id
    db.commit()
    auth = {'Authorization':'Bearer '+build_access_token(CurrentUser(id=owner.id,username=owner.username,roles=(role.code,)))}
    imported = post_wechat_import(client, headers=auth,
        json={'account':'wx-own','conversation':'own','name':'自己的会话','kind':'GROUP','messages':[]})
    own_conv = imported.json()['id']
    linked = client.put(f'/api/wechat/conversations/{own_conv}/customers', headers=headers,
                        json={'customer_ids':[own_id,hidden_id], 'expected_customer_ids':[]})
    assert linked.status_code == 200
    code = add_status(client, headers, '敏感客户状态')
    hidden = post_followup(client, headers, own_conv, 'hidden-admin', customer_id=hidden_id,
                           expected_latest_id=None, change_status=True, status_code=code, note='不公开的客户跟进')
    assert hidden.status_code == 201
    assert post_followup(client, auth, own_conv, 'manage-only', expected_latest_id=None,
                         change_status=False, note='只有管理权限').status_code == 403
    role.permissions = ['wechat.read', 'wechat.read.all', 'wechat.followup', 'customer.read']
    db.commit()
    row = next(item for item in client.get('/api/wechat/conversations', headers=auth).json()['items'] if item['id'] == own_conv)
    assert row['can_followup'] and not row['can_manage']
    assert post_followup(client, auth, own_conv, 'own', customer_id=own_id, expected_latest_id=None,
                         change_status=False, note='本客户').status_code == 201
    assert post_followup(client, auth, own_conv, 'hidden', customer_id=hidden_id, expected_latest_id=None,
                         change_status=False, note='不应写入').status_code == 404
    assert client.get(f'/api/wechat/conversations/{own_conv}/followups', params={'customer_id':hidden_id}, headers=auth).status_code == 404
    assert client.get('/api/wechat/conversations', params={'customer_id':hidden_id, 'followup_state':'SET'}, headers=auth).status_code == 404
    assert client.get('/api/wechat/conversations', params={'followup_state':'SET'}, headers=auth).json()['total'] == 0
    assert post_followup(client, auth, cid, 'foreign', customer_id=a, expected_latest_id=None,
                         change_status=False, note='不应写他人会话').status_code == 403
    assert client.get(f'/api/wechat/customers/{hidden_id}/latest-followup', headers=auth).status_code == 404
    client.put(f'/api/wechat/conversations/{cid}/customers', headers=headers,
               json={'customer_ids':[a, _b, own_id], 'expected_customer_ids':[a, _b]}).raise_for_status()
    post_followup(client, headers, cid, 'other-owner', customer_id=own_id, expected_latest_id=None,
                  change_status=False, note='仅管理员可见').raise_for_status()
    role.permissions = stored_grants(['wechat.read', 'customer.read'])
    db.commit()
    assert client.get(f'/api/wechat/customers/{own_id}/latest-followup', headers=auth).json()['note'] == '本客户'
    assert client.get(f'/api/wechat/customers/{own_id}/latest-followup', headers=headers).json()['note'] == '仅管理员可见'
    role.permissions = ['wechat.read']; db.commit()
    assert client.get(f'/api/wechat/customers/{own_id}/latest-followup', headers=auth).status_code == 403
    assert client.get(f'/api/wechat/conversations/{own_conv}/followups', headers=auth).status_code == 200
    assert client.get(f'/api/wechat/conversations/{own_conv}/followups', params={'customer_id':own_id}, headers=auth).status_code == 403
    assert post_followup(client, auth, own_conv, 'revoked', expected_latest_id=None,
                         change_status=False, note='无维护权限').status_code == 403


def test_followup_option_writes_require_wechat_manage(followup_context):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.domain.users import CustomRole, User
    client, db, headers, _cid, _a, _b, _other = followup_context
    role = CustomRole(code='CUSTOM_FOLLOWUP_SETTINGS', name='仅设置管理', permissions=['option-set.manage'], is_active=True, is_deleted=False)
    user = User(username='followup_settings', display_name='设置角色', password_hash='x', role=role.code, owner_scope='SELF', pool_ids=[], team_ids=[], is_active=True)
    db.add_all([role,user]); db.commit()
    auth = {'Authorization':'Bearer '+build_access_token(CurrentUser(id=user.id,username=user.username,roles=(role.code,)))}
    assert client.post(f'/api/option-sets/{CODE}/items', headers=auth, json={'label':'无权新增'}).status_code == 403
    assert client.put(f'/api/option-sets/{CODE}', headers=auth, json={'options':[], 'expected_options':[]}).status_code == 403
    assert add_status(client, headers, '正常新增')


@pytest.mark.parametrize('reserved', ['__KEEP__', '__CLEAR__'])
def test_followup_rejects_reserved_codes_even_if_legacy_data_contains_them(followup_context, reserved):
    client, db, headers, cid, _a, _b, _other = followup_context
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE))
    row.options = [{'value':reserved, 'label':'旧保留编码'}]; db.flush()
    result = post_followup(client, headers, cid, 'reserved-'+reserved, expected_latest_id=None,
                           change_status=True, status_code=reserved)
    assert result.status_code == 422
    assert client.get('/api/wechat/conversations', headers=headers, params={'followup_status':reserved}).status_code == 422
    updated = client.put(f'/api/option-sets/{CODE}', headers=headers,
                         json={'options':[{'value':reserved, 'label':'篡改'}],
                               'expected_options':[{'value':reserved, 'label':'旧保留编码'}]})
    assert updated.status_code == 422


def test_merged_customer_history_honors_source_customer_scope(followup_context, merge_payload):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.domain.parties import Customer
    from app.domain.users import CustomRole, User
    client, db, headers, cid, source, target, _ = followup_context
    role = CustomRole(code='CUSTOM_FOLLOWUP_MERGE', name='跟进范围', permissions=['wechat.read','wechat.read.all','customer.read'], is_active=True, is_deleted=False)
    owner = User(username='followup_target_owner', display_name='目标负责人', password_hash='x', role=role.code, owner_scope='SELF', pool_ids=[], team_ids=[], is_active=True)
    other = User(username='followup_source_owner', display_name='来源负责人', password_hash='x', role=role.code, owner_scope='SELF', pool_ids=[], team_ids=[], is_active=True)
    db.add_all([role,owner,other]); db.flush()
    db.get(Customer, source).owner_id = other.id
    db.get(Customer, target).owner_id = owner.id
    db.commit()
    old = post_followup(client, headers, cid, 'private-source', customer_id=source, expected_latest_id=None,
                        change_status=False, note='来源客户范围外记录')
    assert old.status_code == 201
    assert client.post(f'/api/customers/{source}/merge', headers=headers, json=merge_payload(source, target, '重复')).status_code == 200
    auth = {'Authorization':'Bearer '+build_access_token(CurrentUser(id=owner.id,username=owner.username,roles=(role.code,)))}
    target_history = client.get(f'/api/wechat/conversations/{cid}/followups', params={'customer_id':target}, headers=auth)
    assert target_history.status_code == 200 and target_history.json()['items'] == []
    assert client.get(f'/api/wechat/customers/{target}/followups', headers=auth).json()['total'] == 0
    assert client.get(f'/api/wechat/customers/{target}/latest-followup', headers=auth).json() is None
    assert client.get(f'/api/wechat/conversations/{cid}/followups', params={'customer_id':source}, headers=auth).status_code == 404
    assert client.get(f'/api/wechat/conversations/{cid}/followups', params={'customer_id':target}, headers=headers).json()['items'][0]['id'] == old.json()['id']


def test_followup_write_rolls_back_record_and_idempotency_when_audit_fails(followup_context, monkeypatch):
    import app.customers.wechat.followups.followup_router as followups
    from app.domain.foundation import IdempotencyRecord
    from app.domain.wechat import WechatFollowup
    client, db, headers, cid, _a, _b, _other = followup_context
    db.commit()
    monkeypatch.setattr(followups, 'record_audit', lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError('审计失败')))
    with pytest.raises(RuntimeError, match='审计失败'):
        post_followup(client, headers, cid, 'audit-failure', expected_latest_id=None, change_status=False, note='记录')
    db.rollback()
    assert db.scalar(select(WechatFollowup.id).where(WechatFollowup.conversation_id == cid)) is None
    assert db.scalar(select(IdempotencyRecord.id).where(IdempotencyRecord.key == 'audit-failure')) is None


@pytest.fixture
def followup_concurrent_factory(v1_engine):
    from uuid import uuid4
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.domain.base import Base
    name = f'heijin_followup_race_test_{uuid4().hex}'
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


@pytest.mark.parametrize('same_key', [True, False])
def test_followup_concurrent_idempotency_and_stale_conflict(followup_concurrent_factory, same_key):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from sqlalchemy import func
    from app.core.errors import Conflict
    from app.core.security import DEV_USERS
    from app.customers.wechat.followups.followup_router import FollowupInput, create_followup
    from app.domain.foundation import AuditLog, IdempotencyRecord
    from app.domain.wechat import WechatConversation, WechatFollowup

    factory = followup_concurrent_factory
    with factory.begin() as db:
        item = WechatConversation(owner_id=1, account='wx', source_id='chat', name='测试', kind='PRIVATE')
        db.add(item); db.flush(); cid = item.id
    barrier = Barrier(2)
    def submit(index):
        with factory() as db:
            barrier.wait(timeout=10)
            try:
                response = create_followup(cid, FollowupInput(expected_latest_id=None, change_status=False, note='同一内容'),
                                           db, DEV_USERS['admin'], 'same-key' if same_key else f'key-{index}')
                db.commit()
                return ('ok', response['id'])
            except Conflict:
                db.rollback()
                return ('conflict', None)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(submit, range(2)))
    if same_key:
        assert results[0][0] == results[1][0] == 'ok' and results[0][1] == results[1][1]
    else:
        assert sorted(item[0] for item in results) == ['conflict', 'ok']
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(WechatFollowup)) == 1
        assert db.scalar(select(func.count()).select_from(AuditLog).where(AuditLog.entity_type == 'wechat_followup')) == 1
        assert db.scalar(select(func.count()).select_from(IdempotencyRecord)) == 1


def test_local_followup_patch_is_read_only_by_default_and_preserves_existing_data(followup_concurrent_factory, monkeypatch, tmp_path):
    from sqlalchemy import inspect, text
    from scripts.maintenance.ensure_wechat_followups import ensure_schema
    # 本测试仅放宽目标名称限制，实际数据库为夹具创建的隔离临时库。
    monkeypatch.setattr('scripts.maintenance.ensure_wechat_followups.validate_local_dev_url', lambda value: None)
    backup = tmp_path / 'test.dump'
    backup.write_bytes(b'PGDMP-test-marker')  # 仅测试接口门禁，实际备份须单独验证可恢复。
    engine = followup_concurrent_factory.kw['bind']
    with engine.begin() as connection:
        connection.execute(text('CREATE TABLE alembic_version (version_num VARCHAR(32) PRIMARY KEY)'))
        connection.execute(text("INSERT INTO alembic_version VALUES ('0014')"))
        connection.execute(text('DROP TABLE wechat_followups'))
        connection.execute(text("INSERT INTO option_sets (code,label,\"group\",editable,options,created_by,updated_by) VALUES ('WECHAT_FOLLOWUP_STATUS','状态','CUSTOMER',true,CAST('[{\"value\":\"custom_01\",\"label\":\"待联系\"}]' AS json),'test','test')"))
        connection.execute(text("INSERT INTO custom_roles (code,name,permissions,is_active,is_deleted) VALUES ('CUSTOM_PATCH','自定义',CAST('[\"customer.read\"]' AS json),true,false)"))
    result = ensure_schema(engine, apply=False)
    assert result['table'] == 'missing' and not inspect(engine).has_table('wechat_followups')
    assert ensure_schema(engine, apply=True, backup=backup)['table'] == 'created'
    with engine.begin() as connection:
        cid=connection.scalar(text("INSERT INTO wechat_conversations (owner_id,account,source_id,name,kind,created_by,updated_by) VALUES (1,'wx','c','会话','PRIVATE','test','test') RETURNING id"))
        connection.execute(text("INSERT INTO wechat_followups (conversation_id,status_code,status_label_snapshot,note,actor_user_id,created_by) VALUES (:cid,'custom_01','待联系','保留',1,'test')"), {'cid':cid})
    assert ensure_schema(engine, apply=True, backup=backup)['table'] == 'present'
    with engine.connect() as connection:
        assert connection.scalar(text('SELECT note FROM wechat_followups')) == '保留'
        assert connection.scalar(text("SELECT options FROM option_sets WHERE code='WECHAT_FOLLOWUP_STATUS'")) == [{'value':'custom_01','label':'待联系'}]
        assert connection.scalar(text("SELECT permissions FROM custom_roles WHERE code='CUSTOM_PATCH'")) == ['customer.read']
        assert connection.scalar(text('SELECT version_num FROM alembic_version')) == '0014'


@pytest.mark.parametrize('problem', ['reserved', 'schema', 'version'])
def test_local_followup_patch_stops_on_conflict_without_modification(followup_concurrent_factory, problem, monkeypatch, tmp_path):
    from sqlalchemy import inspect, text
    from scripts.maintenance.ensure_wechat_followups import ensure_schema
    monkeypatch.setattr('scripts.maintenance.ensure_wechat_followups.validate_local_dev_url', lambda value: None)
    backup = tmp_path / 'test.dump'
    backup.write_bytes(b'PGDMP-test-marker')
    engine = followup_concurrent_factory.kw['bind']
    with engine.begin() as connection:
        connection.execute(text('CREATE TABLE alembic_version (version_num VARCHAR(32) PRIMARY KEY)'))
        connection.execute(text("INSERT INTO alembic_version VALUES (:version)"), {'version':'0013' if problem == 'version' else '0014'})
        connection.execute(text('DROP TABLE wechat_followups'))
        if problem == 'schema': connection.execute(text('CREATE TABLE wechat_followups (id INTEGER PRIMARY KEY)'))
        if problem == 'reserved':
            connection.execute(text("INSERT INTO option_sets (code,label,\"group\",editable,options,created_by,updated_by) VALUES ('WECHAT_FOLLOWUP_STATUS','状态','CUSTOMER',true,CAST('[{\"value\":\"__KEEP__\",\"label\":\"旧配置\"}]' AS json),'test','test')"))
    with pytest.raises(ValueError): ensure_schema(engine, apply=True, backup=backup)
    with engine.connect() as connection:
        assert connection.scalar(text('SELECT version_num FROM alembic_version')) == ('0013' if problem == 'version' else '0014')
        if problem == 'schema': assert [column['name'] for column in inspect(connection).get_columns('wechat_followups')] == ['id']
        else: assert not inspect(connection).has_table('wechat_followups')
        if problem == 'reserved': assert connection.scalar(text("SELECT options FROM option_sets WHERE code='WECHAT_FOLLOWUP_STATUS'")) == [{'value':'__KEEP__','label':'旧配置'}]


def test_wechat_scope_applies_to_list_messages_followups_and_exports(followup_context):
    client, _, admin, cid, *_ = followup_context
    viewer = {"X-Dev-User": "viewer"}
    path = "/api/wechat/conversations"
    for extra, allowed in [([], False), (["wechat.read.team"], False), (["wechat.read.all"], True), ([], False)]:
        configured = client.put("/api/roles/VIEWER", headers=admin, json={
            "name": "会话范围验收", "permissions": ["wechat.read", "wechat.export", *extra],
        })
        assert configured.status_code == 200, configured.text
        page = client.get(path, headers=viewer, params={"conversation_id": cid})
        assert page.status_code == 200, page.text
        assert bool(page.json()["items"]) is allowed
        for action in ("messages", "followups", "export"):
            result = client.get(f"{path}/{cid}/{action}", headers=viewer)
            assert result.status_code == (200 if allowed else 404), (action, result.text[:128])


def test_team_wechat_read_follows_active_membership_on_existing_session(followup_context):
    from app.core.security import CurrentUser, stored_grants
    from app.core.tokens import build_access_token
    from app.domain.users import CustomRole, User
    from app.domain.wechat import WechatConversation

    client, db, admin, cid, *_ = followup_context
    team = client.post("/api/teams", headers=admin, json={"name": "微信小组"}).json()
    owner = db.get(User, db.get(WechatConversation, cid).owner_id)
    owner.team_ids = [team["id"]]
    role = CustomRole(code="CUSTOM_WECHAT_TEAM", name="团队会话", permissions=stored_grants(
        ["wechat.read", "wechat.read.team"]))
    user = User(username="wechat_team_member", display_name="同团队成员", password_hash="x", role=role.code,
                owner_scope="ALL", team_ids=[team["id"]], pool_ids=[], is_active=True)
    db.add_all([role, user])
    db.commit()
    actor = CurrentUser(id=user.id, username=user.username, roles=(role.code,))
    auth = {"Authorization": "Bearer " + build_access_token(actor)}
    url = f"/api/wechat/conversations/{cid}"
    assert client.get(url + "/messages", headers=auth).status_code == 200
    assert client.get(url + "/export", headers=auth).status_code == 403
    assert client.patch("/api/teams/" + str(team["id"]), headers=admin, json={"is_active": False}).status_code == 200
    assert client.get(url + "/messages", headers=auth).status_code == 403


def test_customer_followup_pages_include_visible_lead_and_conversation(followup_context):
    client, _, headers, cid, customer, other, _ = followup_context
    lead = client.post("/api/leads", headers=headers, json={
        "customer_id": customer, "request_type": "FIND_ACCOUNT", "target": "查看来源",
    }).json()
    result = client.post(f"/api/leads/{lead['id']}/followups", headers={**headers, "Idempotency-Key": "history-lead"},
                         json={"expected_revision": lead["revision"], "note": "需求预算"})
    assert result.status_code == 201, result.text
    assert post_followup(client, headers, cid, "history-chat", customer_id=customer, expected_latest_id=None,
                         note="微信回访", change_status=False).status_code == 201
    assert post_followup(client, headers, cid, "other-chat", customer_id=other, expected_latest_id=None,
                         note="另一个客户", change_status=False).status_code == 201
    base = f"/api/wechat/customers/{customer}"
    pages = [client.get(base + "/followups", headers=headers, params={"limit": 1, "offset": i}).json() for i in (0, 1)]
    assert [page["total"] for page in pages] == [2, 2]
    latest, earlier = [page["items"][0] for page in pages]
    assert latest == client.get(base + "/latest-followup", headers=headers).json()
    assert latest["created_at"] >= earlier["created_at"]
    sources = {row["note"]: row for row in (latest, earlier)}
    assert sources["需求预算"]["lead_id"] == lead["id"]
    assert sources["微信回访"]["conversation_id"] == cid


@pytest.fixture
def scoped_wechat_owner(followup_context):
    """会话属于本人，已关联的两位客户只有一位归本人。"""
    from app.core.security import CurrentUser, stored_grants
    from app.core.tokens import build_access_token
    from app.domain.parties import Customer
    from app.domain.users import CustomRole, User
    from app.domain.wechat import WechatConversation

    client, db, admin, cid, own, hidden, new = followup_context
    role = CustomRole(code="CUSTOM_CHAT_OWNER", name="会话维护", permissions=[], is_active=True, is_deleted=False)
    owner = User(username="chat_owner", display_name="会话维护人", password_hash="x", role=role.code,
                 owner_scope="SELF", pool_ids=[], team_ids=[], is_active=True)
    db.add_all([role, owner])
    db.flush()
    db.get(WechatConversation, cid).owner_id = owner.id
    for customer_id in (own, new):
        db.get(Customer, customer_id).owner_id = owner.id

    def authorize(*grants):
        role.permissions = stored_grants(["audit.read", *grants])
        db.commit()
        token = build_access_token(CurrentUser(id=owner.id, username=owner.username, roles=(role.code,)))
        return {"Authorization": "Bearer " + token}

    return client, admin, authorize, cid, own, hidden, new


@pytest.mark.parametrize("can_read", [False, True])
def test_wechat_link_scope_filters_directory_export_and_audit(scoped_wechat_owner, can_read):
    client, admin, authorize, cid, own, hidden, _ = scoped_wechat_owner
    auth = authorize("wechat.read", "wechat.export", *(["customer.read"] if can_read else []))
    path = "/api/wechat/conversations"
    expected = [own] if can_read else []
    assert client.get(path, headers=auth).json()["items"][0]["customer_ids"] == expected
    assert client.get(f"{path}/{cid}/export", headers=auth).json()["conversation"]["customer_ids"] == expected
    params = {"action": "WECHAT_CUSTOMER_LINK", "entity_id": str(cid)}
    logs = client.get("/api/audit-logs", headers=auth, params=params).json()["items"]
    assert logs[0]["after"]["customer_ids"] == expected
    full = client.get("/api/audit-logs", headers=admin, params=params).json()["items"]
    assert full[0]["after"]["customer_ids"] == [own, hidden]


def test_wechat_link_scope_requires_read_even_for_removal(scoped_wechat_owner):
    client, admin, authorize, cid, own, hidden, _ = scoped_wechat_owner
    auth = authorize("wechat.read", "wechat.manage")
    path = f"/api/wechat/conversations/{cid}/customers"
    result = client.put(path, headers=auth, json={"customer_ids": [], "expected_customer_ids": [own, hidden]})
    assert result.status_code == 403
    assert client.get("/api/wechat/conversations", headers=admin).json()["items"][0]["customer_ids"] == [own, hidden]


def test_wechat_link_scope_saves_only_visible_changes_and_retains_concurrent_check(scoped_wechat_owner):
    client, admin, authorize, cid, own, hidden, new = scoped_wechat_owner
    auth = authorize("wechat.read", "wechat.manage", "customer.read")
    root = "/api/wechat/conversations"
    path = f"{root}/{cid}/customers"
    assert client.put(path, headers=auth, json={"customer_ids": [own], "expected_customer_ids": [own, hidden]}).status_code == 409
    payload = {"customer_ids": [new], "expected_customer_ids": [own]}
    result = client.put(path, headers=auth, json=payload)
    assert result.status_code == 200 and result.json()["customer_ids"] == [new]
    assert client.put(path, headers=auth, json=payload).status_code == 409
    assert client.get(root, headers=admin).json()["items"][0]["customer_ids"] == [hidden, new]
    assert client.put(path, headers=auth, json={"customer_ids": [], "expected_customer_ids": [new]}).status_code == 200
    assert client.get(root, headers=auth, params={"linked": True}).json()["total"] == 0
    assert client.get(root, headers=admin).json()["items"][0]["customer_ids"] == [hidden]


def test_wechat_followup_audit_respects_both_scopes_in_rows_candidates_and_stats(scoped_wechat_owner):
    client, admin, authorize, cid, own, hidden, _ = scoped_wechat_owner
    authorize()
    ids = []
    for customer in (None, own, hidden):
        saved = post_followup(client, admin, cid, f"audit-{customer}", customer_id=customer,
                              expected_latest_id=None, change_status=False, note="沟通记录")
        assert saved.status_code == 201
        ids.append(str(saved.json()["id"]))
    other = post_wechat_import(client, headers=admin, json={
        "account": "other", "conversation": "other", "name": "其他会话", "kind": "GROUP", "messages": []})
    assert post_followup(client, admin, other.json()["id"], "other", expected_latest_id=None,
                         change_status=False, note="其他会话记录").status_code == 201
    path = "/api/audit-logs"
    params = {"entity_type": "wechat_followup"}
    for grants, expected in [((), []), (("wechat.read",), ids[:1]),
                             (("wechat.read", "customer.read"), ids[:2])]:
        auth = authorize(*grants)
        page = client.get(path, headers=auth, params=params).json()
        candidates = client.get(path + "/entity-ids", headers=auth, params=params).json()
        stats = client.get(path + "/stats", headers=auth, params={"entity_types": "wechat_followup"}).json()
        assert sorted(row["entity_id"] for row in page["items"]) == sorted(expected)
        assert sorted(candidates["items"]) == sorted(expected)
        assert page["total"] == stats["items"][0]["count"] == len(expected)
    assert client.get(path, headers=admin, params=params).json()["total"] == 4


def test_disabled_customer_history_read_only_with_idempotent_replay(followup_context):
    client, _, headers, cid, customer, other, _ = followup_context
    body = dict(customer_id=customer, expected_latest_id=None, change_status=False, note="历史记录")
    first = post_followup(client, headers, cid, "saved", **body)
    assert first.status_code == 201
    revision = client.get(f"/api/customers/{customer}", headers=headers).json()["revision"]
    disabled = client.patch(f"/api/customers/{customer}/status", headers=headers,
                            json={"status": "DISABLED", "expected_revision": revision})
    assert disabled.status_code == 200
    url = f"/api/wechat/conversations/{cid}/followups"
    history = client.get(url, headers=headers, params={"customer_id": customer}).json()
    assert history["customer_disabled"] and history["items"][0]["note"] == "历史记录"
    assert post_followup(client, headers, cid, "saved", **body).json() == first.json()
    refused = post_followup(client, headers, cid, "new", **body)
    assert refused.status_code == 422 and refused.json()["code"] == "CUSTOMER_DISABLED"
    assert "跟进" in refused.json()["message"] and "订单" not in refused.json()["message"]
    assert not client.get(url, headers=headers, params={"customer_id": other}).json().get("customer_disabled")
    assert post_followup(client, headers, cid, "other", **{**body, "customer_id": other}).status_code == 201


def test_customer_history_counts_visible_sources_once_and_recovers_empty_pages(followup_context):
    client, db, headers, cid, customer_id, empty_id, _ = followup_context
    latest = None
    for note in ('首次联系', '再次联系'):
        saved = post_followup(client, headers, cid, note.encode().hex(), customer_id=customer_id,
                              expected_latest_id=latest, change_status=False, note=note)
        assert saved.status_code == 201, saved.text
        latest = saved.json()['id']

    statements = []

    def track(_conn, _cursor, statement, *_args):
        if 'is_lead' in statement and 'UNION ALL' in statement:
            statements.append(statement)

    engine = db.get_bind().engine
    event.listen(engine, 'before_cursor_execute', track)
    try:
        profile = f'/api/wechat/customers/{customer_id}'
        page = client.get(profile + '/followups?limit=1&offset=1', headers=headers).json()
        assert page['total'] == 2 and [row['note'] for row in page['items']] == ['首次联系']
        assert len(statements) == 1
        statements.clear()
        assert client.get(profile + '/latest-followup', headers=headers).json()['id'] == latest
        assert len(statements) == 1 and 'count(' not in statements[0].lower()
        beyond = client.get(profile + '/followups?limit=1&offset=3', headers=headers).json()
        assert beyond['items'] == [] and beyond['total'] == 2
        statements.clear()
        empty = client.get(f'/api/wechat/customers/{empty_id}/followups', headers=headers).json()
        assert empty['items'] == [] and empty['total'] == 0
        assert len(statements) == 1
    finally:
        event.remove(engine, 'before_cursor_execute', track)


def test_conversation_followup_page_reuses_latest_without_inheriting_merged_status(followup_context, merge_payload):
    client, db, headers, cid, source, target, _ = followup_context
    path = f'/api/wechat/conversations/{cid}/followups'

    def history(offset=0, limit=1):
        return client.get(path, headers=headers, params={
            'customer_id': target, 'offset': offset, 'limit': limit,
        }).json()

    own = post_followup(client, headers, cid, 'own', customer_id=target, expected_latest_id=None,
                        change_status=False, note='目标记录').json()
    reads = []

    def track(_conn, _cursor, statement, *_args):
        if 'FROM wechat_followups' in statement:
            reads.append(statement)

    engine = db.get_bind().engine
    event.listen(engine, 'before_cursor_execute', track)
    try:
        first = history()
        assert first['total'] == 1 and first['latest_id'] == own['id']
        assert len(reads) == 1
    finally:
        event.remove(engine, 'before_cursor_execute', track)

    code = add_status(client, headers, '来源待联系')
    latest = None
    for key in ('older', 'newer'):
        latest = post_followup(client, headers, cid, key, customer_id=source, expected_latest_id=latest,
                               change_status=True, status_code=code, note=key).json()['id']
    merged = client.post(f'/api/customers/{source}/merge', headers=headers, json=merge_payload(source, target, '重复'))
    assert merged.status_code == 200, merged.text
    for offset, limit, expected in [(0, 1, ['newer']), (0, 3, ['newer', 'older', '目标记录']),
                                    (1, 1, ['older']), (4, 1, [])]:
        page = history(offset, limit)
        assert page['total'] == 3 and [row['note'] for row in page['items']] == expected
        assert page['latest_id'] == own['id'] and page['current_status_code'] is None
