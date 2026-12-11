"""仅保存附件失败所需的标识和状态，不保存正文、凭据或异常原文。"""
from datetime import datetime, timezone
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import sys

from desktop.customers.wechat_collector.collector import CollectorError


class AttachmentLedger:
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
        return cls(base / 'heijin-wechat-collector' / 'attachment-ledger.sqlite3', client.draft_scope)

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
        conn.execute('''CREATE TABLE IF NOT EXISTS attachment_failure (
            scope TEXT NOT NULL, account TEXT NOT NULL, chat TEXT NOT NULL,
            source_id TEXT NOT NULL, kind TEXT NOT NULL, target_id INTEGER,
            status TEXT NOT NULL, error_code TEXT NOT NULL, updated_at TEXT NOT NULL,
            PRIMARY KEY(scope, account, chat, source_id, kind))''')
        return conn

    def failed(self, account, chat, source_id, kind, target_id, error_code):
        if (kind not in ('image', 'voice', 'video', 'file') or error_code not in ('handler_failed', 'missing_mapping', 'resource_missing', 'resource_database')
                or not source_id.isdecimal() or any(not isinstance(v, str) or not v or len(v) > 255 for v in (account, chat))):
            raise CollectorError('附件失败标识无效')
        target = target_id if isinstance(target_id, int) and not isinstance(target_id, bool) and target_id > 0 else None
        timestamp = datetime.now(timezone.utc).isoformat(timespec='seconds')
        with closing(self._connect()) as conn, conn:
            conn.execute('''INSERT INTO attachment_failure VALUES (?, ?, ?, ?, ?, ?, 'FAILED', ?, ?)
                ON CONFLICT(scope, account, chat, source_id, kind) DO UPDATE SET
                target_id=excluded.target_id, status='FAILED', error_code=excluded.error_code,
                updated_at=excluded.updated_at''',
                (self.scope, account, chat, source_id, kind, target, error_code, timestamp))

    def resolved(self, account, chat, source_id, kind):
        with closing(self._connect()) as conn, conn:
            conn.execute('''UPDATE attachment_failure SET status='RESOLVED', error_code='', updated_at=?
                WHERE scope=? AND account=? AND chat=? AND source_id=? AND kind=?''',
                (datetime.now(timezone.utc).isoformat(timespec='seconds'), self.scope, account, chat, source_id, kind))

    def list_entries(self):
        with closing(self._connect()) as conn, conn:
            return [dict(row) for row in conn.execute('''SELECT account, chat, source_id, kind, target_id,
                status, error_code, updated_at FROM attachment_failure WHERE scope=? ORDER BY updated_at DESC''', (self.scope,))]
