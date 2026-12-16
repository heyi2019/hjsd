"""校验网页所选本机会话，并调度同步工作。"""
from datetime import date
import re
import secrets
import sqlite3
import threading

from desktop.customers.wechat_collector.collector import CollectorError
from desktop.customers.wechat_collector.sync.session_directory import is_business_session, is_unsupported_group, session_directory
from desktop.customers.wechat_collector.version import COLLECTOR_VERSION


class WebController:
    def __init__(self, runner, sync, on_busy=None, timer_factory=threading.Timer, is_busy=None, pending_scope=None, attachments=None, retry_attachment=None, sync_progress=None):
        self.runner, self.sync, self.on_busy = runner, sync, on_busy or (lambda _value: None)
        self.timer_factory, self.is_busy = timer_factory, is_busy or (lambda: False)
        self.accounts, self.account, self.sessions = set(), None, {}
        self.account_details = []
        self.lock = threading.Lock()
        self.job = {'status': 'IDLE', 'message': ''}
        self.pending_confirmation = None
        self.pending_scope = pending_scope or (lambda: None)
        self.attachments = attachments or (lambda: [])
        self.retry_attachment = retry_attachment
        self.sync_progress = sync_progress
        self.auto_scope, self.auto_minutes, self.auto_timer = None, None, None

    def close(self):
        with self.lock:
            self.auto_scope = None
            if self.auto_timer: self.auto_timer.cancel()
            self.auto_timer = None

    def schedule_auto(self):
        with self.lock:
            if self.auto_scope is None: return
            if self.auto_timer: self.auto_timer.cancel()
            timer = self.timer_factory(self.auto_minutes * 60, self.fire_auto)
            timer.daemon = True
            self.auto_timer = timer
            timer.start()

    def fire_auto(self):
        with self.lock:
            scope = self.auto_scope.copy() if self.auto_scope else None
            self.auto_timer = None
        if scope is None: return
        if self.is_busy():
            self.schedule_auto()
            return
        try: self.dispatch('sync', scope)
        except CollectorError: self.schedule_auto()

    def confirm_attachment(self, chat, source, filename):
        event = threading.Event()
        confirmation = {'id': secrets.token_urlsafe(16), 'chat': chat, 'source': source, 'filename': filename}
        with self.lock:
            self.pending_confirmation = (confirmation, event, [])
            self.job = {'status': 'WAITING_CONFIRMATION', 'message': '请确认附件归属', 'confirmation': confirmation}
        event.wait(120)
        with self.lock:
            current = self.pending_confirmation
            self.pending_confirmation = None
            self.job = {'status': 'RUNNING', 'message': '正在同步'}
        return bool(current and current[2] and current[2][0])

    def _sync_times(self, account, chats):
        if not self.sync_progress:
            return {}
        try:
            progress = self.sync_progress(account)
        except (OSError, sqlite3.Error, CollectorError):
            return {}
        return {chat: progress.get(chat, {}).get('completed_until') for chat in chats}

    def dispatch(self, command, data):
        if command == 'version' and not data:
            return {'version': COLLECTOR_VERSION}
        if command == 'cached_accounts' and not data:
            with self.lock: return {'accounts': [dict(row) for row in self.account_details]}
        if command == 'accounts' and not data:
            rows = self.runner(['accounts', '--json'])
            if not isinstance(rows, list) or any(not isinstance(row, dict) or not isinstance(row.get('wxid'), str) or not row['wxid'] for row in rows):
                raise CollectorError('微信账号列表无效')
            details = []
            for row in rows:
                account = row['wxid']
                item = {'wxid': account}
                match = re.fullmatch(r'(wxid_[A-Za-z0-9]+)_[0-9a-fA-F]{4}', account)
                if match:
                    username = match.group(1)
                    try:
                        profile = self.runner(['contacts', 'detail', username, '--wxid', account, '--json'])
                        if isinstance(profile, dict) and profile.get('username') == username and isinstance(profile.get('nick_name'), str) and profile['nick_name'].strip():
                            item['display_name'] = profile['nick_name'].strip()
                    except CollectorError:
                        pass
                details.append(item)
            with self.lock:
                self.accounts = {row['wxid'] for row in rows}
                self.account_details = details
            return {'accounts': details}
        if command == 'sender_names' and set(data) == {'account', 'senders'}:
            account, senders = data['account'], data['senders']
            if not isinstance(account, str) or not isinstance(senders, list) or len(senders) > 100 or any(not isinstance(sender, str) or not sender or len(sender) > 128 for sender in senders):
                raise CollectorError('发送人查询范围无效')
            with self.lock:
                if account not in self.accounts: raise CollectorError('微信账号不可用')
            names = {}
            for sender in dict.fromkeys(senders):
                if sender == 'SYSTEM' or sender.startswith('-'): continue
                try: profile = self.runner(['contacts', 'detail', sender, '--wxid', account, '--json'])
                except CollectorError: continue
                if not isinstance(profile, dict) or profile.get('username') != sender: continue
                for field in ('remark', 'nick_name'):
                    name = profile.get(field)
                    if isinstance(name, str) and name.strip():
                        names[sender] = name.strip()
                        break
            return {'names': names}
        if command == 'sessions' and set(data) in ({'account'}, {'account', 'limit'}):
            account = data['account']
            limit = data.get('limit')
            if limit is not None and (type(limit) is not int or not 1 <= limit <= 1000):
                raise CollectorError('读取数量须为 1 至 1000')
            with self.lock:
                if account not in self.accounts or self.auto_scope is not None or self.job['status'] in ('RUNNING', 'WAITING_CONFIRMATION'): raise CollectorError('请先停止自动同步再读取会话')
            rows, offset = [], 0
            while True:
                page = self.runner(['sessions', 'list', '--wxid', account, '--limit', '200', '--offset', str(offset), '--json'])
                if not isinstance(page, list) or len(page) > 200: raise CollectorError('微信会话列表无效')
                rows.extend(page); offset += len(page)
                if len(page) < 200: break
                if offset >= 100000: raise CollectorError('会话数量超过上限')
            if any(not isinstance(row, dict) or not isinstance(row.get('username'), str) or not row['username'] for row in rows):
                raise CollectorError('微信会话标识无效')
            unsupported_count = sum(is_unsupported_group(row) for row in rows)
            rows = [row for row in rows if is_business_session(row)]
            if limit is None:
                try: rows, labels = session_directory(account, rows, self.runner)
                except CollectorError: labels = {}
            else:
                rows = [row for row in rows if type(row.get('last_timestamp')) is int and row['last_timestamp'] > 0]
                rows.sort(key=lambda row: row['last_timestamp'], reverse=True)
                rows, labels = rows[:limit], {}
            rows = [{**row, 'is_group': bool(row.get('is_group') or row.get('kind') == 'group')} for row in rows]
            by_id = {row['username']: row for row in rows}
            if len(by_id) != len(rows): raise CollectorError('微信会话标识重复')
            with self.lock:
                self.account, self.sessions = account, by_id
            times = self._sync_times(account, by_id)
            return {'unsupported_count': unsupported_count, 'sessions': [{'username': row['username'], 'display_name': row.get('display_name') or row['username'],
                                  'is_group': bool(row.get('is_group') or row.get('kind') == 'group'), 'contact_only': bool(row.get('contact_only')),
                                  'last_timestamp': row.get('last_timestamp') if type(row.get('last_timestamp')) is int else None,
                                  **({'synced_until': times[row['username']]} if row['username'] in times else {}),
                                  'labels': labels.get(row['username'], [])} for row in rows]}
        if command == 'job' and not data:
            with self.lock: return dict(self.job)
        if command == 'restore_scope' and not data:
            pending = self.pending_scope()
            if not isinstance(pending, dict) or not isinstance(pending.get('items'), list) or not isinstance(pending.get('remaining'), list):
                raise CollectorError('没有可恢复的同步范围')
            with self.lock:
                if pending.get('account') != self.account or self.auto_scope is not None or self.job['status'] in ('RUNNING', 'WAITING_CONFIRMATION'):
                    raise CollectorError('请先停止任务并读取原微信账号的会话')
                chats = []
                for item in pending['items']:
                    if not isinstance(item, dict): raise CollectorError('原同步范围无效')
                    source = item.get('source_id')
                    session = self.sessions.get(source)
                    if session is None or item.get('kind') != ('GROUP' if session.get('is_group') else 'PRIVATE'):
                        raise CollectorError('原会话缺失或类型已变化，无法恢复')
                    chats.append(source)
                if not chats or len(chats) != len(set(chats)) or any(source not in chats for source in pending['remaining']):
                    raise CollectorError('原同步范围无效')
            return {'chats': chats, 'remaining': len(pending['remaining'])}
        if command == 'attachments' and not data:
            rows = [row for row in self.attachments() if row.get('status') == 'FAILED']
            fields = ('account', 'chat', 'source_id', 'kind', 'error_code')
            return {'items': [{field: row.get(field) for field in fields} for row in rows[:500]], 'truncated': len(rows) > 500}
        if command == 'retry_attachment' and set(data) == {'account', 'chat', 'source_id', 'kind'}:
            if any(not isinstance(value, str) or not value or len(value) > 255 for value in data.values()):
                raise CollectorError('附件标识无效')
            entries = [row for row in self.attachments() if row.get('status') == 'FAILED' and all(row.get(key) == value for key, value in data.items())]
            if len(entries) != 1 or not self.retry_attachment: raise CollectorError('附件失败记录不存在，请重新读取')
            with self.lock:
                if self.auto_scope is not None or self.job['status'] in ('RUNNING', 'WAITING_CONFIRMATION'):
                    raise CollectorError('请先停止当前任务或自动同步')
                self.job = {'status': 'RUNNING', 'message': '正在重试附件'}
            self.on_busy(True)
            def retry():
                try:
                    self.retry_attachment(entries[0])
                    with self.lock: self.job = {'status': 'COMPLETE', 'message': '附件重试完成'}
                except Exception as exc:
                    with self.lock: self.job = {'status': 'FAILED', 'message': str(exc) if isinstance(exc, CollectorError) else '附件重试失败，请重新同步或检查微信数据'}
                finally: self.on_busy(False)
            threading.Thread(target=retry, daemon=True).start()
            return {'status': 'RUNNING'}
        if command == 'auto_state' and not data:
            with self.lock: return {'enabled': self.auto_scope is not None, 'minutes': self.auto_minutes, 'scope': self.auto_scope}
        if command == 'auto_stop' and not data:
            self.close()
            return {'enabled': False}
        if command == 'auto_start' and set(data) == {'account', 'chats', 'since', 'incremental', 'minutes'}:
            minutes = data['minutes']
            chats = data['chats']
            if type(minutes) is not int or not 1 <= minutes <= 1440 or data['incremental'] is not True:
                raise CollectorError('请启用续传并设置 1 至 1440 分钟的间隔')
            try:
                if not isinstance(data['since'], str) or date.fromisoformat(data['since']) > date.today(): raise ValueError
            except ValueError as exc: raise CollectorError('同步起始日期无效') from exc
            if not isinstance(chats, list) or not chats or len(chats) > 1000 or any(not isinstance(chat, str) for chat in chats) or len(set(chats)) != len(chats):
                raise CollectorError('所选会话无效')
            with self.lock:
                if self.auto_scope is not None or self.job['status'] in ('RUNNING', 'WAITING_CONFIRMATION') or data['account'] != self.account or any(chat not in self.sessions for chat in chats):
                    raise CollectorError('账号或会话已变化，请重新读取')
                self.auto_scope = {key: data[key] for key in ('account', 'chats', 'since', 'incremental')}
                self.auto_scope['chats'] = list(chats)
                self.auto_minutes = minutes
            self.schedule_auto()
            return {'enabled': True, 'minutes': minutes}
        if command == 'init_keys' and set(data) == {'account'}:
            account = data['account']
            with self.lock:
                if account not in self.accounts or self.auto_scope is not None or self.job['status'] in ('RUNNING', 'WAITING_CONFIRMATION'):
                    raise CollectorError('账号不可用或已有任务进行中')
                self.job = {'status': 'RUNNING', 'message': '正在初始化微信连接'}
            self.on_busy(True)
            def initialize():
                try:
                    result = self.runner(['keys', 'sync', '--scope', 'chat', '--wxid', account, '--no-interactive', '--json'])
                    incomplete = not isinstance(result, list) or not result or any(not isinstance(row, dict) or row.get('pending') or row.get('timed_out') for row in result)
                    with self.lock: self.job = {'status': 'PARTIAL' if incomplete else 'COMPLETE', 'message': '部分微信数据库密钥未获取，请重试' if incomplete else '微信连接初始化完成'}
                except Exception as exc:
                    with self.lock: self.job = {'status': 'FAILED', 'message': str(exc) if isinstance(exc, CollectorError) else '微信连接初始化失败'}
                finally: self.on_busy(False)
            threading.Thread(target=initialize, daemon=True).start()
            return {'status': 'RUNNING'}
        if command == 'confirm_attachment' and set(data) == {'id', 'confirmed'} and type(data['confirmed']) is bool:
            with self.lock:
                current = self.pending_confirmation
                if not current or data['id'] != current[0]['id'] or current[2]: raise CollectorError('附件确认已失效')
                current[2].append(data['confirmed'])
                current[1].set()
            return {'accepted': True}
        if command == 'sync' and set(data) == {'account', 'chats', 'since', 'incremental'}:
            chats, since, incremental = data['chats'], data['since'], data['incremental']
            try:
                if not isinstance(since, str) or date.fromisoformat(since) > date.today(): raise ValueError
            except ValueError as exc: raise CollectorError('同步起始日期无效') from exc
            if not isinstance(chats, list) or not chats or len(chats) > 1000 or any(not isinstance(chat, str) for chat in chats) or len(set(chats)) != len(chats) or type(incremental) is not bool:
                raise CollectorError('所选会话无效')
            with self.lock:
                if (self.job['status'] in ('RUNNING', 'WAITING_CONFIRMATION') or data['account'] != self.account
                        or any(chat not in self.sessions for chat in chats)
                        or (self.auto_scope is not None and self.auto_scope != data)):
                    raise CollectorError('账号或会话已变化，请重新读取')
                chosen = [self.sessions[chat].copy() for chat in chats]
                self.job = {'status': 'RUNNING', 'message': '正在同步'}
            self.on_busy(True)
            def progress(message):
                with self.lock: self.job = {'status': 'RUNNING', 'message': str(message)}
            def work():
                try:
                    result = self.sync(data['account'], chosen, since, incremental, progress)
                    errors = result.get('errors', [])
                    times = self._sync_times(data['account'], chats)
                    with self.lock: self.job = {'account': data['account'], 'sync_times': times, 'status': 'PARTIAL' if errors else 'COMPLETE', 'message': '；'.join(errors) if errors else '同步完成', 'count': result.get('count', 0)}
                except Exception as exc:
                    with self.lock: self.job = {'status': 'FAILED', 'message': str(exc) if isinstance(exc, CollectorError) else '同步失败，请检查助手状态'}
                finally:
                    self.on_busy(False)
                    self.schedule_auto()
            threading.Thread(target=work, daemon=True).start()
            return {'status': 'RUNNING'}
        raise CollectorError('不支持的操作')
