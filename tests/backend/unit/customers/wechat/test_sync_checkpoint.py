"""WECHAT-01 业务会话增量进度只在完整入库后推进，跨重启按账号隔离。"""
import importlib
import importlib.util
from datetime import datetime, timedelta, timezone

import pytest

from desktop.customers.wechat_collector.collector import Collector, CollectorError


def checkpoint_class():
    name = 'desktop.customers.wechat_collector.sync.sync_checkpoint'
    assert importlib.util.find_spec(name) is not None, '尚未实现同步进度持久化'
    return importlib.import_module(name).SyncCheckpointStore


def moment(day):
    return datetime(2026, 12, day, 10, 0, tzinfo=timezone.utc)


def test_preview_plans_unselected_session_without_changing_selection(tmp_path):
    store = checkpoint_class()(tmp_path / 'progress.db', 'erp-user')
    store.select('account', ['existing'])
    window = store.plan('account', 'new', '2026-12-01', True, moment(10), preview=True)
    assert window.chat == 'new' and window.since == '2026-12-01'
    assert store.selected('account') == ['existing']
    with pytest.raises(CollectorError, match='选择范围'):
        store.plan('account', 'new', '2026-12-01', True, moment(10))


def test_selected_scope_and_checkpoint_survive_restart_without_expanding_scope(tmp_path):
    Store = checkpoint_class()
    path = tmp_path / 'sync.sqlite3'
    store = Store(path, 'erp-user-a')
    store.select('account-a', ['chat-1', 'chat-2'])
    first = store.plan('account-a', 'chat-1', '2026-12-01', True, moment(10))
    assert first.since == '2026-12-01'
    assert store.finish(first) is True

    restarted = Store(path, 'erp-user-a')
    assert restarted.selected('account-a') == ['chat-1', 'chat-2']
    assert restarted.plan('account-a', 'chat-1', '2026-12-01', True, moment(14)).since == '2026-12-09'
    assert restarted.plan('account-a', 'chat-2', '2026-11-20', True, moment(14)).since == '2026-11-20'
    assert Store(path, 'erp-user-b').selected('account-a') == []
    assert restarted.selected('account-b') == []
    with pytest.raises(CollectorError):
        restarted.plan('account-a', 'private-chat', '2026-12-01', True, moment(14))
    restarted.select('account-a', ['chat-2'])
    with pytest.raises(CollectorError):
        restarted.plan('account-a', 'chat-1', '2026-12-01', True, moment(14))
    restarted.select('account-a', ['chat-1'])
    assert restarted.plan('account-a', 'chat-1', '2026-12-01', True, moment(14)).since == '2026-12-09'


def test_interrupted_run_never_advances_and_manual_late_range_cannot_skip_gap(tmp_path):
    Store = checkpoint_class()
    path = tmp_path / 'sync.sqlite3'
    store = Store(path, 'erp-user')
    store.select('account', ['chat'])
    initial = store.plan('account', 'chat', '2026-12-01', True, moment(10))
    assert store.finish(initial) is True
    interrupted = store.plan('account', 'chat', '2026-12-01', True, moment(12))
    assert interrupted.since == '2026-12-09'
    restarted = Store(path, 'erp-user')
    assert restarted.plan('account', 'chat', '2026-12-01', True, moment(14)).since == '2026-12-09'

    late = restarted.plan('account', 'chat', '2026-12-13', False, moment(14))
    assert restarted.finish(late) is False
    assert restarted.plan('account', 'chat', '2026-12-01', True, moment(15)).since == '2026-12-09'
    complete = restarted.plan('account', 'chat', '2026-12-01', True, moment(15))
    assert restarted.finish(complete) is True
    assert restarted.finish(interrupted) is False  # 旧任务不能倒退进度
    assert restarted.plan('account', 'chat', '2026-12-01', True, moment(16)).since == '2026-12-14'


def test_snapshot_uses_saved_cutoff_for_both_reads_and_rejects_naive_time():
    calls = []
    def reader(args):
        calls.append(args)
        return {'messages': [], 'skipped_shards': []}
    collector = Collector(reader, lambda body: {'id': 42, 'message_ids': {}})
    assert collector.sync('account', {'username': 'chat'}, '2026-12-01', until='2026-12-10T10:00:00+00:00') == 0
    assert [args[args.index('--until') + 1] for args in calls] == ['2026-12-10T10:00:00+00:00'] * 2
    with pytest.raises(CollectorError):
        collector.sync('account', {'username': 'chat'}, '2026-12-01', until='2026-12-10T10:00:00')


def test_application_persists_cutoff_after_partial_attachment_failure(tmp_path, monkeypatch):
    from contextlib import nullcontext
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger

    store = checkpoint_class()(tmp_path / 'sync.sqlite3', 'scope')
    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope')
    calls = []
    message = {'server_id': 7, 'chat_username': 'chat', 'create_time': 1800000000,
               'sender_username': 'p', 'msg_type': 'image', 'content': '[图片]'}
    def reader(args):
        calls.append(args)
        return {'messages': [message], 'skipped_shards': []}
    def missing(*args): raise CollectorError('资源缺失', code='resource_missing')
    class Client:
        def get(self, path): return {'image_enabled': True, 'voice_enabled': False}
        def upload(self, data): return {'id': 44, 'message_ids': {'7': 71}}
        def request(self, path, payload, method='POST', extra_headers=None):
            if path.endswith('/batches'):
                return self.upload(payload)
            if method == 'POST':
                self.task = {'id': 1, 'account': payload['account'], 'device_id': payload['device_id'], 'items': [{'id': i + 1, 'source_id': item['source_id']} for i, item in enumerate(payload['items'])]}
            else:
                self.task['items'][0].update({k: v for k, v in payload.items() if k != 'expected_status'})
            return self.task
    client = Client()
    collector = Collector(reader, client.upload, image_handler=missing, attachment_ledger=ledger)
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
        def set(self, value): self.value = value
    today = datetime.now(timezone.utc).date()
    fake = SimpleNamespace(client=client, account=Var('acct'), since=Var((today - timedelta(days=7)).isoformat()),
                           incremental=Var(True), sessions=[{'username': 'chat'}], sessions_account='acct',
                           listbox=SimpleNamespace(curselection=lambda: [0]), status=Var(''),
                           make_collector=lambda *args: collector, events=SimpleNamespace(put=lambda value: None))
    fake.start = lambda action, done: done(action())
    monkeypatch.setattr(app, 'run_wxkit', lambda args: [])
    monkeypatch.setattr(app, 'VoiceCache', lambda runner: nullcontext(None))
    monkeypatch.setattr(app.AttachmentLedger, 'for_client', lambda client: ledger)
    monkeypatch.setattr(app.DraftStore, 'for_client', lambda client: None)
    monkeypatch.setattr(app.SyncTaskDraftStore, 'for_client', lambda client: app.SyncTaskDraftStore(tmp_path / 'task.json', 'scope'))
    monkeypatch.setattr(app, 'SyncCheckpointStore', SimpleNamespace(for_client=lambda client: store), raising=False)
    analyzed = []
    monkeypatch.setattr(app, 'run_batch_analysis', lambda _client, ids, **kwargs: analyzed.append(ids.copy()))

    app.Application.sync(fake)

    assert store.selected('acct') == ['chat']
    assert ledger.list_entries()[0]['status'] == 'FAILED'
    import sqlite3
    with sqlite3.connect(store.path) as db:
        cutoff = db.execute('SELECT completed_until FROM sync_checkpoint WHERE chat=?', ('chat',)).fetchone()[0]
    assert cutoff == calls[0][calls[0].index('--until') + 1]
    assert '附件未完成' in fake.status.value
    assert analyzed == [[44]]
    assert len(fake.last_sync_results) == 1
    assert 'chat' in fake.last_sync_results[0] and '附件未完成' in fake.last_sync_results[0]
    assert '已提交 1 条' in fake.last_sync_results[0]
    assert '读取消息时间' in fake.last_sync_results[0]

    def upload_fails(_body): raise CollectorError('ERP 上传中断')
    client.upload = upload_fails
    app.Application.sync(fake)
    with sqlite3.connect(store.path) as db:
        after_failure = db.execute('SELECT completed_until FROM sync_checkpoint WHERE chat=?', ('chat',)).fetchone()[0]
    assert after_failure == cutoff
    assert analyzed == [[44], []]
    assert '同步中断' in fake.status.value


def test_loading_sessions_restores_only_previously_selected_business_scope(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app

    store = checkpoint_class()(tmp_path / 'sync.sqlite3', 'scope')
    store.select('acct', ['business'])
    assert store.finish(store.plan('acct', 'business', '2026-12-01', True, moment(10)))
    class Listbox:
        def __init__(self): self.items, self.selected = [], []
        def delete(self, *_): self.items.clear()
        def insert(self, _, item): self.items.append(item)
        def selection_set(self, index): self.selected.append(index)
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
        def set(self, value): self.value = value
    fake = SimpleNamespace(client=object(), account=Var('acct'), listbox=Listbox(), status=Var(''))
    fake.start = lambda action, done: done(action())
    monkeypatch.setattr(app.SyncCheckpointStore, 'for_client', lambda client: store)
    def read(args):
        if args[:2] == ['sessions', 'list']:
            return [{'username': 'private', 'display_name': '私人会话', 'is_group': False},
                    {'username': 'business', 'display_name': '业务会话', 'is_group': True}]
        return [{'username': 'business', 'display_name': '业务会话', 'kind': 'group', 'labels': []},
                {'username': 'new', 'display_name': '新联系人', 'kind': 'person', 'labels': ['合作']}]
    monkeypatch.setattr(app, 'run_wxkit', read)

    app.Application.load_sessions(fake)

    assert fake.listbox.selected == [1]
    assert '上次同步至' in fake.listbox.items[1]
    assert '新联系人' in fake.listbox.items[2] and '无当前会话' in fake.listbox.items[2]
    assert '仅供核对' in fake.status.value
