"""同步任务本机续报草稿：仅保存范围、固定状态与幂等键。"""
from contextlib import contextmanager
import uuid

from desktop.customers.wechat_collector.collector import CollectorError
from desktop.customers.wechat_collector.sync.drafts import DraftStore

MAX_SYNC_ITEMS = 1000


class SyncTaskDraftStore(DraftStore):
    @classmethod
    def for_client(cls, client):
        base = DraftStore.for_client(client)
        return cls(base.path.with_name('sync-task-drafts.json'), base.scope)

    @contextmanager
    def session(self):
        # 整次同步持锁，防止同一设备上的两个助手同时处理同一草稿。
        with self._locked():
            yield _DraftSession(self)


class _DraftSession:
    def __init__(self, store):
        self.store = store

    def current(self):
        entry = self.store._read().get(self.store.scope)
        if entry is not None and not isinstance(entry, dict):
            raise CollectorError('同步草稿无法读取，请检查本地文件')
        return entry

    def prepare(self, account, items):
        fields = ('source_id', 'name', 'kind', 'requested_since', 'requested_until')
        if not isinstance(account, str) or not account or not isinstance(items, list) or not items or len(items) > MAX_SYNC_ITEMS:
            raise CollectorError('同步范围无效')
        clean = []
        for item in items:
            if not isinstance(item, dict) or any(not isinstance(item.get(field), str) or not item[field] for field in fields):
                raise CollectorError('同步范围无效')
            if item['kind'] not in ('PRIVATE', 'GROUP'):
                raise CollectorError('同步会话类型无效')
            clean.append({field: item[field] for field in fields})
        sources = [item['source_id'] for item in clean]
        if len(sources) != len(set(sources)):
            raise CollectorError('同步会话不可重复')
        data = self.store._read()
        existing = data.get(self.store.scope)
        if existing is not None:
            if not isinstance(existing, dict) or not isinstance(existing.get('payload'), dict):
                raise CollectorError('同步草稿无法读取，请检查本地文件')
            previous = existing['payload']
            old_sources = {item['source_id'] for item in previous.get('items', [])}
            if previous.get('account') != account or old_sources != set(sources):
                raise CollectorError('存在未完成同步，请恢复原账号和会话范围')
            return existing
        device_id = data.get('_device_id')
        if not isinstance(device_id, str) or not device_id:
            device_id = uuid.uuid4().hex
            data['_device_id'] = device_id
        entry = {'key': uuid.uuid4().hex, 'task_id': None,
                 'payload': {'device_id': device_id, 'account': account, 'items': clean},
                 'remaining': sources, 'results': {}, 'conversation_ids': {}}
        data[self.store.scope] = entry
        self.store._write(data)
        return entry

    def _entry(self, key):
        data = self.store._read()
        entry = data.get(self.store.scope)
        if not isinstance(entry, dict) or entry.get('key') != key:
            raise CollectorError('同步草稿已发生变化')
        return data, entry

    def mark_task(self, key, task_id):
        if not isinstance(task_id, int) or isinstance(task_id, bool) or task_id <= 0:
            raise CollectorError('同步任务标识无效')
        data, entry = self._entry(key)
        if entry.get('task_id') not in (None, task_id):
            raise CollectorError('同步任务标识不一致')
        entry['task_id'] = task_id
        self.store._write(data)

    def stage(self, key, source, result):
        fields = {'expected_status', 'status', 'submitted_count', 'first_message_at', 'last_message_at', 'error_code'}
        if not isinstance(result, dict) or set(result) != fields:
            raise CollectorError('同步结果格式无效')
        if result['expected_status'] != 'PENDING' or result['status'] not in ('COMPLETE', 'PARTIAL', 'FAILED'):
            raise CollectorError('同步结果状态无效')
        if result['error_code'] not in (None, 'ATTACHMENT_INCOMPLETE', 'READ_FAILED', 'UPLOAD_FAILED', 'SYNC_FAILED'):
            raise CollectorError('同步结果类别无效')
        if (result['status'] == 'COMPLETE') != (result['error_code'] is None):
            raise CollectorError('同步结果类别与状态不一致')
        if not isinstance(result['submitted_count'], int) or isinstance(result['submitted_count'], bool) or result['submitted_count'] < 0:
            raise CollectorError('同步结果数量无效')
        if any(value is not None and (not isinstance(value, int) or isinstance(value, bool) or value <= 0) for value in (result['first_message_at'], result['last_message_at'])):
            raise CollectorError('同步结果时间无效')
        first, last = result['first_message_at'], result['last_message_at']
        if (first is None) != (last is None) or (first is not None and (first > last or last > 253402300799)):
            raise CollectorError('同步结果时间范围无效')
        data, entry = self._entry(key)
        if source not in entry.get('remaining', []):
            raise CollectorError('同步结果不属于待处理范围')
        previous = entry['results'].get(source)
        if previous is not None and previous != result:
            raise CollectorError('待上报结果已存在，请先恢复')
        entry['results'][source] = result
        self.store._write(data)

    def remember_conversation(self, key, source, conversation_id):
        if not isinstance(conversation_id, int) or isinstance(conversation_id, bool) or conversation_id <= 0:
            raise CollectorError('ERP 会话标识无效')
        data, entry = self._entry(key)
        if source not in entry.get('remaining', []):
            raise CollectorError('ERP 会话不属于待处理范围')
        ids = entry.setdefault('conversation_ids', {})
        if ids.get(source) not in (None, conversation_id):
            raise CollectorError('ERP 会话标识不一致')
        ids[source] = conversation_id
        self.store._write(data)

    def ack(self, key, source, result):
        data, entry = self._entry(key)
        if entry.get('results', {}).get(source) != result or source not in entry.get('remaining', []):
            raise CollectorError('同步结果确认不一致')
        del entry['results'][source]
        entry['remaining'].remove(source)
        if not entry['remaining']:
            del data[self.store.scope]
        self.store._write(data)
