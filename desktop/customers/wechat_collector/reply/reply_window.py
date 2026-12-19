"""置顶回复窗。仅使用员工选择的 ERP 会话，仅提供可复制的回复草稿。"""
from datetime import datetime
import subprocess
import sys
from time import monotonic, time
from queue import Empty, Queue
from threading import Thread
import tkinter as tk


from desktop.customers.wechat_collector.sync.auto_sync import AutoSyncController
from desktop.customers.wechat_collector.collector import CollectorError
from desktop.customers.wechat_collector.reply.reply_activity import identity, recent_activity
from desktop.customers.wechat_collector.reply.reply_layout import build_layout
from desktop.customers.wechat_collector.reply.reply_sync import sync_reply
from desktop.customers.wechat_collector.sync.session_directory import contact_index
from desktop.customers.wechat_collector.transport import run_wxkit
from desktop.customers.wechat_collector.reply.title_match import (
    contact_uid, pasted_matches, resolve_chat, title_directory, title_key,
)
from desktop.customers.wechat_collector.reply.title_reader import TitleReader
from desktop.customers.wechat_collector.reply.window_dock import current_chat_window, dock_bounds, dock_geometry, wechat_bounds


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
        self.follow = tk.BooleanVar(self, True)
        self.pinned = tk.BooleanVar(self, True)
        self.anchor = None
        self.follow_hidden = False
        self.waiting_for_wechat = sys.platform == 'darwin'
        self.recognize = tk.BooleanVar(self, sys.platform == 'darwin')
        self.can_register = self.can_link = False
        build_layout(self)
        self.after(250, self.track_window)
        self.title_pause_reason = None
        self.resume_draft = None
        self.title_reader = TitleReader()
        self.title_epoch = 0
        self.chat_window = None
        self.next_window_check = 0
        self.title_results = Queue()
        self.contacts = {}
        self.contacts_until = 0
        self.contacts_pending = self.contacts_partial = False
        self.title_busy = False
        self.next_scan = 0
        self.refresh_pending = False
        self.retry_directory_at = None
        self.manual_title = None
        self.manual_picker = False
        self.synced_ids = set()
        self.activity_since = int(time()) - 1
        self.activity_rows = []
        self.title_fallback = False
        self.last_title_error = None
        self.title_rows = []
        self.known_titles = frozenset()
        self.previous_title = None
        self.matched_title = None
        self.title_candidates = {}  # 切换会话时容忍 OCR 过渡帧抖动：key -> (计数, 时间戳)
        self.after(500, self.scan_title)
        self.reply_timer = AutoSyncController(
            self.after, self.after_cancel, self.reply_scope, self.sync_busy,
            self.sync_once, self.sync_status)
        self.after(100, self.poll)
        if conversation_id is not None:
            self.focus_conversation(conversation_id)
        elif self.recognize.get():
            self.toggle_titles()
        else:
            self.load_conversations()

    def open_capture_settings(self):
        try:
            subprocess.run(['open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'],
                           check=True, timeout=4)
        except (OSError, subprocess.SubprocessError):
            self.notice.configure(text='请打开系统设置 → 隐私与安全性 → 录屏与系统录音。')

    def request_capture_permission(self):
        """主动触发系统录屏授权弹窗，换包后重新登记当前 App。"""
        from desktop.customers.wechat_collector import permissions as perms
        if perms.request_screen_capture():
            self.notice.configure(text='若弹出授权框请点“允许”，然后重启助手。')
        else:
            self.notice.configure(text='无法申请权限，请用「打开 Mac 录屏权限设置」手动开启。')

    def retry_matching(self):
        self.contacts_until = 0
        draft = (self.selected['id'], self.editor.get('1.0', 'end-1c')) if self.selected else self.resume_draft
        self.recognize.set(True)
        self.toggle_titles()
        self.resume_draft = draft

    def toggle_titles(self):
        self.mode.configure(text='自动匹配' if self.recognize.get() else '手动模式')
        self.title_reader.close()
        self.title_reader = TitleReader()
        self.title_busy = False
        self.chat_window = None
        self.next_window_check = 0
        self.title_pause_reason = None
        self.last_title_error = None
        self.retry_directory_at = None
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
        self.complete = False
        self.notice.configure(text='等待微信标题…')
        if self.waiting_for_wechat and self.follow.get():
            self.mode.configure(text='自动匹配 · 等待微信')
            self.empty.configure(text='请切到微信聊天主窗口\n助手会自动识别当前会话')
            self.sync_label.configure(text='等待匹配')
            self.notice.configure(text='如有微信设置窗口，请先切回聊天窗口。')
        self.refresh_titles()

    def refresh_titles(self, ids=()):
        self.synced_ids.update(ids)
        if self.refresh_pending or not (self.recognize.get() or self.synced_ids):
            return
        self.refresh_pending = True
        self.retry_directory_at = None
        epoch = self.title_epoch
        synced, self.synced_ids = self.synced_ids, set()
        previous = self.activity_rows or self.title_rows
        since = self.activity_since

        def refresh():
            try:
                page = title_directory(self.client)
                if page and synced and len(page['items']) == page['total']:
                    changes = recent_activity(previous, page['items'], synced, since)
                    self.title_results.put((epoch, 'activity', (page['items'], changes)))
            except Exception:
                page = None
            self.title_results.put((epoch, 'refresh', page))
        Thread(target=refresh, daemon=True).start()

    def show_activity(self, rows, changes):
        self.activity_rows = rows
        if self.selected and not self.recognize.get():
            current = next((r for r in rows if identity(r) == identity(self.selected) and r['can_manage']), None)
            if not current:
                self.clear_selection()
            elif current in changes:
                self.selected = current
                self.show_identity(current)
                if not self.switch.instate(['disabled']):
                    self.load_card()

    def scan_title(self):
        try:
            self._scan_once()
        finally:
            self.after(45 if self.title_busy else 80, self.scan_title)

    def _observe_chat_window(self):
        window = current_chat_window()
        previous, self.chat_window = self.chat_window, window
        self.next_window_check = monotonic() + 0.18
        if previous == window:
            return
        self.next_scan = 0
        if previous is None:
            return
        # 即使两个窗口的标题、位置都相同，也不能沿用旧窗口的 OCR、客户卡和手选。
        self.title_epoch += 1
        if self.selected:
            self.resume_draft = (self.selected['id'], self.editor.get('1.0', 'end-1c'))
        self.clear_selection()
        self.previous_title = self.matched_title = None
        self.last_title_error = None
        self.notice.configure(text='正在重新核对微信会话…')

    def _scan_once(self):
        ready = (self.recognize.get() and not self.follow_hidden and self.body.winfo_manager()
                 and not (self.waiting_for_wechat and self.follow.get()))
        now = monotonic()
        if ready and (not self.title_results.empty() or now >= self.next_window_check
                      or (not self.title_busy and now >= self.next_scan)):
            self._observe_chat_window()
        if not self.title_results.empty():
            epoch, kind, result = self.title_results.get_nowait()
            current = self.recognize.get() and epoch == self.title_epoch
            if kind == 'contacts':
                self.contacts_pending = False
                self.contacts, self.contacts_partial = result
                self.contacts_until = monotonic() + (300 if self.contacts else 30)
                if self.recognize.get() and not self.selected and not self.manual_picker:
                    self.previous_title = self.matched_title = None
            elif kind == 'activity':
                if epoch == self.title_epoch:
                    self.show_activity(*result)
            elif kind == 'refresh':
                self.refresh_pending = False
                if self.synced_ids or (not current and self.recognize.get()):
                    self.refresh_titles()
                if current and (result is None or len(result['items']) != result['total']):
                    self.complete = False
                    self.retry_directory_at = monotonic() + 5
                    self.previous_title = self.matched_title = None
                    if self.selected and not self.title_fallback:
                        self.resume_draft = (self.selected['id'], self.editor.get('1.0', 'end-1c'))
                        self.clear_selection()
                    self.notice.configure(text='会话目录暂未加载完整，正在自动重试。')
                elif current:
                    self.retry_directory_at = None
                    self.title_rows = result['items']
                    self.known_titles = frozenset(row['name'] for row in self.title_rows)
                    if self.title_fallback and self.manual_picker:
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
                                and (self.title_fallback or self.resolve_title(self.matched_title or '').rows == [row])):
                            changed = (row.get('customer_ids') != self.selected.get('customer_ids')
                                       or row.get('last_message_at') != self.selected.get('last_message_at'))
                            self.selected = row
                            self.show_identity(row)
                            if changed and not self.switch.instate(['disabled']):
                                self.load_card()
                        else:
                            self.clear_selection()
                            self.previous_title = self.matched_title = None
            elif kind == 'scan':
                source, reading = result
                if source is not self.title_reader:
                    return
                self.title_busy = False
                if current and not self.follow_hidden and self.body.winfo_manager():
                    self.apply_title(*reading)
        if (self.recognize.get() and self.retry_directory_at is not None
                and monotonic() >= self.retry_directory_at):
            self.refresh_titles()
        if ready and now >= self.next_scan:
            # 独立聊天已有系统标题，不等待仍在执行的主窗 OCR。
            if self.chat_window and self.chat_window.title:
                self.next_scan = now + 0.22
                self.apply_title(self.chat_window.title, 1.0)
                return
            if self.title_busy:
                return
            if self.chat_window is None:
                self.next_scan = now + 0.55
                self.apply_title(None, '请切回微信聊天窗口。')
                return
            reader = self.title_reader
            delay = getattr(reader, 'scan_interval', 0.55 if self.title_fallback else 0.22)
            self.next_scan = monotonic() + delay
            self.title_busy = True
            epoch = self.title_epoch

            def scan():
                try:
                    text, score = reader.read()
                except Exception:
                    text, score = None, '微信标题读取中断，正在重试。也可手动匹配。'
                self.title_results.put((epoch, 'scan', (reader, (text, score))))
            Thread(target=scan, daemon=True).start()

    def load_contacts(self):
        if self.contacts_pending:
            return
        self.contacts_pending = True
        epoch = self.title_epoch
        def read():
            try:
                result = contact_index(run_wxkit)
            except Exception:
                result = {}, True
            self.title_results.put((epoch, 'contacts', result))
        Thread(target=read, daemon=True).start()

    def resolve_title(self, text):
        app = self.master
        directories = list(self.contacts.get(title_key(text), ()))
        if app.sessions_account:
            directories.append((app.sessions_account, app.sessions))
        controller = app.web_controller
        if controller:
            # 网页端按整批替换目录，只在锁内取得同一批的账号和目录引用。
            with controller.lock:
                if controller.account in controller.accounts:
                    directories.append((controller.account, controller.sessions.values()))
        return resolve_chat(text, self.title_rows, directories)

    def apply_title(self, text, confidence):
        # None 表示主窗识别不可用。空字符串仅表示本帧没有读到标题。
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
                self.mode.configure(text='自动匹配 · 等待标题')
                self.sync_label.configure(text='等待匹配')
            if self.manual_picker or self.rows:
                self.notice.configure(text=reason)
            else:
                self.empty.configure(text=f'{reason}\n恢复后会自动匹配客户')
                self.notice.configure(text='需要临时选择会话时，请点右上角「手动匹配」。')
            return
        key = title_key(text)
        if self.title_fallback and self.manual_title == key:
            return
        if self.title_fallback:
            if self.selected:
                self.resume_draft = (self.selected['id'], self.editor.get('1.0', 'end-1c'))
            if not getattr(self.title_reader, 'scan_interval', None):
                self.next_scan = 0
        self.title_fallback = False
        if self.matched_title == key or (self.selected and self.previous_title and self.previous_title[0] == key):
            return
        # 切换会话时主窗 OCR 会读到过渡帧，标题在 A→空→B 之间波动。
        # 用短窗口内的候选计数容忍抖动：同一 key 在窗口内再次出现就累计，
        # 只有确实换到另一个稳定标题才重置，避免卡在“正在核对标题…”。
        now = monotonic()
        candidates = getattr(self, 'title_candidates', None)
        if candidates is None:
            candidates = self.title_candidates = {}
        for old in [k for k, (_, t) in candidates.items() if now - t > 2.0]:
            candidates.pop(old, None)
        if self.previous_title is None or self.previous_title[0] != key:
            prior = candidates.get(key)
            if prior and now - prior[1] <= 2.0:
                # 过渡帧回到此前的候选，沿用其计数继续确认。
                count = prior[0] + 1 if confidence >= 0.5 and prior[0] >= 0.5 else 1
                self.previous_title = (key, confidence, count)
                candidates[key] = (count, now)
                self.notice.configure(text='正在核对标题…')
                return
            self.clear_selection()
            self.matched_title = None
            self.previous_title = (key, confidence, 1)
            candidates[key] = (1, now)
            self.notice.configure(text='正在核对标题…' if key else '未识别到微信标题，请打开微信聊天。')
            return
        _, previous, count = self.previous_title
        count = count + 1 if confidence >= 0.5 and previous >= 0.5 else 1
        self.previous_title = (key, confidence, count)
        candidates[key] = (count, now)
        # 原版单帧 OCR 在第二次同名时展示标题，只有两次高置信才允许自动选中。
        detached = self.chat_window and self.chat_window.title
        strict = not detached and getattr(self.title_reader, 'strict_two_frames', False)
        high = min(confidence, previous) >= 0.8
        if key and not strict and not high and self.previous_title[2] < 3:
            if confidence >= 0.5:
                return
            self.show_rows(self.resolve_title(text).rows)
            self.notice.configure(text='标题识别不确定，请手动核对会话。')
            return
        self.matched_title = key
        if not key:
            return
        self.identity.configure(text=f'微信 · {text[:64]}')
        result = self.resolve_title(text)
        matches = result.rows
        if (not matches and self.complete and high and not result.ambiguous
                and not (detached and self.chat_window.ambiguous)):
            if monotonic() >= self.contacts_until:
                self.load_contacts()
                self.empty.configure(text='正在本机核对微信联系人…')
                self.notice.configure(text='只读取联系人目录，不同步聊天。')
                return
            if result.uid:
                self.rows = [dict(id=None, kind='PRIVATE', name=result.contact_name, source_id=result.uid,
                                  account=result.account, can_manage=True, customer_ids=[])]
                self.combo.configure(values=[text])
                self.combo.current(0)
                self.select(None)
                return
        self.show_rows(matches)
        if not self.rows:
            self.empty.configure(text='尚未匹配 ERP 会话')
            self.sync_label.configure(text='未匹配')
            if not self.complete:
                self.notice.configure(text='正在加载 ERP 会话，完成后会自动匹配。')
            elif matches:
                self.notice.configure(text='此会话没有维护权限。')
            elif result.group:
                self.empty.configure(text='本机群聊 · 暂未关联 ERP 会话')
                self.notice.configure(text='群聊没有单一好友 UID。可搜索客户，或同步业务群后关联多位客户。')
            elif result.uid:
                self.empty.configure(text=f'本机同名私信 · 待核对\n微信 UID　{result.uid}')
                self.notice.configure(text='请核对来源账号和联系人，或使用手动匹配。')
            elif result.ambiguous:
                self.notice.configure(text='本机存在同名会话，请核对来源账号和 UID。')
            else:
                self.notice.configure(text='部分联系人目录不可读，请核对微信账号或手动匹配。'
                                      if self.contacts_partial else '未找到对应联系人，可在上方搜索 ERP 客户。')
        elif result.ambiguous or (detached and self.chat_window.ambiguous):
            self.notice.configure(text='有多个同名微信窗口，请手动核对来源账号和会话。')
        elif self.complete and len(matches) == 1 and (not strict or (high and len(self.title_rows) <= 500)):
            self.combo.current(0)
            self.select(None)
            self.notice.configure(text='已自动匹配，请核对来源账号和会话后再生成。')
        else:
            self.notice.configure(text=f'识别到「{text[:36]}」，请确认会话。')

    def track_window(self):
        follow = self.follow.get()
        # 前台微信窗（主窗或独立聊天窗）= 当前正在使用的窗，作为贴靠目标。
        front_bounds = wechat_bounds(None if self.recognize.get() else self.known_titles) if follow else None
        # 首次贴靠前保留可见的等待提示，不能在用户打开助手时立刻消失。
        if self.waiting_for_wechat and follow:
            if not front_bounds:
                self.after(200, self.track_window)
                return
            self.waiting_for_wechat = False
            self.next_scan = 0
        if follow and sys.platform in ('darwin', 'win32') and not front_bounds:
            # 前台没有微信窗：暂停标题识别，避免误配其他窗口。
            # 再区分：微信退到后台(窗口仍在)只暂停不隐藏；微信窗口全没了则跟随隐藏。
            if not self.follow_hidden:
                self.follow_hidden = True
                self.anchor = None
                self.title_epoch += 1
                if self.recognize.get():
                    if self.selected:
                        self.resume_draft = (self.selected['id'], self.editor.get('1.0', 'end-1c'))
                    self.clear_selection()
                    self.previous_title = self.matched_title = None
                    self.notice.configure(text='正在重新核对微信会话…')
            if not dock_bounds() and self.state() != 'withdrawn':
                self.withdraw()
            self.after(200, self.track_window)
            return
        folded = not self.body.winfo_manager()
        width = self.winfo_width()
        anchor = (front_bounds, folded, width)
        if front_bounds and anchor != self.anchor:
            screen = (0, 28, self.winfo_screenwidth(), self.winfo_screenheight() - 50)
            if 0 <= front_bounds[0] + front_bounds[2] // 2 < screen[2] and 0 <= front_bounds[1] < screen[3]:
                self.geometry(dock_geometry(front_bounds, screen, width, folded))
        self.anchor = anchor
        if self.follow_hidden:
            self.follow_hidden = False
            self.next_scan = 0
            self.deiconify()
        self.after(100 if front_bounds else 300, self.track_window)

    def fold(self):
        self.anchor = None
        if self.body.winfo_manager():
            if self.recognize.get():
                self.clear_selection()
                self.title_epoch += 1
                self.previous_title = self.matched_title = None
            self.saved_size = self.geometry().split('+')[0].split('-')[0]
            self.body.pack_forget()
            self.options.pack_forget()
            self.geometry('96x48')
            self.toggle.configure(text='展开')
        else:
            self.options.pack(side='left', expand=True, fill='x')
            self.geometry(self.saved_size)
            self.body.pack(fill='both', expand=True)
            self.toggle.configure(text='收起')

    def controls(self, busy):
        state = 'disabled' if busy else 'normal'
        if sys.platform == 'darwin':
            self.auto.configure(state=state)
            self.retry_title.configure(state=state)
        self.register.configure(state=state if self.can_register else 'disabled')
        self.link_existing.configure(state=state if self.can_link else 'disabled')
        self.customer_search.set_busy(busy)
        self.switch.configure(state=state)
        self.message_button.configure(state=state)
        self.combo.configure(state='disabled' if busy else 'readonly')
        ready = state if self.selected and self.selected['id'] else 'disabled'
        self.timer_button.configure(state='normal' if self.reply_timer.enabled else ready)
        for widget in (self.generate, self.copy, self.editor, self.sync_button):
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
                if self.card.cget('text') == '正在读取 ERP 客户档案…':
                    self.card.configure(text='ERP 客户档案读取失败')
                self.notice.configure(text=value)
        self.after(100, self.poll)

    def focus_conversation(self, conversation_id):
        if not self.body.winfo_manager():
            self.fold()
        if self.selected and self.selected['id'] == conversation_id:
            return
        self.load_conversations(conversation_id)

    def clear_selection(self):
        self.manual_title = None
        self.manual_picker = False
        if sys.platform == 'darwin':
            self.switch.configure(text='手动匹配' if self.recognize.get() else '返回自动匹配')
        self.reply_timer.stop()
        self.details.pack_forget()
        self.empty.configure(text='请在微信打开聊天，匹配后查看客户资料。')
        self.empty.pack(fill='both', expand=True)
        self.reset_customer_actions()
        self.message_button.pack_forget()
        self.combo.pack_forget()
        self.title_fallback = False
        self.generation += 1
        self.selected = None
        self.rows = []
        self.combo.set('')
        self.combo.configure(values=())
        self.reset_trades()
        self.sync_label.configure(text='未选择会话')
        self.mode.configure(text='自动匹配' if self.recognize.get() else '手动模式')
        self.card.configure(text='')
        self.identity.configure(text='')
        self.profile.configure(text='')
        self.editor.configure(state='normal')
        self.editor.delete('1.0', 'end')
        self.controls(False)

    def load_conversations(self, conversation_id=None):
        self.toggle_titles()
        if not self.recognize.get():
            self.clear_selection()
        if conversation_id is not None:
            # ERP 明确指定的记录可立即查看，恢复读到微信标题时继续自动跟随。
            self.title_fallback = self.recognize.get()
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
        def manual(page):
            self.title_rows = page['items']
            self.complete = len(self.title_rows) == page['total']
            self.title_fallback = True
            self.show_rows(self.title_rows)

        self.run(lambda: title_directory(self.client), manual)

    def change_mode(self):
        if self.recognize.get():
            self.toggle_titles()
        else:
            self.load_conversations()

    def switch_conversation(self):
        if sys.platform == 'darwin' and (self.manual_picker or not self.recognize.get()):
            self.retry_matching()
            return
        if self.recognize.get():
            # 同一个标题不要马上抢回焦点。切换聊天后恢复自动匹配。
            hold = self.manual_title or self.matched_title or (self.previous_title and self.previous_title[0])
            if self.selected:
                self.resume_draft = (self.selected['id'], self.editor.get('1.0', 'end-1c'))
            self.title_epoch += 1
            self.previous_title = self.matched_title = None
            self.clear_selection()
            self.manual_title = hold
            self.manual_picker = True
            self.title_fallback = True
            self.switch.configure(text='返回自动匹配')
            self.show_rows(self.title_rows)
        else:
            self.load_conversations()

    def paste_match(self, event):
        if (event.widget is self.editor or event.widget is self.customer_search.entry
                or not self.message_button.winfo_ismapped()):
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
            self.notice.configure(text='请复制完整微信 UID、会话名称或 8 到 2048 字的文字消息。')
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
            self.choose_conversation(rows[0]['id'])
        else:
            self.show_rows(rows)
            self.notice.configure(text='匹配到多个会话，请点选核对。' if len(rows) > 1 else '请核对会话。')

    def choose_conversation(self, conversation_id):
        for index, row in enumerate(self.rows):
            if row['id'] == conversation_id:
                self.combo.current(index)
                self.select(None)
                break

    def show_rows(self, rows):
        self.rows = [row for row in rows if row['can_manage']]
        self.message_button.pack_forget()
        self.combo.pack_forget()
        if self.selected:
            return
        if self.rows and self.title_fallback and sys.platform == 'darwin':
            self.message_button.pack(fill='x', pady=5)
        mode = '自动匹配 · 临时指定' if self.title_fallback else '自动匹配'
        self.mode.configure(text=mode if self.recognize.get() and not self.manual_picker else '手动模式')
        self.combo.configure(values=[
            f"{row['name'][:12]} · {contact_uid(row) or '#' + str(row['id'])} · {row['account'][-8:]}"
            for row in self.rows])
        self.empty.configure(text='请选择会话以查看客户资料。' if self.rows else '暂无匹配会话')
        self.combo.set(f'选择会话（{len(self.rows)}）')
        if self.rows:
            self.combo.pack(fill='x', pady=6)
        if self.manual_picker:
            self.notice.configure(text='临时手动匹配。点右上角返回自动匹配，或切换到可识别的微信聊天。')
        elif self.title_fallback and self.title_pause_reason and self.rows:
            self.notice.configure(text=self.title_pause_reason)
        else:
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
        self.message_button.pack_forget()
        self.combo.pack_forget()
        self.empty.pack_forget()
        self.details.pack(fill='both', expand=True)
        self.reply_timer.stop()
        row = self.selected = self.rows[index]
        if not self.recognize.get():
            self.known_titles = frozenset([row['name']])
        self.controls(False)
        self.editor.delete('1.0', 'end')
        if row['id'] and self.resume_draft and self.resume_draft[0] == row['id']:
            self.editor.insert('1.0', self.resume_draft[1])
        self.resume_draft = None
        self.show_identity(row)
        self.load_card()

    def reset_customer_actions(self):
        self.can_register = self.can_link = False
        self.uid_matches = []
        self.register.pack_forget()
        self.link_existing.pack_forget()
        self.customer_search.reset()

    def load_card(self, feedback=None):
        uid = contact_uid(self.selected) if self.selected['id'] is None else None
        path = f"/wechat/conversations/{self.selected['id']}/customer-cards"
        self.reset_customer_actions()
        self.reset_trades()
        self.card.configure(text='正在读取 ERP 客户档案…')

        def loaded(result):
            self.show_card(result)
            if feedback:
                self.notice.configure(text=feedback)

        if uid:
            token = self.generation + 1
            window = self.chat_window
            def preview():
                if ((window and current_chat_window() != window) or self.generation != token
                        or self.master.client is not self.client):
                    raise CollectorError('会话已切换，已停止客户预览。')
                return self.client.request('/wechat/contact-preview', {'source_id': uid})
            self.run(preview, loaded)
        else:
            self.run(lambda: self.client.get(path), loaded)

    def review_customer(self):
        if len(self.uid_matches) == 1:
            self.save_customer(suggested=True)
        else:
            self.customer_search.open()
            if self.uid_matches:
                self.customer_search.keyword.set('')
                self.customer_search.show_results(self.uid_matches)

    def save_customer(self, *, create=False, suggested=False):
        if (not self.can_link or not self.selected or self.switch.instate(['disabled'])
                or self.master.client is not self.client or self.selected.get('customer_ids')):
            return
        customer_id = None
        if suggested and len(self.uid_matches) == 1:
            customer_id = self.uid_matches[0]['id']
        elif not create:
            customer_id = self.customer_search.selected_id()
        if (create and not self.can_register) or (not create and not customer_id):
            return
        client, conversation = self.client, identity(self.selected)
        local = self.selected.copy() if conversation[0] is None else None
        base = f'/wechat/conversations/{conversation[0]}'
        window = self.chat_window if self.recognize.get() else None
        token = self.generation + 1

        def save():
            # 独立窗口切换可能早于下一次扫描。提交前重新核对窗口编号和登录会话。
            if ((window and current_chat_window() != window) or self.generation != token
                    or self.master.client is not client or not self.selected
                    or identity(self.selected) != conversation or self.selected.get('customer_ids')):
                raise CollectorError('会话或账号已切换，请重新选择客户。')
            if local:
                return client.request('/wechat/contact-links', dict(
                    account=local['account'], source_id=local['source_id'],
                    name=local['name'], customer_id=customer_id))
            if create:
                return client.request(base + '/customer-cards', {})
            try:
                return client.request(base + '/customers', {
                    'customer_ids': [customer_id], 'expected_customer_ids': [],
                }, method='PUT')
            except CollectorError as exc:
                if exc.code != 'customer_link_conflict':
                    raise
                return None

        def saved(result):
            if local:
                self.selected.update(id=result['id'], customer_ids=result['customer_ids'])
                self.load_card('已关联客户，未同步聊天记录。')
            elif create:
                self.show_card(result)
                self.notice.configure(text='已关联客户，请核对客户档案。')
            elif result is None:
                self.load_card('关联已变化，未覆盖原客户。请核对更新后的档案。')
            else:
                self.selected['customer_ids'] = result['customer_ids']
                self.load_card('已关联客户。')
            self.refresh_titles()

        self.run(save, saved)

    def reset_trades(self):
        self.trades.delete(*self.trades.get_children())
        self.trade_summary.configure(text='暂无可查看的交易记录')

    def show_card(self, result):
        self.reset_trades()
        items = result['items']
        self.reset_customer_actions()
        self.can_link = bool(self.selected and self.selected['can_manage'] and result.get('can_link', True)
                             and not result['linked']
                             and not items and not self.selected.get('customer_ids'))
        uid = contact_uid(self.selected)
        if self.can_link and uid:
            self.uid_matches = result.get('uid_matches', [])
        self.can_register = self.can_link and not self.uid_matches and result['can_register']
        if self.can_link:
            action = '关联已有客户'
            if len(self.uid_matches) == 1:
                action = f"确认关联 {self.uid_matches[0]['customer_no']}"
            elif self.uid_matches:
                action = '核对 UID 匹配的客户'
            self.link_existing.configure(state='normal', text=action)
            self.link_existing.pack(fill='x', pady=(4, 2))
        if self.can_register:
            self.register.configure(state='normal')
            self.register.pack(fill='x')
        if result.get('preview'):
            items = [result['preview']]
        lines = [f"{item['customer_no']} · {item['name'][:24]}" for item in items[:3]]
        if result.get('preview'):
            lines[0] = '待确认 · ' + lines[0]
        if len(items) > 3:
            lines.append(f"共 {len(items)} 位客户，更多请查看 ERP")
        if items and 'orders' in items[0]:
            card = items[0]
            lines.extend(['', f"来源　{card['source'] or '未填写'}", f"标签　{', '.join(card['tags'])[:32] or '无'}"])
            self.trade_summary.configure(text=f"共 {card['orders']} 笔　进行中 {card['active']} 笔\n"
                                              f"最近交易　{card['last_trade'] or '暂无'}")
            statuses = {'ACTIVE': '进行中', 'INSTALLMENT': '分期中', 'COMPLETED': '已完成', 'CANCELLED': '已取消'}
            for order in card.get('transactions', []):
                status = statuses.get(order['status'], order['status'])
                self.trades.insert('', 'end', values=(order['trade_date'], order['order_no'], status))
        elif len(items) > 1:
            self.trade_summary.configure(text='此会话关联多位客户，请在 ERP 分别查看交易。')
        if not lines:
            if len(self.uid_matches) == 1:
                match = self.uid_matches[0]
                lines.append(f"UID 匹配 · 待确认\n{match['customer_no']} · {match['display_name'][:32]}")
            elif self.uid_matches:
                lines.append('同一 UID 匹配多位客户，请核对后选择。')
            else:
                lines.append('已关联，暂无可查看的客户' if result['linked'] else '此会话尚未关联 ERP 客户')
        if uid:
            lines.insert(1, f'微信 UID　{uid}')
        elif self.selected['kind'] == 'PRIVATE':
            lines.insert(1, '微信 UID　暂未获取')
        self.card.configure(text='\n'.join(lines))
        if self.selected['id'] is None:
            self.sync_label.configure(text='本机联系人')
            self.notice.configure(text=('部分账号不可读，请核对来源账号。' if self.contacts_partial else '')
                                  + '确认关联只保存联系人信息，不同步聊天。')
        elif not self.recognize.get():
            self.notice.configure(text='手动模式，切换聊天后请重选。')
        elif self.title_fallback:
            self.notice.configure(text='当前为指定会话。读到新的微信标题后会自动切换。')
        else:
            self.notice.configure(text='已自动匹配，请核对微信账号和会话。')

    def show_identity(self, row):
        stamp = row.get('last_message_at')
        latest = datetime.fromtimestamp(stamp).strftime('%m-%d %H:%M:%S') if stamp else '暂无'
        kind = '群聊' if row['kind'] == 'GROUP' else '私信'
        self.sync_label.configure(text=f'最新消息 {latest}')
        self.identity.configure(text=f"{kind} · {row['name'][:32]}\n来源账号 · {row['account']}")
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
        if (self.master.client is self.client and self.selected and self.selected['id'] and self.selected['can_manage']
                and self.selected.get('source_id')):
            return identity(self.selected)
        return None

    def sync_busy(self):
        app = self.master
        return (self.switch.instate(['disabled']) or app.busy or app.web_job_active()
                or app.auto_controller.enabled
                or bool(app.web_controller and app.web_controller.dispatch('auto_state', {})['enabled']))

    def sync_status(self, enabled, message):
        self.timer_button.configure(text='停止同步此会话 · 每分钟' if enabled else '每分钟同步此会话')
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

    def copy_phrase(self, value):
        if self.master.client is self.client:
            self.clipboard_clear()
            self.clipboard_append(value)
            self.notice.configure(text='话术已复制，请在微信核对后发送。')

    def manual_sync(self):
        if not self.reply_scope() or self.sync_busy():
            self.notice.configure(text='请检查会话来源，或等待其他同步结束。')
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
        self.sync_label.configure(text=datetime.now().strftime('已同步 %H:%M'))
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
        self.sync_label.configure(text=datetime.now().strftime('已同步 %H:%M'))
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
