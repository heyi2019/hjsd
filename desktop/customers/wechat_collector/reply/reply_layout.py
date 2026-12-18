"""微信助手的模块导航、客户页签与常用话术。"""
import sys
import tkinter as tk
from tkinter import ttk

from desktop.customers.wechat_collector.reply.reply_customer_search import CustomerSearch

PHRASES = (
    ('了解需求', '您好，想了解哪款游戏？方便说一下您的预算和具体要求吗？'),
    ('核对订单', '麻烦提供一下订单编号，我帮您核对交易进度。'),
    ('售后跟进', '方便发一下遇到问题时的截图吗？请先遮挡密码、验证码等隐私信息。'),
)


def build_layout(window):
    w = window
    bar = ttk.Frame(w, padding=(6, 6))
    bar.pack(fill='x')
    w.toggle = ttk.Button(bar, text='收起', width=4, command=w.fold)
    w.toggle.pack(side='right')
    w.options = ttk.Frame(bar)
    w.options.pack(side='left', fill='x', expand=True)
    w.body = ttk.Frame(w, padding=(12, 0, 12, 8))
    w.body.pack(fill='both', expand=True)
    ttk.Separator(w.body).pack(fill='x')
    footer = ttk.Frame(w.body)
    footer.pack(side='bottom', fill='x')
    ttk.Separator(footer).pack(fill='x', pady=5)
    w.sync_button = ttk.Button(footer, text='立即同步', state='disabled', command=w.manual_sync)
    w.sync_button.pack(side='right')
    w.sync_label = ttk.Label(footer, text='未选择会话')
    w.sync_label.pack(side='left')
    w.notice = ttk.Label(w.body, wraplength=284, font='TkSmallCaptionFont')
    w.notice.pack(side='bottom', fill='x', pady=5)

    match = ttk.Frame(w.body, padding=(0, 6))
    match.pack(fill='x')
    w.switch = ttk.Button(match, text='手动匹配', command=w.switch_conversation)
    w.switch.pack(side='right')
    w.mode = ttk.Label(match, text='自动匹配' if sys.platform == 'darwin' else '手动匹配')
    w.mode.pack(side='left')
    w.identity = ttk.Label(w.body, wraplength=284, justify='left')
    w.identity.pack(fill='x')
    w.picker = ttk.Frame(w.body)
    w.picker.pack(fill='x')
    w.combo = ttk.Combobox(w.picker, state='readonly')
    w.combo.bind('<<ComboboxSelected>>', w.select)
    w.message_button = ttk.Button(w.picker, text='粘贴 UID、名称或消息  ⌘V', command=w.match_message)
    if sys.platform == 'darwin':
        w.bind('<<Paste>>', w.paste_match, add='+')

    pages = {name: ttk.Frame(w.body) for name in ('客户中心', '话术库', 'AI助手', '设置')}
    w.module = tk.StringVar(w, '客户中心')

    def navigate():
        for page in pages.values():
            page.pack_forget()
        pages[w.module.get()].pack(fill='both', expand=True, pady=(8, 0))

    for name in pages:
        ttk.Radiobutton(w.options, text=name, value=name, variable=w.module, style='Toolbutton',
                        command=navigate).pack(side='left', expand=True, fill='x')
    navigate()
    center, phrases, ai, settings = pages.values()
    w.customer_search = CustomerSearch(w, center)
    center = w.customer_search.content
    w.empty = ttk.Label(center, text='等待匹配会话', anchor='center', justify='center', wraplength=260)
    w.empty.pack(fill='both', expand=True)
    w.details = ttk.Notebook(center)
    info, history, analysis = (ttk.Frame(w.details, padding=8) for _ in range(3))
    for page, name in zip((info, history, analysis), ('客户资料', '交易记录', '客户分析')):
        w.details.add(page, text=name)
    w.card = ttk.Label(info, wraplength=250, justify='left')
    w.card.pack(fill='x', pady=6)
    w.link_existing = ttk.Button(info, text='关联已有客户', state='disabled', command=w.review_customer)
    w.register = ttk.Button(info, text='新建并关联客户', state='disabled', command=lambda: w.save_customer(create=True))
    w.trade_summary = ttk.Label(history, wraplength=250)
    w.trade_summary.pack(fill='x', pady=5)
    w.trades = ttk.Treeview(history, columns=('date', 'order', 'status'), show='headings', height=4)
    for key, title, width in [('date', '交易日期', 90), ('order', '订单编号', 82), ('status', '状态', 64)]:
        w.trades.heading(key, text=title)
        w.trades.column(key, width=width, minwidth=44, anchor='center')
    scroll = ttk.Scrollbar(history, command=w.trades.yview)
    w.trades.configure(yscrollcommand=scroll.set)
    scroll.pack(side='right', fill='y')
    w.trades.pack(fill='both', expand=True)
    w.profile = ttk.Label(analysis, wraplength=250, justify='left')
    w.profile.pack(fill='x', pady=6)

    for title, phrase in PHRASES:
        ttk.Button(phrases, text='复制 · ' + title, command=lambda value=phrase: w.copy_phrase(value)).pack(fill='x')
        ttk.Label(phrases, text=phrase, wraplength=280).pack(fill='x', pady=(2, 10))
    w.generate = ttk.Button(ai, text='AI 智能回复', state='disabled', command=w.analyze)
    w.generate.pack(fill='x')
    ttk.Label(ai, text='最近 20 条消息交给 DeepSeek，可能产生费用。', wraplength=280).pack(fill='x')
    w.copy = ttk.Button(ai, text='复制回复', state='disabled', command=w.copy_text)
    w.copy.pack(side='bottom', fill='x')
    w.editor = tk.Text(ai, height=5, width=1, wrap='char', padx=7, pady=7, state='disabled')
    w.editor.pack(fill='both', expand=True, pady=6)
    ttk.Checkbutton(settings, text='跟随微信', variable=w.follow).pack(anchor='w', pady=6)
    ttk.Checkbutton(settings, text='窗口置顶', variable=w.pinned,
                    command=lambda: w.attributes('-topmost', w.pinned.get())).pack(anchor='w', pady=6)
    if sys.platform == 'darwin':
        w.auto = ttk.Checkbutton(settings, text='自动识别微信标题（仅本机）',
                                 variable=w.recognize, command=w.change_mode)
        w.auto.pack(anchor='w', pady=6)
        if sys.platform == 'darwin':
            ttk.Button(settings, text='申请录屏权限（换包后点这里）', command=w.request_capture_permission).pack(fill='x')
            ttk.Button(settings, text='打开 Mac 录屏权限设置', command=w.open_capture_settings).pack(fill='x')
        w.retry_title = ttk.Button(settings, text='重新检测并自动匹配', command=w.retry_matching)
        w.retry_title.pack(fill='x', pady=5)
    w.timer_button = ttk.Button(settings, text='每分钟同步此会话', state='disabled', command=w.toggle_reply_sync)
    w.timer_button.pack(fill='x', pady=10)
