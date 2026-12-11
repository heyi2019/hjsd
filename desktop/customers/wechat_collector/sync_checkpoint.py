"""按 ERP 账号和微信会话保存员工选择与已归档的时间范围。"""
from contextlib import closing
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import os
from pathlib import Path
import sqlite3
import sys

from desktop.customers.wechat_collector.collector import CollectorError

_WECHAT_TZ = timezone(timedelta(hours=8))


@dataclass(frozen=True)
class SyncWindow:
    account: str
    chat: str
    since: str
    until: str


class SyncCheckpointStore:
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
        return cls(base / 'heijin-wechat-collector' / 'sync-checkpoints.sqlite3', client.draft_scope)

    def _connect(self):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if not self.path.exists():
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                os.close(fd)
            except FileExistsError:
                pass
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute('''CREATE TABLE IF NOT EXISTS sync_checkpoint (
            scope TEXT NOT NULL, account TEXT NOT NULL, chat TEXT NOT NULL,
            selected INTEGER NOT NULL DEFAULT 0, completed_since TEXT, completed_until TEXT,
            PRIMARY KEY(scope, account, chat))''')
        return conn

    @staticmethod
    def _identity(value):
        if not isinstance(value, str) or not value.strip() or len(value) > 255:
            raise CollectorError('微信账号或会话标识无效')
        return value

    def select(self, account, chats):
        account = self._identity(account)
        values = list(dict.fromkeys(self._identity(chat) for chat in chats))
        if not values:
            raise CollectorError('请选择业务会话')
        with closing(self._connect()) as conn, conn:
            conn.execute('UPDATE sync_checkpoint SET selected=0 WHERE scope=? AND account=?', (self.scope, account))
            for chat in values:
                conn.execute('''INSERT INTO sync_checkpoint(scope, account, chat, selected) VALUES(?, ?, ?, 1)
                    ON CONFLICT(scope, account, chat) DO UPDATE SET selected=1''', (self.scope, account, chat))

    def selected(self, account):
        account = self._identity(account)
        with closing(self._connect()) as conn:
            return [row['chat'] for row in conn.execute('''SELECT chat FROM sync_checkpoint
                WHERE scope=? AND account=? AND selected=1 ORDER BY chat''', (self.scope, account))]

    def progress(self, account):
        account = self._identity(account)
        with closing(self._connect()) as conn:
            return {row['chat']: dict(row) for row in conn.execute('''SELECT chat, selected,
                completed_since, completed_until FROM sync_checkpoint WHERE scope=? AND account=?''',
                (self.scope, account))}

    @staticmethod
    def _date_of(value):
        try:
            parsed = datetime.fromisoformat(value)
            if parsed.tzinfo is None or parsed.utcoffset() is None:
                raise ValueError
            return parsed.astimezone(_WECHAT_TZ).date()
        except (TypeError, ValueError, OverflowError) as exc:
            raise CollectorError('本地同步进度损坏，请检查后再同步') from exc

    def plan(self, account, chat, requested_since, incremental, now=None, *, preview=False):
        account, chat = self._identity(account), self._identity(chat)
        try:
            start = date.fromisoformat(requested_since)
        except (ValueError, TypeError) as exc:
            raise CollectorError('起始日期格式应为 YYYY-MM-DD') from exc
        now = now or datetime.now(timezone.utc)
        if now.tzinfo is None or now.utcoffset() is None:
            raise CollectorError('同步截止时间缺少时区')
        with closing(self._connect()) as conn:
            row = conn.execute('''SELECT selected, completed_until FROM sync_checkpoint
                WHERE scope=? AND account=? AND chat=?''', (self.scope, account, chat)).fetchone()
        if not preview and (row is None or not row['selected']):
            raise CollectorError('会话不在本次选择范围内')
        if incremental and row is not None and row['completed_until']:
            start = self._date_of(row['completed_until']) - timedelta(days=1)
        if start > now.astimezone(_WECHAT_TZ).date():
            raise CollectorError('起始日期不能晚于当前日期')
        return SyncWindow(account, chat, start.isoformat(), now.astimezone(timezone.utc).isoformat(timespec='seconds'))

    def finish(self, window):
        with closing(self._connect()) as conn, conn:
            conn.execute('BEGIN IMMEDIATE')
            row = conn.execute('''SELECT selected, completed_until FROM sync_checkpoint
                WHERE scope=? AND account=? AND chat=?''', (self.scope, window.account, window.chat)).fetchone()
            if row is None or not row['selected']:
                return False
            previous = row['completed_until']
            if previous and (date.fromisoformat(window.since) > self._date_of(previous)
                             or datetime.fromisoformat(window.until) <= datetime.fromisoformat(previous)):
                return False
            conn.execute('''UPDATE sync_checkpoint SET completed_since=?, completed_until=?
                WHERE scope=? AND account=? AND chat=?''',
                (window.since, window.until, self.scope, window.account, window.chat))
            return True
