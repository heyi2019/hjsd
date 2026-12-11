"""WECHAT-01 采集助手与 ERP 归档接口的合成数据联调。"""
from wechat_test_support import post_wechat_import
import pytest
from desktop.customers.wechat_collector.collector import Collector, CollectorError, PartialSyncError
from desktop.customers.wechat_collector.attachment_ledger import AttachmentLedger
from desktop.customers.wechat_collector import media_collector

pytestmark = pytest.mark.db


def test_sync_task_replays_lost_response_against_erp(seeded_client, headers, tmp_path):
    from desktop.customers.wechat_collector.sync_task_drafts import SyncTaskDraftStore
    from desktop.customers.wechat_collector.sync_task_reporting import ensure_task, report_item
    store = SyncTaskDraftStore(tmp_path / 'drafts.json', 'scope')
    items = [{'source_id': 'synthetic-chat', 'name': '合成客户', 'kind': 'PRIVATE', 'requested_since': '2026-12-01', 'requested_until': '2026-12-11T12:00:00Z'}]
    result = {'expected_status': 'PENDING', 'status': 'COMPLETE', 'submitted_count': 2,
              'first_message_at': 100, 'last_message_at': 200, 'error_code': None}
    class Client:
        lost = True
        def request(self, path, payload, method='POST', extra_headers=None):
            response = seeded_client.request(method, '/api' + path, json=payload, headers={**headers, **(extra_headers or {})})
            assert response.status_code in (200, 201), response.text
            if method == 'PUT' and self.lost:
                self.lost = False
                raise CollectorError('模拟响应丢失')
            return response.json()
    client = Client()
    with store.session() as draft:
        task = ensure_task(client, draft, 'synthetic-account', items)
        with pytest.raises(CollectorError, match='响应丢失'):
            report_item(client, draft, task, 'synthetic-chat', result)
        assert draft.current()['results']['synthetic-chat'] == result
    with store.session() as draft:
        resumed = ensure_task(client, draft, 'synthetic-account', items)
        assert resumed['id'] == task['id']
        report_item(client, draft, resumed, 'synthetic-chat', draft.current()['results']['synthetic-chat'])
        assert draft.current() is None
    response = seeded_client.get(f"/api/wechat/sync-tasks/{task['id']}", headers=headers)
    assert response.status_code == 200 and response.json()['status'] == 'COMPLETE'
    assert response.json()['items'][0]['submitted_count'] == 2


def test_sync_workflow_resumes_report_then_processes_remaining_sessions(seeded_client, headers, tmp_path):
    from desktop.customers.wechat_collector.sync_task_drafts import SyncTaskDraftStore
    from desktop.customers.wechat_collector.sync_task_workflow import sync_selected
    from desktop.customers.wechat_collector.sync_checkpoint import SyncCheckpointStore
    drafts = SyncTaskDraftStore(tmp_path / 'draft.json', 'scope')
    checkpoints = SyncCheckpointStore(tmp_path / 'progress.db', 'scope')
    class Client:
        lost = True
        def request(self, path, payload, method='POST', extra_headers=None):
            response = seeded_client.request(method, '/api' + path, json=payload, headers={**headers, **(extra_headers or {})})
            assert response.status_code in (200, 201), response.text
            if method == 'PUT' and self.lost:
                self.lost = False
                raise CollectorError('模拟响应丢失')
            return response.json()
        def upload(self, payload):
            response = post_wechat_import(seeded_client, json=payload, headers=headers)
            assert response.status_code == 201, response.text
            return response.json()
    client = Client()
    reads = []
    def runner(args):
        chat = args[args.index('--chat') + 1]; reads.append(chat)
        return {'messages': [{'server_id': '1', 'chat_username': chat, 'create_time': 1796928090,
                 'sender_username': 'customer', 'msg_type': 'text', 'content': '合成业务消息'}], 'skipped_shards': []}
    collector = Collector(runner, client.upload)
    chosen = [{'username': 'first', 'display_name': '客户甲'}, {'username': 'second', 'display_name': '客户乙'}]
    with pytest.raises(CollectorError, match='未确认'):
        sync_selected(client, drafts, checkpoints, 'synthetic-account', chosen, '2026-12-01', True, collector)
    with drafts.session() as draft:
        pending = draft.current()
        assert pending['results']['first']['status'] == 'COMPLETE'
        task_id = pending['task_id']
    result = sync_selected(client, drafts, checkpoints, 'synthetic-account', chosen, '2026-12-01', True, collector)
    assert len(result['conversation_ids']) == 2
    assert reads.count('first') == 2 and reads.count('second') == 2
    task = seeded_client.get(f'/api/wechat/sync-tasks/{task_id}', headers=headers).json()
    assert task['status'] == 'COMPLETE' and [item['status'] for item in task['items']] == ['COMPLETE', 'COMPLETE']
    with drafts.session() as draft: assert draft.current() is None


def test_sync_workflow_reports_attachment_and_read_failures_separately(seeded_client, headers, tmp_path):
    from desktop.customers.wechat_collector.sync_task_drafts import SyncTaskDraftStore
    from desktop.customers.wechat_collector.sync_task_workflow import sync_selected
    from desktop.customers.wechat_collector.sync_checkpoint import SyncCheckpointStore
    class Client:
        def request(self, path, payload, method='POST', extra_headers=None):
            if path.endswith('/batches') and payload['conversation'] == 'bad-upload':
                raise CollectorError('模拟上传中断')
            response = seeded_client.request(method, '/api' + path, json=payload, headers={**headers, **(extra_headers or {})})
            assert response.status_code in (200, 201), response.text
            return response.json()
        def upload(self, payload):
            if payload['conversation'] == 'bad-upload':
                raise CollectorError('模拟上传中断')
            response = post_wechat_import(seeded_client, json=payload, headers=headers)
            assert response.status_code == 201, response.text
            return response.json()
    client = Client()
    def runner(args):
        chat = args[args.index('--chat') + 1]
        if chat == 'bad-read': return {'messages': [], 'skipped_shards': ['unavailable']}
        return {'messages': [{'server_id': '1', 'chat_username': chat, 'create_time': 1796928090,
                 'sender_username': 'customer', 'msg_type': 'image', 'content': '[图片]'}], 'skipped_shards': []}
    def missing(*_args): raise CollectorError('本地资源索引缺失', code='resource_missing')
    ledger = AttachmentLedger(tmp_path / 'ledger.db', 'scope')
    collector = Collector(runner, client.upload, image_handler=missing, attachment_ledger=ledger)
    selected = [{'username': 'missing-image', 'display_name': '图片客户'}, {'username': 'bad-read', 'display_name': '读取失败客户'}, {'username': 'bad-upload', 'display_name': '上传失败客户'}]
    result = sync_selected(client, SyncTaskDraftStore(tmp_path / 'draft.json', 'scope'),
        SyncCheckpointStore(tmp_path / 'progress.db', 'scope'), 'synthetic-account', selected, '2026-12-01', True, collector)
    task = seeded_client.get(f"/api/wechat/sync-tasks/{result['task_id']}", headers=headers).json()
    by_source = {item['source_id']: item for item in task['items']}
    assert task['status'] == 'PARTIAL' and len(result['errors']) == 3
    assert by_source['missing-image']['status'] == 'PARTIAL' and by_source['missing-image']['error_code'] == 'ATTACHMENT_INCOMPLETE'
    assert by_source['missing-image']['submitted_count'] == 1 and len(result['conversation_ids']) == 1
    assert by_source['bad-read']['status'] == 'FAILED' and by_source['bad-read']['error_code'] == 'READ_FAILED'
    assert by_source['bad-read']['first_message_at'] is None
    assert by_source['bad-upload']['status'] == 'FAILED' and by_source['bad-upload']['error_code'] == 'UPLOAD_FAILED'
    assert ledger.list_entries()[0]['error_code'] == 'resource_missing'
    assert any('消息时间未知' in detail for detail in result['details'])


@pytest.mark.parametrize('lose_at', [1, 2])
def test_sync_workflow_replayed_partial_result_remains_visible(seeded_client, headers, tmp_path, lose_at):
    from desktop.customers.wechat_collector.sync_checkpoint import SyncCheckpointStore
    from desktop.customers.wechat_collector.sync_task_drafts import SyncTaskDraftStore
    from desktop.customers.wechat_collector.sync_task_workflow import sync_selected
    class Client:
        calls = 0
        def request(self, path, payload, method='POST', extra_headers=None):
            response = seeded_client.request(method, '/api' + path, json=payload, headers={**headers, **(extra_headers or {})})
            assert response.status_code in (200, 201), response.text
            if method == 'PUT':
                self.calls += 1
                if self.calls == lose_at:
                    raise CollectorError('模拟响应丢失')
            return response.json()
        def upload(self, payload):
            response = post_wechat_import(seeded_client, json=payload, headers=headers)
            assert response.status_code == 201
            return response.json()
    client = Client()
    def runner(args):
        chat = args[args.index('--chat') + 1]
        return {'messages': [{'server_id': '1', 'chat_username': chat, 'create_time': 1796928090,
            'sender_username': 'customer', 'msg_type': 'image' if chat == 'chat' else 'text', 'content': '[合成消息]'}], 'skipped_shards': []}
    def missing(*_args): raise CollectorError('本地资源缺失', code='resource_missing')
    collector = Collector(runner, client.upload, image_handler=missing)
    drafts = SyncTaskDraftStore(tmp_path / 'draft.json', 'scope')
    checkpoints = SyncCheckpointStore(tmp_path / 'progress.db', 'scope')
    chosen = [{'username': 'chat', 'display_name': '合成客户'}]
    if lose_at == 2:
        chosen.append({'username': 'other', 'display_name': '另一客户'})
    with pytest.raises(CollectorError, match='未确认'):
        sync_selected(client, drafts, checkpoints, 'account', chosen, '2026-12-01', True, collector)
    result = sync_selected(client, drafts, checkpoints, 'account', chosen, '2026-12-01', True, collector)
    assert len(result['conversation_ids']) == len(chosen)
    assert any('附件未完成' in message for message in result['errors'])
    assert any('附件未完成' in message for message in result['details'])


def test_application_sync_button_records_erp_task(seeded_client, seeded_db, headers, tmp_path, monkeypatch):
    from contextlib import nullcontext
    from types import SimpleNamespace
    from sqlalchemy import select
    from app.domain.wechat import WechatSyncTask, WechatSyncTaskItem
    from desktop.customers.wechat_collector import app
    from desktop.customers.wechat_collector.sync_checkpoint import SyncCheckpointStore
    from desktop.customers.wechat_collector.sync_task_drafts import SyncTaskDraftStore
    class Client:
        def get(self, path):
            response = seeded_client.get('/api' + path, headers=headers)
            assert response.status_code == 200
            return response.json()
        def request(self, path, payload, method='POST', extra_headers=None):
            response = seeded_client.request(method, '/api' + path, json=payload, headers={**headers, **(extra_headers or {})})
            assert response.status_code in (200, 201), response.text
            return response.json()
        def upload(self, payload):
            response = post_wechat_import(seeded_client, json=payload, headers=headers)
            assert response.status_code == 201
            return response.json()
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
        def set(self, value): self.value = value
    client = Client()
    def runner(args):
        if args[:2] == ['keys', 'sync']: return []
        return {'messages': [{'server_id': '1', 'chat_username': 'selected', 'create_time': 1796928090,
                 'sender_username': 'customer', 'msg_type': 'text', 'content': '合成业务消息'}], 'skipped_shards': []}
    collector = Collector(runner, client.upload)
    fake = SimpleNamespace(client=client, account=Var('synthetic-account'), since=Var('2026-12-01'), incremental=Var(True),
        sessions=[{'username': 'selected', 'display_name': '合成客户'}], sessions_account='synthetic-account',
        listbox=SimpleNamespace(curselection=lambda: [0]), status=Var(''), events=SimpleNamespace(put=lambda value: None),
        make_collector=lambda *args: collector, start=lambda action, done: done(action()))
    monkeypatch.setattr(app, 'run_wxkit', runner)
    monkeypatch.setattr(app, 'VoiceCache', lambda runner: nullcontext(None))
    monkeypatch.setattr(app.AttachmentLedger, 'for_client', lambda client: None)
    monkeypatch.setattr(app.SyncCheckpointStore, 'for_client', lambda client: SyncCheckpointStore(tmp_path / 'progress.db', 'scope'))
    monkeypatch.setattr(app.SyncTaskDraftStore, 'for_client', lambda client: SyncTaskDraftStore(tmp_path / 'task.json', 'scope'))
    monkeypatch.setattr(app.DraftStore, 'for_client', lambda client: None)
    analyzed = []
    monkeypatch.setattr(app, 'run_batch_analysis', lambda _client, ids, **kwargs: analyzed.extend(ids))
    app.Application.sync(fake)
    seeded_db.expire_all()
    task = seeded_db.scalar(select(WechatSyncTask))
    item = seeded_db.scalar(select(WechatSyncTaskItem).where(WechatSyncTaskItem.task_id == task.id))
    assert item.status == 'COMPLETE' and item.submitted_count == 1 and item.source_id == 'selected'
    assert analyzed == [collector.conversation_id] and '已提交 1 条消息' in fake.status.value


def test_collector_uploads_only_selected_group_and_receives_message_ids(seeded_client, headers):
    calls = []
    def wxkit(args):
        calls.append(args)
        assert args[args.index('--chat') + 1] == 'only-selected'
        return {'messages': [{'server_id': 19, 'chat_username': 'only-selected', 'create_time': 1796928090, 'sender_username': 'person', 'msg_type': 'text', 'content': '模拟业务咨询'}], 'skipped_shards': []}
    def upload(payload):
        response = post_wechat_import(seeded_client, json=payload, headers=headers)
        assert response.status_code == 201, response.text
        return response.json()
    collector = Collector(wxkit, upload)
    assert collector.sync('business-account', {'username':'only-selected', 'display_name':'模拟群', 'is_group':True}, '2026-12-01') == 1
    assert collector.conversation_id > 0
    response = seeded_client.get(f'/api/wechat/conversations/{collector.conversation_id}/messages', headers=headers)
    assert response.status_code == 200
    assert [m['content'] for m in response.json()['items']] == ['模拟业务咨询']
    assert len(calls) == 2


def test_missing_attachment_keeps_imported_messages_available_for_analysis(seeded_client, headers, tmp_path):
    messages = [
        {'server_id': 19, 'chat_username': 'selected', 'create_time': 1796928090, 'sender_username': 'person', 'msg_type': 'text', 'content': '模拟业务咨询'},
        {'server_id': 20, 'chat_username': 'selected', 'create_time': 1796928091, 'sender_username': 'person', 'msg_type': 'image', 'content': '[图片]'},
    ]
    def upload(payload):
        response = post_wechat_import(seeded_client, json=payload, headers=headers)
        assert response.status_code == 201, response.text
        return response.json()
    def missing(*args):
        raise CollectorError('本地资源索引缺失', code='resource_missing')
    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope')
    collector = Collector(lambda args: {'messages': messages, 'skipped_shards': []}, upload,
                          image_handler=missing, attachment_ledger=ledger)

    with pytest.raises(PartialSyncError) as partial:
        collector.sync('business-account', {'username': 'selected', 'display_name': '模拟客户'}, '2026-12-01')
    assert partial.value.message_count == 2
    response = seeded_client.get(f'/api/wechat/conversations/{collector.conversation_id}/messages', headers=headers)
    assert response.status_code == 200
    assert [row['content'] for row in response.json()['items']] == ['模拟业务咨询', '[图片]']
    assert ledger.list_entries()[0]['error_code'] == 'resource_missing'


def test_assistant_retries_failed_image_through_erp(seeded_client, headers, tmp_path, monkeypatch):
    from desktop.customers.wechat_collector import app

    image = b'\x89PNG\r\n\x1a\nsynthetic-image-content'
    message = {'server_id': '42', 'chat_username': 'selected', 'create_time': 1796928090,
               'sender_username': 'customer', 'msg_type': 'image', 'content': '[图片]'}
    monkeypatch.setattr(app, 'run_wxkit', lambda _args: {'messages': [message], 'skipped_shards': []})

    class Client:
        def upload(self, payload):
            result = post_wechat_import(seeded_client, json=payload, headers=headers)
            assert result.status_code == 201
            return result.json()
        def upload_attachment(self, mid, filename, data):
            result = seeded_client.put(f'/api/wechat/messages/{mid}/attachments', params={'filename': filename, 'identity_confirmed': 'true'}, content=data, headers=headers)
            assert result.status_code == 200
        def upload_image(self, mid, data):
            result = seeded_client.put(f'/api/wechat/messages/{mid}/image', content=data, headers=headers)
            assert result.status_code == 200
        def get(self, path):
            result = seeded_client.get('/api' + path, headers=headers)
            assert result.status_code == 200
            return result.json()

    class Status:
        value = ''
        def set(self, value): self.value = value

    class Assistant:
        status = Status()
        make_collector = app.Application.make_collector
        def start(self, action, done): done(action())

    client, assistant = Client(), Assistant()
    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope')
    def missing(*_args): raise CollectorError('本地资源索引缺失', code='resource_missing')
    monkeypatch.setattr(media_collector, 'image_original', missing)
    collector = assistant.make_collector(client, None, {'voice_enabled': False, 'image_enabled': False}, ledger)
    with pytest.raises(PartialSyncError):
        collector.sync('wxid_test', {'username': 'selected', 'display_name': '合成客户'}, '2026-12-01')
    entry = ledger.list_entries()[0]
    assert entry['status'] == 'FAILED' and entry['error_code'] == 'resource_missing'

    monkeypatch.setattr(media_collector, 'image_original', lambda *_args: ('sample.png', image))
    monkeypatch.setattr(media_collector, 'decode_image', lambda data, _account: data)
    app.Application.retry_attachments(assistant, client, ledger, [entry])
    assert '1 个附件，0 个仍未完成' in assistant.status.value
    assert ledger.list_entries()[0]['status'] == 'RESOLVED'
    stored = seeded_client.get(f"/api/wechat/messages/{entry['target_id']}/image", headers=headers)
    assert stored.status_code == 200 and stored.content == image


@pytest.mark.parametrize('enabled', [False, True])
def test_v2_image_reaches_erp_and_respects_recognition_switch(seeded_client, headers, monkeypatch, enabled):
    import hashlib
    import struct
    from cryptography.hazmat.primitives import padding
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    from desktop.customers.wechat_collector import app, image_v2
    import app.customers.wechat.media_router as media

    original = b'\x89PNG\r\n\x1a\n' + b'synthetic-image-content'
    padder = padding.PKCS7(128).padder()
    padded = padder.update(original) + padder.finalize()
    key = hashlib.md5(b'12345wxid_test').hexdigest()[:16].encode()
    cipher = Cipher(algorithms.AES(key), modes.ECB()).encryptor()
    encrypted = b'\x07\x08V2\x08\x07' + struct.pack('<II', len(original), 0) + b'\x00' + cipher.update(padded) + cipher.finalize()
    calls = []
    monkeypatch.setattr(image_v2, 'local_codes', lambda: ['12345'])
    monkeypatch.setattr(media_collector, 'image_original', lambda *_args: ('sample.dat', encrypted))
    monkeypatch.setattr(media, '_settings', lambda _db: ('synthetic-key', 'test'))
    monkeypatch.setattr(media, 'recognize_image', lambda _key, data: calls.append(data) or {'text': '合成图片结果'})
    if enabled:
        result = seeded_client.put('/api/wechat/recognition-settings', json={'voice_enabled': False, 'image_enabled': True,
            'expected': {'voice_enabled': False, 'image_enabled': False}}, headers=headers)
        assert result.status_code == 200

    class Client:
        def upload(self, payload):
            result = post_wechat_import(seeded_client, json=payload, headers=headers)
            assert result.status_code == 201
            return result.json()
        def upload_attachment(self, mid, filename, data):
            result = seeded_client.put(f'/api/wechat/messages/{mid}/attachments', params={'filename': filename, 'identity_confirmed': 'true'}, content=data, headers=headers)
            assert result.status_code == 200
        def upload_image(self, mid, data):
            result = seeded_client.put(f'/api/wechat/messages/{mid}/image', content=data, headers=headers)
            assert result.status_code == 200
        def get(self, path):
            result = seeded_client.get('/api' + path, headers=headers)
            assert result.status_code == 200
            return result.json()
        def request(self, path, payload):
            result = seeded_client.post('/api' + path, json=payload, headers=headers)
            assert result.status_code == 200
            return result.json()

    message = {'server_id': '42', 'chat_username': 'selected', 'create_time': 1796928090,
               'sender_username': 'customer', 'msg_type': 'image', 'content': '[图片]'}
    monkeypatch.setattr(app, 'run_wxkit', lambda _args: {'messages': [message], 'skipped_shards': []})
    collector = app.Application.make_collector(None, Client(), None, {'voice_enabled': False, 'image_enabled': enabled}, None)
    assert collector.sync('wxid_test', {'username': 'selected', 'display_name': '合成客户'}, '2026-12-01') == 1
    rows = seeded_client.get(f'/api/wechat/conversations/{collector.conversation_id}/messages', headers=headers).json()['items']
    mid = rows[0]['id']
    stored = seeded_client.get(f'/api/wechat/messages/{mid}/image', headers=headers)
    assert stored.status_code == 200 and stored.content == original
    status = seeded_client.get(f'/api/wechat/messages/{mid}/recognition', headers=headers).json()['image']
    assert status['status'] == ('COMPLETE' if enabled else 'PENDING')
    assert calls == ([original] if enabled else [])


@pytest.mark.parametrize('failure', ['before_upload', 'lost_response', 'incomplete_receipt'])
def test_sync_reports_confirmed_batches_when_later_upload_fails_and_can_retry(seeded_client, headers, seeded_db, tmp_path, failure):
    from sqlalchemy import func, select
    from app.domain.wechat import WechatMessage
    from desktop.customers.wechat_collector.sync_checkpoint import SyncCheckpointStore
    from desktop.customers.wechat_collector.sync_task_drafts import SyncTaskDraftStore
    from desktop.customers.wechat_collector.sync_task_workflow import sync_selected

    class Client:
        fail_second = True
        batches = 0
        def request(self, path, payload, method='POST', extra_headers=None):
            if path.endswith('/batches'):
                self.batches += 1
                if self.fail_second and self.batches == 2 and failure == 'before_upload':
                    raise CollectorError('模拟第二批上传失败')
            response = seeded_client.request(method, '/api' + path, json=payload, headers={**headers, **(extra_headers or {})})
            assert response.status_code in (200, 201), response.text
            if path.endswith('/batches') and self.fail_second and self.batches == 2:
                if failure == 'lost_response':
                    raise CollectorError('模拟第二批响应丢失')
                if failure == 'incomplete_receipt':
                    return {**response.json(), 'message_ids': {}}
            return response.json()

    client = Client()
    messages = [{'server_id': str(i), 'chat_username': 'synthetic-chat', 'create_time': 1796928090,
                 'sender_username': 'customer', 'msg_type': 'text', 'content': '合成消息'} for i in range(1, 502)]
    def runner(args):
        offset = int(args[args.index('--offset') + 1])
        return {'messages': messages[offset:offset + 500], 'skipped_shards': []}
    collector = Collector(runner, lambda payload: None)
    drafts = SyncTaskDraftStore(tmp_path / 'draft.json', 'scope')
    checkpoints = SyncCheckpointStore(tmp_path / 'progress.db', 'scope')
    chosen = [{'username': 'synthetic-chat', 'display_name': '合成客户'}]
    progress = []
    first = sync_selected(client, drafts, checkpoints, 'synthetic-account', chosen, '2026-12-01', True, collector, on_progress=progress.append)
    assert any('读取 501 条' in line for line in progress) and any('复核 501 条' in line for line in progress)
    assert collector.on_read_progress is None
    task = seeded_client.get(f"/api/wechat/sync-tasks/{first['task_id']}", headers=headers).json()
    assert task['items'][0]['status'] == 'FAILED'
    assert task['items'][0]['error_code'] == 'UPLOAD_FAILED'
    assert task['items'][0]['submitted_count'] == 500 and first['count'] == 500
    assert seeded_db.scalar(select(func.count()).select_from(WechatMessage)) == (500 if failure == 'before_upload' else 501)
    assert checkpoints.progress('synthetic-account')['synthetic-chat']['completed_until'] is None
    client.fail_second = False
    second = sync_selected(client, drafts, checkpoints, 'synthetic-account', chosen, '2026-12-01', True, collector)
    assert not second['errors'] and second['count'] == 501
    seeded_db.expire_all()
    assert seeded_db.scalar(select(func.count()).select_from(WechatMessage)) == 501
    assert checkpoints.progress('synthetic-account')['synthetic-chat']['completed_until'] is not None


def test_collector_auto_analysis_compact_round_trip_with_isolated_erp(seeded_client, headers, tmp_path, monkeypatch):
    import app.customers.wechat.batch_router as ai
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    from desktop.customers.wechat_collector.drafts import DraftStore
    monkeypatch.setattr(ai, '_settings', lambda _db: ('synthetic', 'test'))
    monkeypatch.setattr(ai, 'analyze_messages', lambda _key, _model, rows, **_kwargs: {'summary': '合成片段', 'evidence_ids': [rows[0]['id']]})
    monkeypatch.setattr(ai, 'synthesize_analyses', lambda _key, _model, parts, **_kwargs: {'summary': '合成结论', 'evidence_ids': parts[0]['evidence_ids']})
    ids = []
    for index in range(2):
        result = post_wechat_import(seeded_client, headers=headers, json={'account': 'auto-compact', 'conversation': f'chat-{index}',
            'name': f'合成客户{index}', 'kind': 'PRIVATE', 'messages': [{'server_id': '1', 'sent_at': 100,
            'sender': '客户', 'kind': 'text', 'content': '合成消息'}]})
        assert result.status_code == 201
        ids.append(result.json()['id'])
    assert seeded_client.put('/api/wechat/analysis-settings', json={'auto_enabled': True, 'expected_auto_enabled': False}, headers=headers).status_code == 200
    class Client:
        def __init__(self): self.process_responses = []
        def get(self, path):
            response = seeded_client.get('/api' + path, headers=headers)
            assert response.status_code == 200
            return response.json()
        def request(self, path, payload, method='POST', extra_headers=None):
            response = seeded_client.request(method, '/api' + path, json=payload, headers={**headers, **(extra_headers or {})})
            assert response.status_code in (200, 201), response.text
            body = response.json()
            if '/process?' in path: self.process_responses.append(body)
            return body
    client = Client()
    store = DraftStore(tmp_path / 'analysis-drafts.json', 'isolated')
    result = run_batch_analysis(client, ids, draft_store=store)
    assert result['status'] == 'COMPLETE' and {item['conversation_id'] for item in result['items']} == set(ids)
    assert len(client.process_responses) == 4 and all(set(body) == {'id', 'status', 'item'} for body in client.process_responses)
    assert store.existing(ids) is None
