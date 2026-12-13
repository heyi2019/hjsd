"""置顶回复窗。仅使用员工选择的 ERP 会话，仅提供可复制的回复草稿。"""
from datetime import datetime
import sys
from time import monotonic, time
from queue import Empty, Queue
from threading import Thread
import tkinter as tk
from tkinter import ttk


from desktop.customers.wechat_collector.auto_sync import AutoSyncController
from desktop.customers.wechat_collector.collector import CollectorError
from desktop.customers.wechat_collector.reply_activity import (
    activity_label, identity, preview_key, recent_activity, recent_label,
)
from desktop.customers.wechat_collector.reply_sync import sync_reply
from desktop.customers.wechat_collector.title_match import (
    candidates, pasted_matches, title_directory, title_key,
)
from desktop.customers.wechat_collector.title_reader import TitleReader
from desktop.customers.wechat_collector.window_dock import detached_title, dock_geometry, wechat_bounds


def generate_reply(client, conversation_id, latest, current):
    base = f'/wechat/conversations/{conversation_id}'
    rows = client.get(base + '/messages?order=desc&limit=20')['items']
    if not rows:
        return '暂无已同步消息，请先在 ERP 同步。', ''
    if rows[0]['sent_at'] < latest or not current():
        raise CollectorError('会话已切换或最新消息还未同步，未调用 AI。')
    result = client.request(base + '/analyses', {'message_ids': [row['id'] for row in reversed(rows)]})
    draft = (result.get('lead_data') or {}).get('reply_draft')
    if result.get('status') != 'COMPLETE' or not result.get('evidence_ids') or not draft:
        return '未生成建议，请查看 ERP 分析结果。', ''
    return '请核对会话和内容，复制后在微信发送。', draft


class ReplyWindow(tk.Toplevel):
    def __init__(self, app, conversation_id=None):
        super().__init__(app)
        self.client = app.client
        self.bind('<Destroy>', self.invalidate_reply, add='+')
        self.title('宜游轩 ERP · 微信助手')
        self.attributes('-topmost', True)
        self.geometry(f'320x520+{max(0, self.winfo_screenwidth()-380)}+80')
        self.results = Queue()
        self.generation = 0
        self.rows = []
        self.selected = None
        bar = ttk.Frame(self, padding=8)
        bar.pack(fill='x')
        self.toggle = ttk.Button(bar, text='收起', command=self.fold)
        self.toggle.pack(side='right')
        self.follow = tk.BooleanVar(self, True)
        self.anchor = None
        self.follow_hidden = False
        self.options = ttk.Frame(bar)
        self.options.pack(side='left')
        self.switch = ttk.Button(self.options, text='切换会话', command=self.switch_conversation)
        self.switch.pack(side='left')
        self.pinned = tk.BooleanVar(self, True)
        settings = ttk.Menubutton(self.options, text='设置')
        settings.pack(side='left')
        self.menu = tk.Menu(settings, tearoff=False)
        settings.configure(menu=self.menu)
        self.menu.add_checkbutton(label='跟随微信', variable=self.follow)
        self.menu.add_checkbutton(label='置顶', variable=self.pinned,
                                  command=lambda: self.attributes('-topmost', self.pinned.get()))
        self.after(250, self.track_window)
        body = self.body = ttk.Frame(self, padding=(12, 0, 12, 10))
        body.pack(fill='both', expand=True)
        self.recognize = tk.BooleanVar(self, False)
        self.title_pause_reason = None
        self.resume_draft = None
        self.title_reader = TitleReader()
        self.title_epoch = 0
        self.title_results = Queue()
        self.title_busy = False
        self.next_scan = 0
        self.refresh_pending = False
        self.synced_ids = set()
        self.activity_since = int(time()) - 1
        self.activity_rows = []
        self.activity = ttk.Frame(body)
        self.activity.pack(fill='x')
        self.title_fallback = False
        self.last_title_error = None
        self.title_rows = []
        self.known_titles = frozenset()
        self.previous_title = None
        self.matched_title = None
        if sys.platform == 'darwin':
            self.menu.add_checkbutton(label='自动识别微信标题（仅本机）',
                                      variable=self.recognize, command=self.toggle_titles)
        self.after(500, self.scan_title)
        self.combo = ttk.Combobox(body, state='readonly')
        self.combo.bind('<<ComboboxSelected>>', self.select)
        self.choices = ttk.Frame(body)
        self.preview_buttons = {}
        self.preview_pending = set()
        self.preview_labels = {}
        self.message_button = ttk.Button(body, text='粘贴名称或消息匹配  ⌘V', command=self.match_message)
        if sys.platform == 'darwin':
            self.bind('<<Paste>>', self.paste_match, add='+')
        self.details = ttk.Frame(self.body)
        body = self.details
        self.identity = ttk.Label(body, wraplength=286)
        self.identity.pack(fill='x')
        self.menu.add_command(label='每分钟同步此会话', state='disabled', command=self.toggle_reply_sync)
        self.sync_index = self.menu.index('end')
        self.reply_timer = AutoSyncController(
            self.after, self.after_cancel, self.reply_scope, self.sync_busy,
            self.sync_once, self.sync_status)
        self.card = ttk.Label(body, wraplength=286)
        self.card.pack(fill='x')
        self.register = ttk.Button(body, text='新建并关联客户', command=self.create_customer)
        self.can_register = False
        self.register.configure(state='disabled')
        self.profile = ttk.Label(body, wraplength=286)
        self.profile.pack(fill='x', pady=6)
        self.generate = ttk.Button(body, text='AI 智能回复', command=self.analyze)
        self.generate.pack(fill='x')
        ttk.Label(body, text='最近 20 条消息交给 DeepSeek，可能产生费用。').pack(anchor='w')
        self.notice = ttk.Label(self.body, wraplength=286)
        self.notice.pack(fill='x', pady=5)
        self.copy = ttk.Button(body, text='复制回复', command=self.copy_text)
        self.copy.pack(side='bottom', fill='x')
        self.editor = tk.Text(body, height=5, wrap='char', padx=7, pady=7)
        self.editor.pack(fill='both', expand=True, pady=6)
        self.after(100, self.poll)
        if conversation_id is not None:
            self.focus_conversation(conversation_id)
        elif sys.platform == 'darwin':
            self.recognize.set(True)
            self.toggle_titles()
        else:
            self.load_conversations()

    def toggle_titles(self):
        self.title_reader.close()
        self.title_reader = TitleReader()
        self.title_pause_reason = None
        self.next_scan = 0
        self.resume_draft = None
        self.message_button.pack_forget()
        self.title_fallback = False
        self.title_epoch += 1
        self.previous_title = self.matched_title = None
        self.title_rows = []
        self.known_titles = frozenset()
        if not self.recognize.get():
            return
        self.clear_selection()
        self.run(lambda: title_directory(self.client), self.start_titles)

    def start_titles(self, page):
        self.title_rows = page['items']
        self.known_titles = frozenset(row['name'] for row in self.title_rows)
        self.complete = len(self.title_rows) == page['total']
        self.notice.configure(text='等待微信标题…')
        if not self.title_rows:
            self.notice.configure(text='暂无已同步会话，请先在 ERP 同步。')

    def refresh_titles(self, ids=()):
        self.synced_ids.update(ids)
        if self.refresh_pending or not (self.recognize.get() or self.synced_ids):
            return
        self.refresh_pending = True
        epoch = self.title_epoch
        synced, self.synced_ids = self.synced_ids, set()
        previous = self.activity_rows or self.title_rows
        since = self.activity_since

        def refresh():
            try:
                page = title_directory(self.client)
            except Exception:
                page = None
            if page and synced and len(page['items']) == page['total']:
                changes = recent_activity(previous, page['items'], synced, since)
                self.title_results.put((epoch, 'activity', (page['items'], changes)))
            self.title_results.put((epoch, 'refresh', page))
        Thread(target=refresh, daemon=True).start()

    def show_activity(self, rows, changes):
        self.activity_rows = rows
        for child in self.activity.winfo_children():
            child.destroy()
        if self.selected and not self.recognize.get():
            current = next((r for r in rows if identity(r) == identity(self.selected) and r['can_manage']), None)
            if not current:
                self.clear_selection()
            elif current in changes:
                self.selected = current
                self.show_identity(current)
                if not self.switch.instate(['disabled']):
                    self.load_card()
        for row in changes[:3]:
            if self.selected and identity(row) == identity(self.selected):
                continue
            button = ttk.Button(self.activity, text=activity_label(row, None),
                                command=lambda item=row: self.open_activity(item))
            button.pack(fill='x')
            button.configure(state=self.switch.cget('state'))
            Thread(target=self.activity_card, args=(row, button), daemon=True).start()

    def activity_card(self, row, button):
        try:
            cards = self.client.get(f"/wechat/conversations/{row['id']}/customer-cards")
            label = activity_label(row, cards)
        except Exception:
            return
        self.title_results.put((None, 'activity-card', (button, label)))

    def recent_card(self, row, key):
        try:
            cards = self.client.get(f"/wechat/conversations/{row['id']}/customer-cards")
            label = recent_label(row, cards)
        except Exception:
            label = None
        self.title_results.put((None, 'recent-card', (key, label)))

    def show_recent_card(self, key, label):
        self.preview_pending.discard(key)
        button = self.preview_buttons.get(key)
        if not label or not button or not button.winfo_exists() or self.master.client is not self.client:
            return
        self.preview_labels[key] = (monotonic(), label)
        button.configure(text=label)

    def preview_customer(self, row, button):
        key = preview_key(row)
        if not key:
            return
        self.preview_buttons[key] = button
        cached = self.preview_labels.get(key)
        if cached and monotonic() - cached[0] < 30:
            button.configure(text=cached[1])
        elif key not in self.preview_pending:
            self.preview_pending.add(key)
            Thread(target=self.recent_card, args=(row, key), daemon=True).start()

    def open_activity(self, row):
        if self.switch.instate(['disabled']):
            return
        for child in self.activity.winfo_children():
            child.destroy()
        if self.title_fallback and any(identity(r) == identity(row) for r in self.rows):
            self.choose_recent(row['id'])
        else:
            self.focus_conversation(row['id'])

    def scan_title(self):
        if not self.title_results.empty():
            epoch, kind, result = self.title_results.get_nowait()
            current = self.recognize.get() and epoch == self.title_epoch
            if kind == 'activity':
                self.show_activity(*result)
            elif kind == 'recent-card':
                self.show_recent_card(*result)
            elif kind == 'activity-card':
                button, label = result
                if button.winfo_exists():
                    button.configure(text=label)
            elif kind == 'refresh':
                self.refresh_pending = False
                if self.synced_ids:
                    self.refresh_titles()
                if current and result is not None:
                    self.title_rows = result['items']
                    self.known_titles = frozenset(row['name'] for row in self.title_rows)
                    if self.title_fallback:
                        self.show_rows(self.title_rows)
                        if self.selected:
                            for index, item in enumerate(self.rows):
                                if item['id'] == self.selected['id']:
                                    self.combo.current(index)
                                    break
                    self.complete = len(self.title_rows) == result['total']
                    if not self.selected:
                        self.previous_title = self.matched_title = None
                    else:
                        row = next((r for r in self.title_rows if r['id'] == self.selected['id']), None)
                        if (row and identity(row) == identity(self.selected) and row['can_manage'] and self.complete
                                and (self.title_fallback or candidates(self.matched_title or '', self.title_rows) == [row])):
                            changed = (row.get('customer_ids') != self.selected.get('customer_ids')
                                       or row.get('last_message_at') != self.selected.get('last_message_at'))
                            self.selected = row
                            self.show_identity(row)
                            if changed and not self.switch.instate(['disabled']):
                                self.load_card()
                        else:
                            self.clear_selection()
                            self.previous_title = self.matched_title = None
            else:
                self.title_busy = False
                if current and not self.follow_hidden and self.body.winfo_manager():
                    self.apply_title(*result)
        ready = (self.title_rows and not self.follow_hidden and self.body.winfo_manager()
                 and not self.title_busy and self.recognize.get())
        if ready and self.title_pause_reason:
            if not self.title_fallback:
                self.apply_title(None, self.title_pause_reason)
        elif ready and monotonic() >= self.next_scan:
            reader = self.title_reader
            self.next_scan = monotonic() + (0.55 if self.title_fallback else 0.22)
            self.title_busy = True
            epoch = self.title_epoch
            known = self.known_titles

            def scan():
                title = detached_title(known)
                result = (title, 1.0) if title else reader.read()
                self.title_results.put((epoch, 'scan', result))
            Thread(target=scan, daemon=True).start()
        self.after(45 if self.title_busy else 80, self.scan_title)

    def apply_title(self, text, confidence):
        # None 表示识别不可用，暂停轮询。空字符串仅表示本帧没有读到标题。
        self.title_pause_reason = confidence if text is None else None
        if not text:
            reason = confidence if isinstance(confidence, str) else '未读到微信标题。'
            if self.title_fallback and (self.selected or self.last_title_error == reason):
                return
            self.last_title_error = reason
            if not self.title_fallback:
                self.clear_selection()
                self.previous_title = self.matched_title = None
                self.title_fallback = True
                self.show_rows(self.title_rows)
            if self.rows:
                self.notice.configure(text=reason + '可粘贴微信会话名称或完整消息。')
            else:
                self.notice.configure(text='暂无可维护的会话，请先在 ERP 同步或检查权限。')
            return
        if self.title_fallback:
            if self.selected:
                self.resume_draft = (self.selected['id'], self.editor.get('1.0', 'end-1c'))
            self.next_scan = 0
        self.title_fallback = False
        key = title_key(text)
        if self.matched_title == key or (self.selected and self.previous_title and self.previous_title[0] == key):
            return
        if self.previous_title is None or self.previous_title[0] != key:
            self.clear_selection()
            self.matched_title = None
            self.previous_title = (key, confidence, 1)
            self.notice.configure(text='正在核对标题…' if key else '未识别到微信标题，请打开微信聊天。')
            return
        _, previous, count = self.previous_title
        self.previous_title = (key, confidence, count + 1 if confidence >= 0.5 and previous >= 0.5 else 1)
        if key and min(confidence, previous) < 0.8 and self.previous_title[2] < 3:
            if confidence >= 0.5:
                return
            self.show_rows(candidates(text, self.title_rows))
            self.notice.configure(text='标题识别不确定，请手动核对会话。')
            return
        self.matched_title = key
        if not key:
            return
        matches = candidates(text, self.title_rows)
        self.show_rows(matches)
        if not self.rows:
            self.notice.configure(text=f'识别到「{text[:36]}」，无可选匹配，请切换会话或先同步。')
        elif self.complete and len(matches) == 1:
            self.combo.current(0)
            self.select(None)
            self.notice.configure(text='已自动匹配，请核对来源账号和会话后再生成。')
        else:
            self.notice.configure(text=f'识别到「{text[:36]}」，请确认会话。')

    def track_window(self):
        bounds = wechat_bounds(self.known_titles) if self.follow.get() else None
        if self.follow.get() and not bounds and sys.platform in ('darwin', 'win32'):
            if self.state() != 'withdrawn':
                self.follow_hidden = True
                self.anchor = None
                self.title_epoch += 1
                if self.recognize.get() and self.title_rows:
                    if self.selected:
                        self.resume_draft = (self.selected['id'], self.editor.get('1.0', 'end-1c'))
                    self.clear_selection()
                    self.previous_title = self.matched_title = None
                    self.notice.configure(text='正在重新核对微信会话…')
                self.withdraw()
            self.after(200, self.track_window)
            return
        folded = not self.body.winfo_manager()
        width = self.winfo_width()
        anchor = (bounds, folded, width)
        if bounds and anchor != self.anchor:
            screen = (0, 28, self.winfo_screenwidth(), self.winfo_screenheight() - 50)
            if 0 <= bounds[0] + bounds[2] // 2 < screen[2] and 0 <= bounds[1] < screen[3]:
                self.geometry(dock_geometry(bounds, screen, width, folded))
        self.anchor = anchor
        if self.follow_hidden:
            self.follow_hidden = False
            self.next_scan = 0
            self.deiconify()
        self.after(100 if bounds else 300, self.track_window)

    def fold(self):
        self.anchor = None
        if self.body.winfo_manager():
            if self.recognize.get():
                if self.title_rows:
                    self.clear_selection()
                self.title_epoch += 1
                self.previous_title = self.matched_title = None
            self.saved_size = self.geometry().split('+')[0].split('-')[0]
            self.body.pack_forget()
            self.options.pack_forget()
            self.geometry('96x48')
            self.toggle.configure(text='展开')
        else:
            self.options.pack(side='left')
            self.geometry(self.saved_size)
            self.body.pack(fill='both', expand=True)
            self.toggle.configure(text='收起')

    def controls(self, busy):
        state = 'disabled' if busy else 'normal'
        if sys.platform == 'darwin':
            self.menu.entryconfigure(2, state=state)
        self.register.configure(state=state if self.can_register else 'disabled')
        self.switch.configure(state=state)
        self.message_button.configure(state=state)
        self.combo.configure(state='disabled' if busy else 'readonly')
        for child in self.activity.winfo_children() + self.choices.winfo_children():
            if isinstance(child, ttk.Button):
                child.configure(state=state)
        self.menu.entryconfigure(self.sync_index, state='normal' if self.reply_timer.enabled else
                                   state if self.selected else 'disabled')
        ready = state if self.selected else 'disabled'
        for widget in (self.generate, self.copy, self.editor):
            widget.configure(state=ready)

    def run(self, task, done):
        self.generation += 1
        generation = self.generation
        self.controls(True)
        self.notice.configure(text='处理中…')

        def worker():
            try:
                value = task()
            except CollectorError as exc:
                self.results.put((generation, None, str(exc)))
            except Exception:
                self.results.put((generation, None, '暂时无法获取回复，请检查 ERP 连接。'))
            else:
                self.results.put((generation, done, value))
        Thread(target=worker, daemon=True).start()

    def poll(self):
        if self.master.client is not self.client:
            self.destroy()
            return
        try:
            generation, done, value = self.results.get_nowait()
        except Empty:
            pass
        else:
            if generation != self.generation:
                self.after(0, self.poll)
                return
            self.controls(False)
            if done:
                done(value)
            else:
                if self.recognize.get() and not self.title_rows:
                    self.recognize.set(False)
                    self.toggle_titles()
                if self.card.cget('text') == '正在读取 ERP 客户档案…':
                    self.card.configure(text='ERP 客户档案读取失败')
                self.notice.configure(text=value)
        self.after(100, self.poll)

    def focus_conversation(self, conversation_id):
        self.recognize.set(False)
        self.toggle_titles()
        if not self.body.winfo_manager():
            self.fold()
        if self.selected and self.selected['id'] == conversation_id:
            return
        self.load_conversations(conversation_id)

    def clear_selection(self):
        self.reply_timer.stop()
        self.details.pack_forget()
        self.register.pack_forget()
        self.choices.pack_forget()
        self.message_button.pack_forget()
        self.combo.pack_forget()
        self.title_fallback = False
        self.generation += 1
        self.selected = None
        self.rows = []
        self.combo.set('')
        self.combo.configure(values=())
        self.can_register = False
        self.card.configure(text='')
        self.identity.configure(text='')
        self.profile.configure(text='')
        self.editor.configure(state='normal')
        self.editor.delete('1.0', 'end')
        self.controls(False)

    def load_conversations(self, conversation_id=None):
        self.recognize.set(False)
        self.toggle_titles()
        self.clear_selection()
        if conversation_id is not None:
            def select_exact(rows):
                self.show_rows([row for row in rows if row['id'] == conversation_id])
                if self.rows:
                    self.combo.current(0)
                    self.select(None)
                else:
                    self.notice.configure(text='未找到该会话或没有维护权限，请刷新 ERP。')
            path = f'/wechat/conversations?conversation_id={conversation_id}&limit=1'
            self.run(lambda: self.client.get(path)['items'], select_exact)
            return
        self.run(lambda: title_directory(self.client)['items'], self.show_rows)

    def switch_conversation(self):
        if self.recognize.get() and self.title_fallback:
            self.clear_selection()
            self.title_fallback = True
            self.show_rows(self.title_rows)
        else:
            self.load_conversations()

    def paste_match(self, event):
        if event.widget is self.editor or not self.message_button.winfo_ismapped():
            return
        self.match_message()
        return 'break'

    def match_message(self):
        if (not self.title_fallback or self.selected or self.follow_hidden
                or self.message_button.instate(['disabled'])):
            return
        try:
            text = self.clipboard_get().strip()
        except tk.TclError:
            text = ''
        if not text or len(text) > 2048:
            self.notice.configure(text='请复制微信会话名称或 8 到 2048 字的完整文字消息。')
            return
        rows = self.title_rows
        self.run(lambda: pasted_matches(self.client, rows, text),
                 lambda result: self.show_message_matches(rows, *result))

    def show_message_matches(self, directory, matches, unique):
        if not self.title_fallback or self.selected:
            return
        if self.title_rows is not directory:
            self.notice.configure(text='会话列表已更新，请重新匹配。')
            return
        allowed = {identity(r) for r in matches}
        rows = [r for r in self.title_rows if r['can_manage'] and identity(r) in allowed]
        if not rows:
            self.show_rows(self.title_rows)
            self.notice.configure(text='未匹配到会话。请核对完整名称，或复制至少 8 字的近期已同步消息。')
        elif len(rows) == 1 and self.complete and unique:
            self.show_rows(rows)
            self.choose_recent(rows[0]['id'])
        else:
            self.show_rows(rows)
            self.notice.configure(text='匹配到多个会话，请点选核对。' if len(rows) > 1 else '请核对会话。')

    def choose_recent(self, conversation_id):
        for index, row in enumerate(self.rows):
            if row['id'] == conversation_id:
                self.combo.current(index)
                self.select(None)
                break

    def show_rows(self, rows):
        self.rows = [row for row in rows if row['can_manage']]
        self.message_button.pack_forget()
        if self.rows and self.title_fallback and not self.selected and sys.platform == 'darwin':
            self.message_button.pack(before=self.notice, fill='x', pady=5)
        self.combo.pack_forget()
        recent_visible = self.title_fallback or not self.recognize.get()
        if self.rows and not self.selected and (not recent_visible or len(self.rows) > 5):
            self.combo.pack(before=self.notice, fill='x', pady=6)
        self.combo.configure(values=[f"{row['name']} · #{row['id']} · {row['account'][-8:]}" for row in self.rows])
        self.choices.pack_forget()
        self.preview_buttons.clear()
        for child in self.choices.winfo_children():
            child.destroy()
        if self.rows and not self.selected and recent_visible:
            self.combo.set(f'全部会话（{len(self.rows)} 个可选）')
            self.choices.pack(before=self.combo if self.combo.winfo_manager() else self.notice, fill='x')
            previews = sys.platform == 'darwin' and self.title_fallback
            self.choices.columnconfigure((0, 1), weight=1, uniform='recent')
            ttk.Label(self.choices, text='最近沟通').grid(row=0, column=0, sticky='w')
            recent = sorted(self.rows, key=lambda row: row.get('last_message_at') or 0, reverse=True)
            for pos, row in enumerate(recent[:5], 1):
                label = recent_label(row, compact=not previews)
                button = ttk.Button(self.choices, text=label, width=1,
                                    command=lambda cid=row['id']: self.choose_recent(cid))
                if previews:
                    button.grid(row=pos, column=0, columnspan=2, sticky='ew')
                    self.preview_customer(row, button)
                else:
                    button.grid(row=pos // 2, column=pos % 2, sticky='ew')
                if self.combo.instate(['disabled']):
                    button.configure(state='disabled')
        self.preview_labels = {key: value for key, value in self.preview_labels.items()
                               if key in self.preview_buttons}
        if not self.selected:
            self.notice.configure(text='请选择已同步会话，切换微信后需手动重选。' if self.rows else '未找到可维护会话，请先同步。')

    def select(self, _event):
        index = self.combo.current()
        if index < 0:
            return
        if self.title_fallback:
            # 手选只在标题不可用期间生效，丢弃点选前已发起的扫描。
            self.title_epoch += 1
            self.previous_title = self.matched_title = None
        if self.selected and self.selected['id'] == self.rows[index]['id']:
            return
        self.choices.pack_forget()
        self.message_button.pack_forget()
        self.combo.pack_forget()
        self.details.pack(fill='both', expand=True)
        self.reply_timer.stop()
        row = self.selected = self.rows[index]
        if not self.recognize.get():
            self.known_titles = frozenset([row['name']])
        self.controls(False)
        self.editor.delete('1.0', 'end')
        if self.resume_draft and self.resume_draft[0] == row['id']:
            self.editor.insert('1.0', self.resume_draft[1])
        self.resume_draft = None
        self.show_identity(row)
        self.load_card()

    def load_card(self, create=False):
        path = f"/wechat/conversations/{self.selected['id']}/customer-cards"
        if create:
            self.run(lambda: self.client.request(path, {}), self.show_card)
        else:
            self.can_register = False
            self.register.pack_forget()
            self.card.configure(text='正在读取 ERP 客户档案…')
            self.run(lambda: self.client.get(path), self.show_card)

    def create_customer(self):
        if self.selected and self.can_register and not self.register.instate(['disabled']):
            self.load_card(create=True)

    def show_card(self, result):
        items = result['items']
        self.can_register = result['can_register']
        self.register.pack_forget()
        if self.can_register:
            self.register.pack(before=self.profile, fill='x')
        self.register.configure(state='normal' if self.can_register else 'disabled')
        lines = [f"{item['customer_no']} · {item['name'][:24]}" for item in items[:3]]
        if len(items) > 3:
            lines.append(f"共 {len(items)} 位客户，更多请查看 ERP")
        if items and 'orders' in items[0]:
            card = items[0]
            lines.extend([f"来源 · {card['source'] or '未填写'}　标签 · {', '.join(card['tags'])[:32] or '无'}",
                          f"订单 {card['orders']} 笔 · 进行中 {card['active']} 笔",
                          f"最近交易 · {card['last_trade'] or '暂无'}"])
        empty = '已关联，暂无可查看的客户' if result['linked'] else '此会话尚未关联 ERP 客户'
        self.card.configure(text='\n'.join(lines) or empty)
        self.notice.configure(text='请核对微信账号和会话，再操作。' if self.recognize.get()
                              else '手动模式，切换聊天后请重选。')

    def show_identity(self, row):
        stamp = row.get('last_message_at')
        latest = datetime.fromtimestamp(stamp).strftime('%m-%d %H:%M:%S') if stamp else '暂无'
        kind = '群聊' if row['kind'] == 'GROUP' else '私信'
        mode = '手选 · 切换聊天后请重选\n' if self.title_fallback else ''
        self.identity.configure(text=f"{mode}{kind} · {row['name'][:32]}\n来源账号 · {row['account']}\nERP 最新消息 · {latest}")
        lead = row.get('latest_analysis') or {}
        intention = {'HIGH': '高', 'MEDIUM': '中', 'LOW': '低'}.get(lead.get('intention'), '待判断')
        demand = lead.get('demand') or lead.get('summary') or '暂无综合分析'
        self.profile.configure(text=f"历史合作意向 · {intention}\n{demand[:68]}")

    def invalidate_reply(self, event):
        if event.widget is self:
            self.title_reader.close()
            self.reply_timer.stop()
            self.generation += 1

    def reply_scope(self):
        if (self.master.client is self.client and self.selected and self.selected['can_manage']
                and self.selected.get('source_id')):
            return identity(self.selected)
        return None

    def sync_busy(self):
        app = self.master
        return (self.switch.instate(['disabled']) or app.busy or app.web_job_active()
                or app.auto_controller.enabled
                or bool(app.web_controller and app.web_controller.dispatch('auto_state', {})['enabled']))

    def sync_status(self, enabled, message):
        self.menu.entryconfigure(self.sync_index, label='停止同步此会话 · 每分钟' if enabled else '每分钟同步此会话')
        self.notice.configure(text=message)

    def toggle_reply_sync(self):
        if self.reply_timer.enabled:
            self.reply_timer.stop('已停止定时同步，正在执行的任务会继续完成。')
            return
        if self.sync_busy():
            self.notice.configure(text='请先停止其他自动同步或等待当前任务完成。')
            return
        try:
            self.reply_timer.start(self.reply_scope(), 1)
        except ValueError as exc:
            self.notice.configure(text=str(exc))
            return
        self.sync_once()

    def sync_once(self):
        row = self.selected.copy()
        token = self.generation + 1
        self.run(lambda: sync_reply(self.client, row, lambda: self.generation == token
                                   and self.master.client is self.client), self.synced_only)
        self.notice.configure(text='正在同步此会话，不调用 AI。')

    def synced_only(self, latest):
        self.selected['last_message_at'] = max(latest, self.selected.get('last_message_at') or 0)
        self.show_identity(self.selected)
        self.refresh_titles([self.selected['id']])
        self.notice.configure(text='会话同步完成，未调用 AI。')

    def analyze(self):
        if not self.selected or self.master.client is not self.client or self.generate.instate(['disabled']):
            return
        if self.master.busy or self.master.web_job_active():
            self.notice.configure(text='助手正在同步，请完成后再点击智能回复。')
            return
        row = self.selected.copy()
        self.editor.delete('1.0', 'end')
        token = self.generation + 1
        self.run(lambda: sync_reply(self.client, row, lambda: self.generation == token), self.after_sync)
        self.notice.configure(text='正在同步当前会话…')

    def after_sync(self, latest):
        self.selected['last_message_at'] = latest
        self.show_identity(self.selected)
        conversation_id = self.selected['id']
        token = self.generation + 1
        self.run(lambda: generate_reply(self.client, conversation_id, latest, lambda: self.generation == token),
                 self.show_reply)
        self.notice.configure(text='同步完成，正在生成回复…')

    def show_reply(self, value):
        notice, draft = value
        self.editor.insert('1.0', draft)
        self.notice.configure(text=notice)

    def copy_text(self):
        text = self.editor.get('1.0', 'end-1c').strip()
        if text and self.master.client is self.client:
            self.clipboard_clear()
            self.clipboard_append(text)
            self.notice.configure(text='已复制，请在微信核对收件人后发送。')
