"""宜游轩微信业务会话采集助手。"""
from datetime import date, datetime, timedelta, timezone
import queue
import sys
import threading
import tkinter as tk
from tkinter import ttk, messagebox

from desktop.customers.wechat_collector.collector import Collector, CollectorError
from desktop.customers.wechat_collector.reply.reply_window import ReplyWindow
from desktop.customers.wechat_collector.analysis import run_batch_analysis, resume_batch_analysis
from desktop.customers.wechat_collector.sync.drafts import DraftStore
from desktop.customers.wechat_collector.openai_network import OpenAINetwork, preference
from desktop.customers.wechat_collector.transport import ErpClient, run_wxkit
from desktop.customers.wechat_collector.auth.secure_store import SecureVault
from desktop.customers.wechat_collector.auth.login_session import remember_login, restore_login, server_from_launch
from desktop.customers.wechat_collector.auth.browser_login import login_via_browser
from desktop.customers.wechat_collector.media.voice import VoiceCache
from desktop.customers.wechat_collector.media.media_collector import make_media_collector
from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
from desktop.customers.wechat_collector.sync.sync_checkpoint import SyncCheckpointStore
from desktop.customers.wechat_collector.sync.auto_sync import AutoSyncController
from desktop.customers.wechat_collector.sync.session_directory import is_business_session, session_directory
from desktop.customers.wechat_collector.sync.sync_task_drafts import MAX_SYNC_ITEMS, SyncTaskDraftStore
from desktop.customers.wechat_collector.sync.sync_task_workflow import sync_selected
from desktop.customers.wechat_collector.bridge.web_bridge import BridgeIdentity, WebBridge
from desktop.customers.wechat_collector.bridge.web_controller import WebController
from desktop.customers.wechat_collector.updates.update_install import acknowledge_startup, launch_update
from desktop.customers.wechat_collector.version import COLLECTOR_VERSION
from desktop.customers.wechat_collector.auth.windows_protocol import register_protocol as register_windows_protocol
from desktop.customers.wechat_collector import permissions as system_permissions


def _selected_sessions(application):
    visible = getattr(application, 'visible_sessions', application.sessions)
    selected = {visible[i].get('username') for i in application.listbox.curselection()}
    visible_ids = {item.get('username') for item in visible}
    selected.update(getattr(application, 'selected_chats', set()) - visible_ids)
    return [item for item in application.sessions if item.get('username') in selected]


class Application(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title(f'宜游轩 ERP · 微信助手 v{COLLECTOR_VERSION}')
        self.geometry('600x180')
        self.events = queue.Queue()
        self.client = None
        self.web_bridge = None
        self.openai_network = None
        self.web_controller = None
        self.accounts = []
        self.sessions = []
        self.visible_sessions = []
        self.selected_chats = set()
        self.sessions_progress = {}
        self.sessions_labels = {}
        self.last_sync_results = []
        self.sessions_account = None
        self.busy = False
        self.login_generation = 0
        self.recovery_attempt = 0
        self.launch_server = server_from_launch(sys.argv[1:])
        self.pending_launch_server = None
        self.build()
        if sys.platform == 'win32' and getattr(sys, 'frozen', False):
            try:
                register_windows_protocol(sys.executable)
            except OSError:
                self.after(0, lambda: messagebox.showwarning('网页连接未注册', '请联系管理员运行安装包内的“注册网页打开助手.ps1”，然后重试。', parent=self))
        if sys.platform == 'darwin':
            self.createcommand('::tk::mac::LaunchURL', self.handle_open_url)
        self.after(100, self.drain)
        self.after(0, self.restore_saved_login)
        self.protocol('WM_DELETE_WINDOW', self.close_application)

    def handle_open_url(self, *urls):
        server = server_from_launch(urls)
        if not server:
            return
        if self.busy or self.web_job_active():
            self.pending_launch_server = server
            self.status.set('收到网页连接请求，当前任务完成后继续。')
            return
        self.apply_launch_server(server)

    def apply_launch_server(self, server):
        if self.client:
            if self.client.server != server:
                self.status.set('网页地址与当前 ERP 不一致，请先退出当前账号。')
            else:
                client, username = self.client, self.user.get()
                def check():
                    try:
                        result = client.get('/auth/me')
                    except CollectorError as exc:
                        if exc.code == 'auth_expired': return False
                        raise
                    return isinstance(result, dict) and result.get('username') == username
                def done(valid):
                    if self.client is not client: return
                    if valid:
                        if not self.web_bridge:
                            self.start_web_bridge(client, username)
                        self.status.set('ERP 已登录，请返回网页连接助手。')
                    else:
                        self.status.set('ERP 登录已失效，正在打开网页重新授权。')
                        self.after(0, self.web_login)
                self.start(check, done, allow_auto=True)
            return
        if getattr(self, 'recovery_attempt', 0) and self.url.get() == server:
            self.launch_server = server
            self.status.set('ERP 暂时不可用，恢复后自动连接。')
            return
        self.url.set(server)
        self.status.set('正在打开 ERP 网页进行授权。')
        self.after(0, self.web_login)

    def process_pending_launch(self):
        if self.pending_launch_server and not self.busy and not self.web_job_active():
            server, self.pending_launch_server = self.pending_launch_server, None
            self.apply_launch_server(server)

    def set_network(self, client, enabled=None):
        if self.openai_network:
            self.openai_network.stop.set()
            self.openai_network = None
        self.network_enabled.set(False)
        self.network_status.set("")
        if client is None or not client.draft_scope:
            self.network_toggle.configure(state="disabled")
            return
        self.network_toggle.configure(state="normal")
        try:
            identity = preference(client, enabled)
        except (OSError, CollectorError):
            self.network_status.set("本机授权设置读写失败")
            return
        if identity:
            self.network_enabled.set(True)
            network = self.openai_network = OpenAINetwork(client, identity)

            def refresh():
                if self.openai_network is network:
                    self.network_status.set(network.status)
                    self.after(1000, refresh)
            refresh()

    def stop_web_bridge(self):
        self.set_network(None)
        if self.web_controller:
            self.web_controller.close()
        if self.web_bridge:
            self.web_bridge.close()
            self.web_bridge = None
        self.web_controller = None

    def close_application(self):
        if self.busy or self.web_job_active():
            self.status.set('任务正在进行，请完成后关闭助手。')
            return
        self.stop_web_bridge()
        self.destroy()

    def web_job_active(self):
        return bool(self.web_controller and self.web_controller.dispatch('job', {})['status'] in ('RUNNING', 'WAITING_CONFIRMATION'))

    def start_web_bridge(self, client, username):
        self.stop_web_bridge()
        def pending_scope():
            with SyncTaskDraftStore.for_client(client).session() as draft:
                entry = draft.current()
                if not isinstance(entry, dict): return None
                payload = entry.get('payload') or {}
                return {'account': payload.get('account'), 'items': payload.get('items'), 'remaining': entry.get('remaining')}
        def retry_attachment(entry):
            ledger = AttachmentLedger.for_client(client)
            recognition = client.get('/wechat/recognition-settings')
            with VoiceCache(run_wxkit) as cache:
                collector = self.make_collector(client, cache, recognition, ledger)
                collector.retry_attachment(entry)
        controller = WebController(run_wxkit, lambda account, chosen, since, incremental, progress: self.web_sync(client, account, chosen, since, incremental, progress),
                                   on_busy=lambda value: self.events.put(('web-busy', value, None)), is_busy=lambda: self.busy, pending_scope=pending_scope,
                                   sync_progress=lambda account: SyncCheckpointStore.for_client(client).progress(account),
                                   attachments=lambda: AttachmentLedger.for_client(client).list_entries(), retry_attachment=retry_attachment)
        updating = threading.Event()
        dispatch_lock = threading.Lock()

        def dispatch(command, data):
            with dispatch_lock:
                if updating.is_set():
                    raise CollectorError('助手正在更新，请稍后重新连接')
                if command == 'version' and not data:
                    return {'version': COLLECTOR_VERSION, 'can_update': bool(getattr(sys, 'frozen', False))}
                if command == 'open_reply':
                    target = data.get('conversation_id')
                    if set(data) != {'conversation_id'} or type(target) is not int or not 0 < target <= 2**53 - 1:
                        raise CollectorError('会话编号无效')
                    self.events.put(('open-reply', (client, target), None))
                    return {'queued': True}
                if command == 'update' and set(data) == {'version'}:
                    if self.busy or self.auto_controller.enabled or self.web_job_active() or controller.dispatch('auto_state', {})['enabled']:
                        raise CollectorError('请先完成任务并停止自动同步')
                    updating.set()
                    self.events.put(('update', (client, data['version'], updating), None))
                    return {'queued': True}
                return dispatch_normal(command, data)

        def dispatch_normal(command, data):
            if command == 'accounts' and not data and self.busy:
                return controller.dispatch('cached_accounts', {})
            if command not in ('job', 'confirm_attachment', 'auto_state', 'auto_stop') and self.busy:
                raise CollectorError('助手正在执行其他操作，请稍后重试')
            if command == 'auto_start' and self.auto_controller.enabled:
                raise CollectorError('请先停止助手高级设置中的自动同步')
            return controller.dispatch(command, data)
        try:
            self.web_bridge = WebBridge(BridgeIdentity(client, username), dispatch)
            self.web_controller = controller
            self.web_bridge.start()
            self.set_network(client)
        except OSError:
            self.web_bridge = None
            self.web_controller = None
            self.status.set('无法启动网页连接，请检查是否已打开其他微信助手。')

    def build(self):
        root = ttk.Frame(self, padding=16)
        root.pack(fill='both', expand=True)
        ttk.Label(root, text='宜游轩 ERP · 微信助手', font=('TkDefaultFont', 16, 'bold')).pack(anchor='w')
        ttk.Label(root, text='请在宜游轩 ERP 网页选择微信会话并操作同步。').pack(anchor='w', pady=(6, 2))
        self.status = tk.StringVar(value='请在 ERP 网页的「微信线索」点击「连接微信」。')
        ttk.Label(root, textvariable=self.status, wraplength=760).pack(anchor='w', pady=4)
        toolbar = ttk.Frame(root)
        toolbar.pack(anchor='w')
        ttk.Button(toolbar, text='AI 回复小窗', command=self.open_reply_window).pack(side='left')
        if sys.platform == 'darwin':
            ttk.Button(toolbar, text='权限设置', command=self.open_permissions).pack(side='left', padx=6)
        self.advanced_button = ttk.Button(toolbar, text='高级设置', command=self.toggle_advanced)
        self.advanced_button.pack(side='left', padx=6)
        frame = ttk.Frame(root)
        self.advanced_frame = frame
        self.url = tk.StringVar()
        self.user = tk.StringVar()
        self.since = tk.StringVar(value=(date.today() - timedelta(days=6)).isoformat())
        self.incremental = tk.BooleanVar(value=True)
        self.login_controls = ttk.Frame(frame); self.login_controls.pack(fill='x', pady=(8, 2))
        self.web_login_button = ttk.Button(self.login_controls, text='使用 ERP 网页登录', command=self.web_login); self.web_login_button.pack(side='left')
        self.logout_button = ttk.Button(self.login_controls, text='退出登录', command=self.logout); self.logout_button.pack(side='left', padx=5)
        network = ttk.Frame(frame)
        network.pack(fill="x", pady=3)
        self.network_enabled = tk.BooleanVar(value=False)
        self.network_status = tk.StringVar()
        self.network_toggle = ttk.Checkbutton(network, text="允许 ERP 经本机网络连接 OpenAI（仅加密流量）",
                                              state="disabled", variable=self.network_enabled,
                                              command=lambda: self.set_network(self.client, self.network_enabled.get()))
        self.network_toggle.pack(side="left")
        ttk.Label(network, textvariable=self.network_status).pack(side="left", padx=8)
        controls = ttk.Frame(frame); controls.pack(fill='x', pady=(2, 8))
        self.account_button = ttk.Button(controls, text='读取微信账号', command=self.load_accounts); self.account_button.pack(side='left', padx=5)
        self.account = ttk.Combobox(controls, state='readonly', width=28); self.account.pack(side='left', padx=5)
        self.account.bind('<<ComboboxSelected>>', self.account_changed)
        self.key_button = ttk.Button(controls, text='初始化密钥', command=self.init_keys); self.key_button.pack(side='left', padx=5)
        self.load_button = ttk.Button(controls, text='读取会话', command=self.load_sessions); self.load_button.pack(side='left')
        ttk.Label(frame, text='选择需要同步的业务私信和已成单交易群（可多选）').pack(anchor='w')
        search_row = ttk.Frame(frame); search_row.pack(fill='x', pady=3)
        ttk.Label(search_row, text='搜索会话或标签').pack(side='left')
        self.session_search = tk.StringVar()
        self.search_entry = ttk.Entry(search_row, textvariable=self.session_search); self.search_entry.pack(side='left', fill='x', expand=True, padx=5)
        self.selection_status = tk.StringVar(value='已选 0 个会话')
        ttk.Label(search_row, textvariable=self.selection_status).pack(side='left')
        self.results_button = ttk.Button(search_row, text='查看同步结果', command=self.show_sync_results); self.results_button.pack(side='left', padx=5)
        self.restore_scope_button = ttk.Button(search_row, text='恢复未完成范围', command=self.restore_sync_scope); self.restore_scope_button.pack(side='left', padx=5)
        self.session_search.trace_add('write', self.filter_sessions)
        selection_row = ttk.Frame(frame); selection_row.pack(fill='x')
        self.select_visible_button = ttk.Button(selection_row, text='选择当前筛选结果', command=self.select_visible_sessions); self.select_visible_button.pack(side='left')
        self.clear_selection_button = ttk.Button(selection_row, text='清空全部选择', command=self.clear_session_selection); self.clear_selection_button.pack(side='left', padx=5)
        ttk.Label(selection_row, text='仅选择公司业务会话；选择后请核对').pack(side='left', padx=5)
        self.listbox = tk.Listbox(frame, selectmode='extended', exportselection=False)
        self.listbox.pack(fill='both', expand=True, pady=8)
        self.listbox.bind('<<ListboxSelect>>', self.session_selection_changed)
        lower = ttk.Frame(frame); lower.pack(fill='x')
        ttk.Label(lower, text='首次/手动起始日期').pack(side='left')
        self.since_entry = ttk.Entry(lower, textvariable=self.since, width=14); self.since_entry.pack(side='left', padx=5)
        self.preview_button = ttk.Button(lower, text='预览范围', command=self.preview); self.preview_button.pack(side='left', padx=4)
        self.sync_button = ttk.Button(lower, text='同步选中会话', command=self.sync); self.sync_button.pack(side='left', padx=8)
        self.resume_button = ttk.Button(lower, text='恢复未完成分析', command=self.resume); self.resume_button.pack(side='left', padx=8)
        self.failures_button = ttk.Button(lower, text='附件失败记录', command=self.show_attachments); self.failures_button.pack(side='left', padx=8)
        self.incremental_control = ttk.Checkbutton(frame, text='从上次进度续传（往前回扫一天）；取消后按手动日期同步', variable=self.incremental, command=self.auto_scope_changed)
        self.incremental_control.pack(anchor='w')
        auto_row = ttk.Frame(frame); auto_row.pack(fill='x', pady=4)
        ttk.Label(auto_row, text='自动增量同步间隔（分钟，1–1440）').pack(side='left')
        self.auto_minutes = tk.StringVar(value='15')
        self.auto_interval = ttk.Entry(auto_row, textvariable=self.auto_minutes, width=6); self.auto_interval.pack(side='left', padx=5)
        self.auto_button = ttk.Button(auto_row, text='开启自动同步', command=self.toggle_auto); self.auto_button.pack(side='left', padx=5)
        self.auto_status = tk.StringVar(value='自动同步未开启；每次启动助手都需要重新开启。')
        ttk.Label(frame, textvariable=self.auto_status, wraplength=760).pack(anchor='w')
        self.buttons = [self.web_login_button, self.logout_button, self.account_button, self.key_button, self.load_button, self.preview_button, self.sync_button, self.resume_button, self.failures_button, self.results_button, self.restore_scope_button, self.select_visible_button, self.clear_selection_button]
        self.auto_controller = AutoSyncController(self.after, self.after_cancel, self.current_auto_scope,
                                                  lambda: self.busy, self.sync, self.auto_state_changed)

    def open_reply_window(self, conversation_id=None):
        if not self.client:
            self.status.set('请先在 ERP 微信线索页面点击「连接微信」。')
            return
        window = getattr(self, 'reply_window', None)
        if window and window.winfo_exists() and window.client is self.client:
            window.deiconify()
            window.lift()
            if conversation_id is not None:
                window.focus_conversation(conversation_id)
        else:
            self.reply_window = ReplyWindow(self, conversation_id)

    def toggle_advanced(self):
        if self.advanced_frame.winfo_manager():
            self.advanced_frame.pack_forget(); self.advanced_button.configure(text='高级设置'); self.geometry('600x180')
        else:
            self.advanced_frame.pack(fill='both', expand=True); self.advanced_button.configure(text='收起高级设置'); self.geometry('820x800')

    def open_permissions(self):
        """集中展示所有 Mac 系统权限及状态，一次性开启，避免用到才提示。"""
        window = tk.Toplevel(self)
        window.title('权限设置')
        window.geometry('640x340')
        window.transient(self)
        head = ttk.Frame(window, padding=(16, 14, 16, 6))
        head.pack(fill='x')
        ttk.Label(head, text='系统权限', font=('TkDefaultFont', 13, 'bold')).pack(anchor='w')
        ttk.Label(head, text='首次使用请逐项开启；开启后点“重新检测”确认。', wraplength=600).pack(anchor='w', pady=(4, 0))
        rows = ttk.Frame(window, padding=(16, 6))
        rows.pack(fill='both', expand=True)

        def refresh():
            for child in list(rows.winfo_children()):
                child.destroy()
            for item in system_permissions.all_permissions():
                card = ttk.LabelFrame(rows, text=item['name'], padding=10)
                card.pack(fill='x', pady=5)
                line = ttk.Frame(card)
                line.pack(fill='x')
                text = f"{item['purpose']}\n状态：{system_permissions.status_text(item['status'])}"
                ttk.Label(line, text=text, wraplength=420, justify='left').pack(side='left', fill='x', expand=True)
                ttk.Button(line, text='去开启', command=lambda url=item['url']: system_permissions.open_settings(url)).pack(side='right', padx=(8, 0))
                if item['key'] == 'screen_capture' and sys.platform == 'darwin' and item['status'] is not True:
                    ttk.Button(line, text='申请授权', command=lambda: (system_permissions.request_screen_capture(), refresh())).pack(side='right', padx=(8, 0))
                ttk.Label(card, text=f"位置：{item['settings_path']}", foreground='#666').pack(anchor='w', pady=(4, 0))

        refresh()
        bar = ttk.Frame(window, padding=(16, 6, 16, 14))
        bar.pack(fill='x')
        ttk.Button(bar, text='重新检测', command=refresh).pack(side='left')

    def current_auto_scope(self):
        if not self.client or not self.client.draft_scope or not self.incremental.get():
            return None
        account = self.account.get()
        if not account or account != self.sessions_account:
            return None
        selected = [item.get('username') for item in _selected_sessions(self)]
        if not selected or any(not isinstance(chat, str) or not chat for chat in selected):
            return None
        return self.client.draft_scope, self.login_generation, account, tuple(sorted(selected))

    def auto_state_changed(self, enabled, message):
        self.auto_status.set(message)
        self.auto_button.configure(text='停止自动同步' if enabled else '开启自动同步', state='normal' if enabled or not self.busy else 'disabled')
        self.auto_interval.configure(state='disabled' if enabled or self.busy else 'normal')
        self.web_login_button.configure(state='disabled' if enabled or self.busy else 'normal')

    def auto_scope_changed(self, _event=None):
        if self.auto_controller.enabled and self.current_auto_scope() != self.auto_controller.scope:
            self.auto_controller.stop('登录账号、微信账号、所选范围或续传设置已变化，自动同步已停止。')

    def toggle_auto(self):
        if self.auto_controller.enabled:
            self.auto_controller.stop('自动同步已停止；正在执行的同步会继续完成。')
            return
        if self.web_controller and self.web_controller.dispatch('auto_state', {})['enabled']:
            self.auto_status.set('请先在 ERP 网页停止自动同步。')
            return
        try:
            self.auto_controller.start(self.current_auto_scope(), self.auto_minutes.get())
        except ValueError as exc:
            self.auto_status.set(str(exc))

    def set_busy(self, busy):
        self.busy = busy
        state = 'disabled' if busy else 'normal'
        for control in [*self.buttons, self.since_entry, self.listbox, self.incremental_control, *([self.search_entry] if hasattr(self, 'search_entry') else [])]:
            control.configure(state=state)
        self.account.configure(state='disabled' if busy else 'readonly')
        if hasattr(self, 'auto_controller'):
            self.auto_interval.configure(state='disabled' if busy or self.auto_controller.enabled else 'normal')
            self.auto_button.configure(state='normal' if self.auto_controller.enabled or not busy else 'disabled')
            self.web_login_button.configure(state='disabled' if busy or self.auto_controller.enabled else 'normal')

    def start(self, action, done, *, allow_auto=False):
        if self.busy:
            return
        if not allow_auto and self.web_controller and self.web_controller.dispatch('auto_state', {})['enabled']:
            self.status.set('请先在 ERP 网页停止自动同步。')
            return
        self.set_busy(True)
        def work():
            try: self.events.put((done, action(), None))
            except Exception as exc: self.events.put((done, None, str(exc)))
        threading.Thread(target=work, daemon=True).start()

    def finish_update(self, _result):
        self.stop_web_bridge()
        self.destroy()

    def drain(self):
        try:
            while True:
                done, value, error = self.events.get_nowait()
                if done == 'reply-refresh':
                    window = getattr(self, 'reply_window', None)
                    client, ids = value
                    if client is self.client and window and window.winfo_exists():
                        window.refresh_titles(ids)
                    continue
                if done == 'open-reply':
                    client, target = value
                    if client is self.client:
                        self.open_reply_window(target)
                    continue
                if done == 'update':
                    client, version, updating = value
                    if client is not self.client or self.busy or self.auto_controller.enabled or self.web_job_active():
                        updating.clear()
                        self.status.set('当前任务或账号已变化，请重新发起更新。')
                        continue
                    self.status.set('正在下载并校验更新，完成后助手将自动重启。')
                    def prepare(client=client, version=version, updating=updating):
                        try:
                            launch_update(client.server, version)
                        except Exception as exc:
                            updating.clear()
                            raise CollectorError('更新失败，已保留旧版。请重试或手动下载安装。') from exc
                    self.start(prepare, self.finish_update)
                    continue
                if done == 'status':
                    self.status.set(value)
                    continue
                if done == 'web-busy':
                    self.set_busy(value)
                    if not value: self.process_pending_launch()
                    continue
                self.set_busy(False)
                if error:
                    self.status.set(error)
                elif getattr(done, '__func__', None) is Application.finish_update:
                    done(value)
                    return
                else:
                    done(value)
                self.process_pending_launch()
        except queue.Empty:
            pass
        self.after(100, self.drain)

    def schedule_recovery(self):
        generation = self.login_generation
        delay = min(30, 2 ** min(self.recovery_attempt, 5))
        self.recovery_attempt += 1
        self.status.set(f'ERP 暂时不可用，{delay} 秒后自动重连。')

        def retry():
            if generation != self.login_generation or self.client is not None:
                return
            if self.busy:
                self.after(1000, retry)
                return
            self.restore_saved_login()
        self.after(delay * 1000, retry)

    def restore_saved_login(self):
        if self.busy: return
        if sys.platform == 'darwin':
            self.status.set('正在恢复 ERP 登录。如系统提示访问钥匙串，请核对应用后点「允许」。')
        def action():
            try:
                vault = SecureVault()
                saved = vault.load()
                if not isinstance(saved, dict): return None, None, '', True
                if self.launch_server and saved.get('server') != self.launch_server:
                    return None, None, '', True
                try: restored = restore_login(vault, ErpClient, value=saved)
                except CollectorError as exc:
                    if exc.code == 'erp_unavailable':
                        return saved, None, exc, False
                    return saved, None, str(exc), exc.code == 'auth_expired'
                return saved, restored, '', restored is None
            except CollectorError as exc:
                return None, None, str(exc), False
        def done(result):
            saved, restored, error, can_authorize = result
            if isinstance(saved, dict):
                self.url.set(saved.get('server', '')); self.user.set(saved.get('username', ''))
            elif self.launch_server:
                self.url.set(self.launch_server)
            if isinstance(error, CollectorError):
                self.schedule_recovery()
                return
            self.recovery_attempt = 0
            if restored:
                self.client = restored[0]; self.status.set('已恢复 ERP 登录。')
                self.start_web_bridge(self.client, restored[1])
                # Mac 打包版：登录恢复后自动拉起 AI 回复小窗，微信打开即自动贴靠跟随。
                if sys.platform == 'darwin' and getattr(sys, 'frozen', False):
                    self.after(0, self.open_reply_window)
            elif self.launch_server and can_authorize:
                self.status.set('正在打开 ERP 网页进行授权。')
                self.after(0, self.web_login)
            elif error:
                self.status.set(error)
            elif saved:
                self.status.set('请点击「使用 ERP 网页登录」重新授权。')
        self.start(action, done)

    def web_login(self):
        if self.busy or self.web_job_active(): return
        server = self.url.get().strip()
        if not server:
            self.status.set('请在 ERP 网页的「微信线索」点击「连接微信」。'); return
        self.auto_controller.stop('ERP 登录已更改，自动同步已停止。')
        self.login_generation += 1
        if not getattr(self, 'web_bridge', None):
            self.client = None
            self.account_changed()
        self.status.set('请在打开的 ERP 网页确认连接微信助手。')
        def action():
            client = ErpClient(server)
            username = login_via_browser(client)
            try: remember_login(SecureVault(), client, username); saved = True
            except CollectorError: saved = False
            return client, username, saved
        def done(result):
            self.stop_web_bridge()
            self.account_changed()
            self.client, username, saved = result
            self.user.set(username)
            self.status.set('ERP 网页授权成功，已安全保存登录状态。' if saved else 'ERP 网页授权成功，但系统凭据保存失败；下次需重新连接。')
            self.start_web_bridge(self.client, username)
            # Mac 打包版：首次授权成功后同样自动拉起 AI 回复小窗。
            if sys.platform == 'darwin' and getattr(sys, 'frozen', False):
                self.after(0, self.open_reply_window)
        self.start(action, done)

    def logout(self):
        if self.busy or self.web_job_active(): return
        self.auto_controller.stop('已退出登录，自动同步已停止。')
        self.stop_web_bridge()
        self.login_generation += 1
        client = self.client
        self.client = None
        self.account_changed()
        def action():
            vault = SecureVault()
            value = vault.load()
            if isinstance(value, dict): vault.save({**value, 'token': ''})
            if client:
                try: client.request('/auth/logout', {})
                except CollectorError: return False
            return True
        def done(revoked):
            self.status.set('已退出 ERP 登录。' if revoked else '本机登录已清除；服务器退出未确认，请检查网络。')
        self.start(action, done)

    def load_accounts(self):
        def action(): return run_wxkit(['accounts', '--json'])
        def done(accounts):
            self.account_changed()
            self.accounts = accounts
            self.account['values'] = [item['wxid'] for item in accounts]
            self.account.set('')
            if len(accounts) == 1: self.account.current(0)
            self.status.set(f'发现 {len(accounts)} 个本地微信账号。' + ('请核对并选择要同步的账号。' if len(accounts) > 1 else ''))
        self.start(action, done)

    def account_changed(self, _event=None):
        self.auto_controller.stop('微信账号已更改，自动同步已停止。')
        self.sessions = []
        self.visible_sessions = []
        self.selected_chats = set()
        self.sessions_progress = {}
        self.sessions_labels = {}
        self.last_sync_results = []
        self.sessions_account = None
        self.listbox.delete(0, tk.END)
        if hasattr(self, 'selection_status'): self.selection_status.set('已选 0 个会话')

    def session_selection_changed(self, _event=None):
        self.selected_chats = {item.get('username') for item in _selected_sessions(self)}
        self.selection_status.set(f'已选 {len(self.selected_chats)} 个会话（包括筛选隐藏项）')
        self.auto_scope_changed()

    def select_visible_sessions(self):
        if not self.visible_sessions:
            self.status.set('当前筛选没有会话，请先读取或调整筛选。'); return
        chosen = {item.get('username') for item in _selected_sessions(self)}
        visible_ids = [item.get('username') for item in self.visible_sessions]
        if any(not isinstance(source, str) or not source for source in visible_ids) or len(set(visible_ids)) != len(visible_ids):
            self.status.set('当前会话列表存在无效或重复标识，请重新读取。'); return
        if len(chosen | set(visible_ids)) > MAX_SYNC_ITEMS:
            self.status.set(f'单次最多选择 {MAX_SYNC_ITEMS} 个会话，请缩小筛选范围后再选择。'); return
        for index in range(len(self.visible_sessions)):
            self.listbox.selection_set(index)
        self.session_selection_changed()
        self.status.set('已选择当前筛选结果，请核对全部已选会话后再同步。')

    def clear_session_selection(self):
        self.selected_chats = set()
        self.listbox.selection_clear(0, tk.END)
        self.session_selection_changed()
        self.status.set('已清空全部会话选择。')

    def filter_sessions(self, *_args):
        if not hasattr(self, 'listbox'): return
        self.selected_chats = {item.get('username') for item in _selected_sessions(self)}
        keyword = self.session_search.get().strip().casefold()
        self.visible_sessions = [item for item in self.sessions if keyword in (item.get('display_name') or '').casefold() or keyword in (item.get('username') or '').casefold() or any(keyword in label.casefold() for label in self.sessions_labels.get(item.get('username'), []))]
        self.listbox.delete(0, tk.END)
        for index, item in enumerate(self.visible_sessions):
            prior = self.sessions_progress.get(item.get('username'), {})
            suffix = f" · 上次同步至 {prior['completed_until']}" if prior.get('completed_until') else ''
            labels = self.sessions_labels.get(item.get('username'), [])
            label_text = f" · 标签：{'、'.join(labels)}" if labels else ''
            source = ' · 无当前会话' if item.get('contact_only') else ''
            self.listbox.insert(tk.END, f"{'群聊' if item.get('is_group') else '私信'}  {item.get('display_name') or item.get('username')}{source}{label_text}{suffix}")
            if item.get('username') in self.selected_chats: self.listbox.selection_set(index)
        self.selection_status.set(f'已选 {len(self.selected_chats)} 个会话（包括筛选隐藏项）')

    def restore_sync_scope(self):
        if not self.client:
            self.status.set('请先登录 ERP。'); return
        account = self.account.get()
        if not account or account != self.sessions_account:
            self.status.set('请先选择原微信账号并读取会话。'); return
        client = self.client
        def action():
            with SyncTaskDraftStore.for_client(client).session() as draft:
                return draft.current()
        def done(entry):
            if self.client is not client or self.account.get() != account or self.sessions_account != account:
                self.status.set('账号已变化，请重新读取会话。'); return
            if entry is None:
                self.status.set('当前 ERP 账号没有未完成同步。'); return
            payload = entry.get('payload')
            items = payload.get('items') if isinstance(payload, dict) else None
            remaining = entry.get('remaining')
            if not isinstance(payload, dict) or payload.get('account') != account:
                self.status.set('无法恢复：请切换到未完成任务的原微信账号并读取会话。'); return
            if not isinstance(items, list) or not items or not isinstance(remaining, list):
                self.status.set('无法恢复：本地同步草稿格式异常，请联系管理员。'); return
            sources = [item.get('source_id') for item in items if isinstance(item, dict)]
            if (len(sources) != len(items) or any(not isinstance(source, str) or not source for source in sources)
                    or len(set(sources)) != len(sources) or not remaining
                    or any(not isinstance(source, str) for source in remaining)
                    or len(set(remaining)) != len(remaining) or not set(remaining).issubset(sources)):
                self.status.set('无法恢复：本地同步草稿格式异常，请联系管理员。'); return
            available = {}
            for session in self.sessions:
                available.setdefault(session.get('username'), []).append(session)
            if any(len(available.get(item['source_id'], [])) != 1 or item.get('kind') not in ('PRIVATE', 'GROUP')
                   or bool(available[item['source_id']][0].get('is_group')) != (item['kind'] == 'GROUP') for item in items):
                self.status.set('无法恢复：原会话缺失、重复或类型不一致，请重新读取会话或联系管理员。'); return
            self.auto_controller.stop('恢复同步范围后，请核对并手动同步。')
            self.visible_sessions = []
            self.listbox.delete(0, tk.END)
            self.selected_chats = set(sources)
            self.session_search.set('')
            self.filter_sessions()
            self.status.set(f'已恢复原范围 {len(sources)} 个会话，其中 {len(remaining)} 个未完成；请核对后手动点击同步。')
        self.start(action, done)

    def init_keys(self):
        account = self.account.get()
        if not account: self.status.set('请先选择微信账号。'); return
        self.status.set('Mac 请先完全退出微信，再在弹出的微信中登录；Windows 请保持微信登录。')
        def action(): return run_wxkit(['keys', 'sync', '--scope', 'chat', '--wxid', account, '--no-interactive', '--json'])
        def done(result):
            if not isinstance(result, list) or not result or any(row.get('pending') or row.get('timed_out') for row in result):
                self.status.set('部分数据库密钥未获取，请按提示重新登录并重试。')
            else: self.status.set('密钥初始化完成，可读取会话。')
        self.start(action, done)

    def load_sessions(self):
        account = self.account.get()
        if not account: self.status.set('请先选择微信账号。'); return
        def action():
            result = []; offset = 0
            while True:
                page = run_wxkit(['sessions', 'list', '--wxid', account, '--limit', '200', '--offset', str(offset), '--json'])
                if not isinstance(page, list): raise CollectorError('会话列表返回格式错误')
                result.extend(page); offset += len(page)
                if len(page) < 200: break
            try:
                sessions, labels = session_directory(account, result, run_wxkit)
                return sessions, labels, False
            except CollectorError: return [item for item in result if is_business_session(item)], {}, True
        def done(value):
            sessions, labels, labels_failed = value
            if self.account.get() != account:
                self.status.set('账号已切换，请重新读取会话。'); return
            self.sessions = sessions; self.visible_sessions = sessions; self.sessions_account = account; self.listbox.delete(0, tk.END)
            progress = {}
            if self.client:
                try: progress = SyncCheckpointStore.for_client(self.client).progress(account)
                except Exception: self.status.set('无法读取本地同步进度，请检查后重试。'); return
            self.sessions_progress = progress
            self.sessions_labels = labels
            self.selected_chats = {item.get('username') for item in sessions if progress.get(item.get('username'), {}).get('selected')}
            for index, item in enumerate(sessions):
                prior = progress.get(item.get('username'), {})
                suffix = f" · 上次同步至 {prior['completed_until']}" if prior.get('completed_until') else ''
                label_text = f" · 标签：{'、'.join(labels.get(item.get('username'), []))}" if labels.get(item.get('username')) else ''
                source = ' · 无当前会话' if item.get('contact_only') else ''
                self.listbox.insert(tk.END, f"{'群聊' if item.get('is_group') else '私信'}  {item.get('display_name') or item.get('username')}{source}{label_text}{suffix}")
                if prior.get('selected'): self.listbox.selection_set(index)
            if hasattr(self, 'session_search'):
                self.session_search.set('')
                self.selection_status.set(f'已选 {len(self.selected_chats)} 个会话（包括筛选隐藏项）')
            self.status.set(f"发现 {len(sessions)} 个会话或联系人；已恢复的选择仅供核对，点击同步后才会上传。" + (' 微信通讯录读取失败，仅显示会话，无法搜索标签。' if labels_failed else ''))
        self.start(action, done)

    def resume(self):
        if not self.client: self.status.set('请先登录 ERP。'); return
        client = self.client
        def action():
            unfinished, errors, cursor, seen = [], [], None, set()
            while True:
                path = '/wechat/batch-analyses?unfinished=true&limit=100'
                if cursor is not None: path += f'&before_id={cursor}'
                response = client.get(path)
                tasks = response.get('items') if isinstance(response, dict) else None
                if not isinstance(tasks, list) or any(not isinstance(item, dict) or type(item.get('id')) is not int or item['id'] <= 0 for item in tasks):
                    raise CollectorError('分析任务列表异常')
                if (any(left['id'] <= right['id'] for left, right in zip(tasks, tasks[1:]))
                        or any(item['id'] in seen or (cursor is not None and item['id'] >= cursor) for item in tasks)):
                    raise CollectorError('分析任务分页异常，请在 ERP 检查未完成任务')
                seen.update(item['id'] for item in tasks)
                unfinished.extend(item for item in tasks if item.get('status') != 'COMPLETE')
                if 'next_before_id' not in response:
                    if len(tasks) >= 100: errors.append('当前 ERP 不支持查看更多历史任务，请升级后再次检查')
                    break
                next_cursor = response['next_before_id']
                if next_cursor is None: break
                if type(next_cursor) is not int or not tasks or next_cursor != tasks[-1]['id'] or (cursor is not None and next_cursor >= cursor):
                    raise CollectorError('分析任务分页异常，请在 ERP 检查未完成任务')
                cursor = next_cursor
            draft_store = DraftStore.for_client(client)
            for task in unfinished:
                try:
                    result = resume_batch_analysis(client, task['id'], draft_store=draft_store)
                    if result.get('status') != 'COMPLETE':
                        stale = any(item.get('status') == 'STALE' for item in result.get('items', []))
                        errors.append(f"任务 {task['id']}：内容已变化，需重新发起分析" if stale else f"任务 {task['id']} 未完成")
                except Exception as exc: errors.append(str(exc))
            return len(unfinished), errors
        def done(result):
            count, errors = result
            self.status.set(f'处理 {count} 个未完成任务。' + ('；' + '；'.join(errors) if errors else '均已完成。'))
        self.status.set('正在恢复分析任务，可能产生模型调用费用。')
        self.start(action, done)

    def make_collector(self, client, voice_cache, recognition, ledger):
        return make_media_collector(client, voice_cache, recognition, ledger, runner=run_wxkit)

    def web_sync(self, client, account, chosen, since, incremental, progress):
        errors = []
        try: recognition = client.get('/wechat/recognition-settings')
        except CollectorError:
            recognition = None
            errors.append('无法读取识别开关，本次未自动识别')
        try: run_wxkit(['keys', 'sync', '--scope', 'media', '--reuse-local', '--wxid', account, '--json'])
        except CollectorError: errors.append('媒体密钥检查失败，部分附件可能无法获取')
        with VoiceCache(run_wxkit) as voice_cache:
            collector = self.make_collector(client, voice_cache, recognition, AttachmentLedger.for_client(client))
            result = sync_selected(client, SyncTaskDraftStore.for_client(client), SyncCheckpointStore.for_client(client),
                                   account, chosen, since, incremental, collector, on_progress=progress)
        if result['conversation_ids']:
            self.events.put(('reply-refresh', (client, result['conversation_ids']), None))
        errors.extend(result['errors'])
        try:
            analysis = run_batch_analysis(client, result['conversation_ids'], draft_store=DraftStore.for_client(client))
            if analysis and analysis.get('status') not in ('COMPLETE', 'UP_TO_DATE'):
                errors.append('自动分析未全部完成，请在 ERP 查看')
        except CollectorError as exc: errors.append(str(exc))
        return {'count': result['count'], 'errors': errors}

    def show_attachments(self):
        if not self.client: self.status.set('请先登录 ERP。'); return
        client = self.client
        ledger = AttachmentLedger.for_client(client)
        try:
            rows = ledger.list_entries()
        except Exception:
            self.status.set('附件失败记录无法读取，请检查本地存储。'); return
        window = tk.Toplevel(self); window.title('附件失败记录'); window.geometry('940x380')
        columns = ('account', 'chat', 'source_id', 'kind', 'status', 'error_code', 'updated_at')
        tree = ttk.Treeview(window, columns=columns, show='headings', selectmode='extended')
        for column, title, width in [('account','微信账号',120), ('chat','会话标识',150), ('source_id','消息标识',120),
                                     ('kind','类型',60), ('status','状态',70), ('error_code','失败类别',120), ('updated_at','更新时间（UTC）',180)]:
            tree.heading(column, text=title); tree.column(column, width=width, stretch=True)
        scrollbar = ttk.Scrollbar(window, orient='vertical', command=tree.yview)
        tree.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side='right', fill='y'); tree.pack(fill='both', expand=True)
        labels = {'FAILED': '待处理', 'RESOLVED': '已解决', 'handler_failed': '附件处理失败', 'missing_mapping': '缺少消息映射', 'resource_missing': '本地资源索引缺失', 'resource_database': '媒体数据库不可读取'}
        for index, entry in enumerate(rows):
            tree.insert('', 'end', iid=str(index), values=[labels.get(entry[k], entry[k]) for k in columns])
        notice = ttk.Label(window, text=''); notice.pack(anchor='w', padx=10)
        def retry():
            if self.client is not client: self.status.set('ERP 登录已切换，请重新打开附件记录。'); window.destroy(); return
            if self.busy:
                message = '其他任务正在执行，请等待完成后再重试。'
                self.status.set(message); notice.configure(text=message); return
            selected = [rows[int(i)] for i in tree.selection() if rows[int(i)]['status'] == 'FAILED']
            if not selected:
                message = '请先选择待处理的附件记录。'
                self.status.set(message); notice.configure(text=message); return
            window.destroy()
            self.retry_attachments(client, ledger, selected)
        ttk.Label(window, text='缺少消息映射时，请重新同步对应会话；重试识别可能产生费用。').pack(anchor='w', padx=10)
        ttk.Button(window, text='重试选中附件', command=retry).pack(anchor='e', padx=10, pady=8)

    def retry_attachments(self, client, ledger, entries):
        def action():
            recognition = client.get('/wechat/recognition-settings')
            errors = []
            with VoiceCache(run_wxkit) as cache:
                collector = self.make_collector(client, cache, recognition, ledger)
                for entry in entries:
                    try: collector.retry_attachment(entry)
                    except Exception: errors.append(entry['source_id'])
            return len(entries), errors
        def done(result):
            count, errors = result
            self.status.set(f'已重试 {count} 个附件，{len(errors)} 个仍未完成。请打开附件失败记录查看。')
        self.status.set('正在重试选中附件。')
        self.start(action, done)

    def preview(self):
        if not self.client: self.status.set('请先登录 ERP。'); return
        account, since, incremental = self.account.get(), self.since.get(), self.incremental.get()
        chosen = _selected_sessions(self)
        if not chosen or account != self.sessions_account: self.status.set('请先读取当前账号的会话并选择业务范围。'); return
        client = self.client
        def action():
            checkpoints = SyncCheckpointStore.for_client(client)
            collector = Collector(run_wxkit, lambda _payload: None)
            results = []
            for session in chosen:
                name = session.get('display_name') or session.get('username')
                collector.on_read_progress = lambda phase, count: self.events.put(('status', f'正在预览 {name}：{phase} {count} 条', None))
                try:
                    window = checkpoints.plan(account, session.get('username'), since, incremental, preview=True)
                    result = collector.preview(account, session, window.since, until=window.until)
                    tz = timezone(timedelta(hours=8))
                    def show(value): return datetime.fromtimestamp(value, tz).strftime('%Y-%m-%d %H:%M:%S') if value is not None else '无消息'
                    end = datetime.fromisoformat(window.until).astimezone(tz).strftime('%Y-%m-%d %H:%M:%S')
                    results.append(f"{name}：{window.since} 至 {end}（北京时间），可读取 {result['count']} 条；消息时间 {show(result['first'])} 至 {show(result['last'])}")
                except Exception as exc:
                    results.append(f'{name}：无法预览（{exc}）')
            return results
        def done(results):
            self.status.set('预览完成，请核对范围后再同步。')
            self.show_preview(results)
        self.status.set('正在预览选中会话，本次不会上传。')
        self.start(action, done)

    def show_preview(self, results):
        window = tk.Toplevel(self); window.title('同步范围预览'); window.geometry('800x400')
        ttk.Label(window, text='预览不上传；实际同步以再次读取结果为准。').pack(anchor='w', padx=10, pady=8)
        content = tk.Text(window, wrap='word')
        scrollbar = ttk.Scrollbar(window, orient='vertical', command=content.yview)
        content.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side='right', fill='y'); content.pack(fill='both', expand=True, padx=10, pady=8)
        content.insert('1.0', '\n\n'.join(results)); content.configure(state='disabled')

    def show_sync_results(self):
        if not self.last_sync_results:
            self.status.set('本次启动后尚无同步结果。'); return
        window = tk.Toplevel(self); window.title('最近一次同步结果'); window.geometry('800x400')
        ttk.Label(window, text='消息数量包含重复同步；实际可读取内容受本机数据限制。').pack(anchor='w', padx=10, pady=8)
        content = tk.Text(window, wrap='word')
        scrollbar = ttk.Scrollbar(window, orient='vertical', command=content.yview)
        content.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side='right', fill='y'); content.pack(fill='both', expand=True, padx=10, pady=8)
        content.insert('1.0', '\n\n'.join(self.last_sync_results)); content.configure(state='disabled')

    def sync(self):
        if not self.client: self.status.set('请先登录 ERP。'); return
        account, since, incremental = self.account.get(), self.since.get(), self.incremental.get()
        chosen = _selected_sessions(self)
        if not chosen or account != self.sessions_account: self.status.set('请先读取当前账号的会话并选择业务范围。'); return
        client = self.client
        def action():
            errors = []
            checkpoints = SyncCheckpointStore.for_client(client)
            try:
                recognition = client.get('/wechat/recognition-settings')
            except CollectorError:
                recognition = None
                errors.append('无法读取识别开关，本次只归档原始资料，未自动识别')
            try:
                run_wxkit(['keys', 'sync', '--scope', 'media', '--reuse-local', '--wxid', account, '--json'])
            except CollectorError:
                errors.append('媒体密钥检查失败，部分附件可能无法获取')
            with VoiceCache(run_wxkit) as voice_cache:
                collector = self.make_collector(client, voice_cache, recognition, AttachmentLedger.for_client(client))
                synced = sync_selected(client, SyncTaskDraftStore.for_client(client), checkpoints, account, chosen, since,
                    incremental, collector, on_progress=lambda message: self.events.put(('status', message, None)))
            ids, count, details = synced['conversation_ids'], synced['count'], synced['details']
            if ids:
                self.events.put(('reply-refresh', (client, ids), None))
            errors.extend(synced['errors'])
            task = None
            try:
                def progress(value):
                    items = value.get('items', [])
                    processed = sum(x.get('processed', 0) for x in items)
                    total = sum(x.get('total', 0) for x in items)
                    self.events.put(('status', f'自动分析：{processed}/{total} 条', None))
                task = run_batch_analysis(client, ids, on_progress=progress, draft_store=DraftStore.for_client(client))
                if task and task.get('status') not in ('COMPLETE', 'UP_TO_DATE'):
                    stale = any(item.get('status') == 'STALE' for item in task.get('items', []))
                    failed = any(item.get('status') == 'FAILED' for item in task.get('items', []))
                    message = '有失败项，请先恢复' if failed else '内容已变化，下次同步将重新检查' if stale else '未全部完成，请在 ERP 查看'
                    errors.append(f"自动分析任务 {task.get('id')}：{message}")
            except CollectorError as exc:
                errors.append(str(exc))
            return count, errors, task, details

        self.last_sync_results = []
        self.status.set('正在同步业务消息和可获取的附件，请核对可能出现的附件归属确认。')
        def done(result):
            count, errors, task, details = result
            self.last_sync_results = details
            detail = '内容无变化，未调用模型。' if task and task.get('status') == 'UP_TO_DATE' else '自动分析完成。' if task else '自动分析未启用。'
            self.status.set(f'已提交 {count} 条消息（含重复同步）。' + ('；' + '；'.join(errors) if errors else detail))
        self.start(action, done)


def main():
    inbox = None
    if sys.platform == 'win32':
        import os
        from pathlib import Path
        from desktop.customers.wechat_collector.auth.windows_protocol import WindowsLaunchInbox
        inbox = WindowsLaunchInbox(Path(os.environ['LOCALAPPDATA']) / 'YiyouxuanWechat' / 'launch')
        if not inbox.acquire(sys.argv[1:]):
            return
    if sys.platform == 'darwin' and getattr(sys, 'frozen', False):
        # Finder supplies /dev/null as stdin. Tk 9 treats this as a console
        # launch and can abort while constructing the macOS console menu.
        import os
        read_fd, write_fd = os.pipe()
        os.close(write_fd)
        if read_fd != 0:
            os.dup2(read_fd, 0)
            os.close(read_fd)
    window = Application()
    if inbox:
        window.after(250, inbox.poll, window)
    window.after(500, acknowledge_startup, sys.argv[1:])
    window.mainloop()


if __name__ == '__main__':
    main()
