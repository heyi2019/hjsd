"""持久化分析请求幂等键，不保存聊天内容或凭据。"""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import uuid

from desktop.customers.wechat_collector.collector import CollectorError


class DraftStore:
    def __init__(self, path, scope):
        self.path = Path(path)
        self.scope = scope

    @classmethod
    def for_client(cls, client):
        if not client.draft_scope:
            raise CollectorError('请先登录 ERP')
        if os.name == 'nt':
            base = Path(os.environ.get('LOCALAPPDATA') or Path.home())
        elif sys.platform == 'darwin':
            base = Path.home() / 'Library' / 'Application Support'
        else:
            base = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local' / 'share')
        return cls(base / 'heijin-wechat-collector' / 'analysis-drafts.json', client.draft_scope)

    def _identifier(self, ids):
        clean = list(dict.fromkeys(ids))
        if not clean or any(not isinstance(x, int) or isinstance(x, bool) or x <= 0 for x in clean):
            raise CollectorError('分析会话标识无效')
        payload = json.dumps([self.scope, clean], separators=(',', ':'))
        return hashlib.sha256(payload.encode()).hexdigest()

    @contextmanager
    def _locked(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        lock = self.path.with_suffix('.lock')
        with open(lock, 'a+b') as stream:
            if os.name == 'nt':
                import msvcrt
                stream.seek(0); stream.write(b'0'); stream.flush(); stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                if os.name == 'nt':
                    stream.seek(0); msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(stream.fileno(), fcntl.LOCK_UN)

    def _read(self):
        if not self.path.exists(): return {}
        try:
            data = json.loads(self.path.read_text('utf-8'))
            if not isinstance(data, dict): raise ValueError
            return data
        except (OSError, ValueError) as exc:
            raise CollectorError('分析草稿无法读取，请先检查本地草稿文件') from exc

    def _write(self, data):
        fd, name = tempfile.mkstemp(prefix='draft-', dir=self.path.parent)
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                json.dump(data, stream, separators=(',', ':')); stream.flush(); os.fsync(stream.fileno())
            os.chmod(name, 0o600)
            os.replace(name, self.path)
        finally:
            if os.path.exists(name): os.unlink(name)

    def prepare(self, ids):
        ident = self._identifier(ids)
        with self._locked():
            data = self._read()
            entry = data.get(ident)
            if not isinstance(entry, dict) or not isinstance(entry.get('key'), str):
                entry = {'key': uuid.uuid4().hex, 'scope': self.scope}
                data[ident] = entry
                self._write(data)
            return entry['key']

    def existing(self, ids):
        ident = self._identifier(ids)
        with self._locked():
            entry = self._read().get(ident, {})
            return entry.get('key') if isinstance(entry, dict) and entry.get('scope') == self.scope else None

    def task_id(self, ids):
        ident = self._identifier(ids)
        with self._locked():
            entry = self._read().get(ident, {})
            value = entry.get('task_id') if isinstance(entry, dict) else None
            return value if isinstance(value, int) and value > 0 else None

    def mark_task(self, ids, key, task_id):
        ident = self._identifier(ids)
        with self._locked():
            data = self._read()
            if data.get(ident, {}).get('key') != key: raise CollectorError('分析草稿已发生变化')
            data[ident]['task_id'] = task_id
            self._write(data)

    def finish(self, ids, key):
        ident = self._identifier(ids)
        with self._locked():
            data = self._read()
            if data.get(ident, {}).get('key') == key:
                del data[ident]
                self._write(data)

    def finish_task(self, task_id):
        with self._locked():
            data = self._read()
            matches = [key for key, value in data.items() if isinstance(value, dict) and value.get('scope') == self.scope and value.get('task_id') == task_id]
            for key in matches:
                del data[key]
            if matches:
                self._write(data)
