"""WECHAT-01 微信业务分类规则及批次快照的持久化契约。"""
from wechat_test_support import post_wechat_import
import copy
import json

import pytest
from sqlalchemy import select

from app.customers.wechat.analysis.deepseek import analyze_messages
from app.customers.wechat.analysis.deepseek_client import AnalysisError
from app.domain.wechat_ai import WechatBatchAnalysis

pytestmark = pytest.mark.db


def _custom_rules(client, headers):
    initial = client.get('/api/wechat/lead-rules', headers=headers)
    assert initial.status_code == 200
    data = initial.json()
    data['business_types'].append({'code': 'RENT', 'label': '租号合作', 'enabled': True, 'keywords': ['长期租用']})
    return data


def test_rule_configuration_revision_history_and_permissions(seeded_client, headers, viewer_headers):
    data = _custom_rules(seeded_client, headers)
    assert data['revision'] == 0
    assert {x['code'] for x in data['business_types']} >= {'BUY', 'SELL', 'CONSIGN', 'COOP', 'OTHER', 'RENT'}
    payload = {'expected_revision': 0, 'business_types': data['business_types']}
    assert seeded_client.put('/api/wechat/lead-rules', json=payload, headers=viewer_headers).status_code == 403
    saved = seeded_client.put('/api/wechat/lead-rules', json=payload, headers=headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()['revision'] == 1
    assert seeded_client.get('/api/wechat/lead-rules', headers=viewer_headers).json() == saved.json()
    assert seeded_client.put('/api/wechat/lead-rules', json=payload, headers=headers).status_code == 409
    deleted = {'expected_revision': 1, 'business_types': [x for x in data['business_types'] if x['code'] != 'RENT']}
    assert seeded_client.put('/api/wechat/lead-rules', json=deleted, headers=headers).status_code == 422
    disabled = copy.deepcopy(data['business_types'])
    disabled[-1]['enabled'] = False
    disabled[-1]['label'] = '租赁合作'
    response = seeded_client.put('/api/wechat/lead-rules', json={'expected_revision': 1, 'business_types': disabled}, headers=headers)
    assert response.status_code == 200 and response.json()['revision'] == 2
    assert response.json()['business_types'][-1] == disabled[-1]


@pytest.mark.parametrize('invalid', [
    {'code': 'bad code', 'label': '租号', 'enabled': True, 'keywords': []},
    {'code': 'RENT', 'label': ' ', 'enabled': True, 'keywords': []},
    {'code': 'RENT', 'label': '租号', 'enabled': True, 'keywords': ['重复', '重复']},
])
def test_rule_configuration_rejects_invalid_values(seeded_client, headers, invalid):
    data = seeded_client.get('/api/wechat/lead-rules', headers=headers).json()
    result = seeded_client.put('/api/wechat/lead-rules', json={'expected_revision': 0, 'business_types': [*data['business_types'], invalid]}, headers=headers)
    assert result.status_code == 422


def test_dynamic_model_categories_are_limited_to_frozen_enabled_rules():
    class Reply:
        def __enter__(self): return self
        def __exit__(self, *_): pass
        def read(self, _size):
            return json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': json.dumps(output)}}]}).encode()
    rows = [{'id': 1, 'sender': '客户', 'sent_at': 123, 'content': '想租号'}]
    rules = {'revision': 1, 'business_types': [{'code': 'RENT', 'label': '租号合作', 'enabled': True, 'keywords': ['租号']}]}
    output = {'summary': '租号意向', 'evidence_ids': [1], 'business_types': ['RENT'], 'intention': 'HIGH', 'demand': '想租号', 'follow_up': None}
    result = analyze_messages('secret', 'model', rows, rules=rules, open_request=lambda *a, **k: Reply())
    assert result['lead_data']['business_types'] == ['RENT']
    assert result['lead_data']['business_type_labels'] == {'RENT': '租号合作'}
    output['business_types'] = ['UNLISTED']
    with pytest.raises(AnalysisError):
        analyze_messages('secret', 'model', rows, rules=rules, open_request=lambda *a, **k: Reply())


def test_batch_keeps_frozen_rules_after_edit_and_retry(seeded_client, seeded_db, headers, monkeypatch):
    import app.customers.wechat.batch.batch_execution as batch_api
    data = _custom_rules(seeded_client, headers)
    assert seeded_client.put('/api/wechat/lead-rules', json={'expected_revision': 0, 'business_types': data['business_types']}, headers=headers).status_code == 200
    imported = post_wechat_import(seeded_client, json={'account': 'wx-rule', 'conversation': 'rental', 'name': '规则会话', 'kind': 'PRIVATE', 'messages': [{'server_id': '1', 'sent_at': 123, 'sender': '客户', 'kind': 'text', 'content': '租号'}]}, headers=headers)
    assert imported.status_code == 201
    cid = imported.json()['id']
    created = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [cid]}, headers={**headers, 'Idempotency-Key': 'rule-snapshot'})
    assert created.status_code == 201
    task_id = created.json()['id']
    saved = seeded_db.scalar(select(WechatBatchAnalysis).where(WechatBatchAnalysis.id == task_id))
    assert saved.rule_snapshot['revision'] == 1
    edited = copy.deepcopy(data['business_types'])
    edited[-1]['label'] = '新的租赁名称'
    edited[-1]['enabled'] = False
    assert seeded_client.put('/api/wechat/lead-rules', json={'expected_revision': 1, 'business_types': edited}, headers=headers).status_code == 200
    seen = []
    monkeypatch.setattr(batch_api, '_settings', lambda db: ('secret', 'model'))
    def segment(_key, _model, rows, *, rules):
        seen.append(rules)
        if len(seen) == 1:
            raise AnalysisError('临时失败')
        return {'summary': '租号', 'evidence_ids': [rows[0]['id']], 'lead_data': {'business_types': ['RENT'], 'business_type_labels': {'RENT': '租号合作'}, 'intention': 'HIGH', 'demand': '租号', 'follow_up': None}}
    def synth(_key, _model, parts, *, rules):
        seen.append(rules)
        return {'summary': '租号', 'evidence_ids': parts[0]['evidence_ids'], 'lead_data': parts[0]['lead_data']}
    monkeypatch.setattr(batch_api, 'analyze_messages', segment)
    monkeypatch.setattr(batch_api, 'synthesize_analyses', synth)
    assert seeded_client.post(f'/api/wechat/batch-analyses/{task_id}/process', json={}, headers=headers).status_code == 502
    assert seeded_client.post(f'/api/wechat/batch-analyses/{task_id}/process', json={'retry_failed': True}, headers=headers).status_code == 200
    assert seeded_client.post(f'/api/wechat/batch-analyses/{task_id}/process', json={}, headers=headers).status_code == 200
    assert len(seen) == 3 and all(x['revision'] == 1 and x['business_types'][-1]['label'] == '租号合作' for x in seen)
    result = seeded_client.get('/api/wechat/conversations', params={'business_type': 'RENT'}, headers=headers)
    assert result.status_code == 200
    lead = result.json()['items'][0]['latest_analysis']
    assert lead['business_type_labels'] == {'RENT': '租号合作'}


def test_old_batch_without_snapshot_uses_legacy_rules(seeded_client, seeded_db, headers, monkeypatch):
    import app.customers.wechat.batch.batch_execution as batch_api
    imported = post_wechat_import(seeded_client, json={'account': 'wx-old', 'conversation': 'legacy', 'name': '旧任务', 'kind': 'PRIVATE', 'messages': [{'server_id': '1', 'sent_at': 123, 'sender': '客户', 'kind': 'text', 'content': '买号'}]}, headers=headers)
    cid = imported.json()['id']
    created = seeded_client.post('/api/wechat/batch-analyses', json={'conversation_ids': [cid]}, headers={**headers, 'Idempotency-Key': 'old-rule-snapshot'})
    task_id = created.json()['id']
    seeded_db.scalar(select(WechatBatchAnalysis).where(WechatBatchAnalysis.id == task_id)).rule_snapshot = None
    seeded_db.commit()
    monkeypatch.setattr(batch_api, '_settings', lambda db: ('secret', 'model'))
    calls = []
    def old_model(_key, _model, rows):
        calls.append(rows)
        return {'summary': '旧规则', 'evidence_ids': [rows[0]['id']]}
    monkeypatch.setattr(batch_api, 'analyze_messages', old_model)
    result = seeded_client.post(f'/api/wechat/batch-analyses/{task_id}/process', json={}, headers=headers)
    assert result.status_code == 200 and len(calls) == 1
    assert result.json()['rule_snapshot'] is None


def test_concurrent_rule_updates_have_one_winner(v1_engine):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from uuid import uuid4
    from sqlalchemy import text
    from sqlalchemy.orm import sessionmaker
    from app.core.errors import Conflict
    from app.core.security import DEV_USERS
    from app.customers.wechat.analysis.lead_rules import LeadRuleUpdate, default_lead_rules, get_lead_rules, save_rules
    from app.domain.base import Base
    from app.domain.foundation import AuditLog
    from app.domain.options import OptionSet
    from app.domain.users import Team
    from app.shared.options.fixed_option_codes import WECHAT_LEAD_RULES_CODE

    schema = 'wx_rule_race_' + uuid4().hex[:12]
    with v1_engine.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    isolated = v1_engine.execution_options(schema_translate_map={None: schema})
    try:
        Base.metadata.create_all(bind=isolated, tables=[Team.__table__, OptionSet.__table__, AuditLog.__table__])
        factory = sessionmaker(bind=isolated, autoflush=False)
        with factory.begin() as db:
            db.add(OptionSet(code=WECHAT_LEAD_RULES_CODE, label='规则', group='SYSTEM', editable=False,
                             options=[default_lead_rules()], created_by='test', updated_by='test'))
        barrier = Barrier(2)
        def update(name):
            values = default_lead_rules()['business_types']
            values.append({'code': name, 'label': name, 'enabled': True, 'keywords': []})
            payload = LeadRuleUpdate(expected_revision=0, business_types=values)
            barrier.wait(timeout=10)
            try:
                with factory.begin() as db:
                    return save_rules(payload, db, DEV_USERS['admin'])['revision']
            except Conflict:
                return 'conflict'
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(update, ['RENT', 'TRADE']))
        assert sorted(results, key=str) == [1, 'conflict']
        with factory() as db:
            state = get_lead_rules(db)
            assert state['revision'] == 1
            assert len({r['code'] for r in state['business_types']} & {'RENT', 'TRADE'}) == 1
    finally:
        with v1_engine.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
