"""客户中心的独立查询区。只有员工输入的关键词会交给 ERP。"""
import tkinter as tk
from tkinter import ttk
from urllib.parse import urlencode


class CustomerSearch:
    def __init__(self, window, center):
        self.window = window
        self.busy = False
        self.ids = set()
        bar = ttk.Frame(center)
        bar.pack(fill='x', pady=(0, 6))
        self.button = ttk.Button(bar, text='搜索', width=5, command=self.search)
        self.button.pack(side='right', padx=(4, 0))
        self.keyword = tk.StringVar(center)
        self.entry = ttk.Entry(bar, textvariable=self.keyword, width=10)
        self.entry.pack(side='left', fill='x', expand=True)
        self.placeholder = ttk.Label(self.entry, text='ERP 客户姓名、编号或微信 UID', font='TkSmallCaptionFont')
        self.placeholder.bind('<Button-1>', lambda _: self.entry.focus_set())
        self.entry.bind('<FocusIn>', lambda _: self.placeholder.place_forget())
        self.entry.bind('<FocusOut>', self.show_placeholder)
        self.entry.bind('<Return>', self.search)
        self.entry.bind('<Escape>', self.close)
        self.show_placeholder()
        self.content = ttk.Frame(center)
        self.content.pack(fill='both', expand=True)
        self.panel = ttk.Frame(center)
        self.hint = ttk.Label(self.panel, wraplength=280)
        self.hint.pack(fill='x', pady=(0, 4))
        actions = ttk.Frame(self.panel)
        actions.pack(side='bottom', fill='x', pady=(6, 0))
        self.back = ttk.Button(actions, text='返回', command=self.close)
        self.back.pack(side='left')
        self.confirm = ttk.Button(actions, text='确认关联', state='disabled', command=window.save_customer)
        self.confirm.pack(side='right')
        self.table = ttk.Treeview(self.panel, columns=('no', 'name'), show='headings', selectmode='browse', height=4)
        self.table.heading('no', text='客户编号')
        self.table.heading('name', text='客户姓名')
        self.table.column('no', width=92, minwidth=74, stretch=False)
        self.table.column('name', width=130, minwidth=68)
        scroll = ttk.Scrollbar(self.panel, command=self.table.yview)
        self.table.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        self.table.pack(fill='both', expand=True)
        self.table.bind('<<TreeviewSelect>>', self.update_choice)
        self.keyword.trace_add('write', self.changed)

    def show_placeholder(self, _event=None):
        if not self.keyword.get():
            self.placeholder.place(x=6, rely=0.5, anchor='w')

    def reset(self, _event=None):
        self.keyword.set('')
        self.panel.pack_forget()
        self.content.pack(fill='both', expand=True)
        if self.entry.focus_get() is not self.entry:
            self.show_placeholder()

    def close(self, _event=None):
        if self.busy:
            return
        if self.panel.winfo_manager():
            self.window.notice.configure(text=self.original_notice)
        self.reset()

    def open(self):
        if not self.panel.winfo_manager():
            self.original_notice = self.window.notice.cget('text')
        self.content.pack_forget()
        self.panel.pack(fill='both', expand=True)
        self.entry.focus_set()
        self.hint.configure(text='输入客户姓名、编号或完整微信 UID。')

    def changed(self, *_args):
        self.ids = set()
        self.table.delete(*self.table.get_children())
        self.hint.configure(text='输入客户姓名、编号或完整微信 UID。')
        self.confirm.configure(state='disabled')

    def selected_id(self):
        choice = self.table.selection()
        if len(choice) == 1 and choice[0] in self.ids:
            return int(choice[0])
        return None

    def update_choice(self, _event=None):
        chosen = self.selected_id()
        enabled = not self.busy and self.window.can_link and chosen is not None
        self.confirm.configure(state='normal' if enabled else 'disabled')
        if chosen is not None and not self.busy:
            number, name = self.table.item(str(chosen), 'values')
            self.hint.configure(text=f'{number} · {name[:44]}')

    def set_busy(self, busy):
        self.busy = busy
        for widget in (self.entry, self.button, self.back):
            widget.configure(state='disabled' if busy else 'normal')
        self.update_choice()

    def search(self, _event=None):
        if self.busy:
            return
        self.open()
        self.changed()
        keyword = self.keyword.get().strip()
        if not keyword or len(keyword) > 128:
            self.hint.configure(text='请输入客户姓名、编号或完整微信 UID，最多 128 字。')
            return
        path = '/wechat/customer-options?' + urlencode({'keyword': keyword})
        client = self.window.client
        self.window.run(lambda: client.get(path)['items'], self.show_results)

    def show_results(self, items):
        for item in items:
            key = str(item['id'])
            self.ids.add(key)
            self.table.insert('', 'end', iid=key, values=(item['customer_no'], item['display_name']))
        w = self.window
        if not items:
            message = '未找到可查看的客户，请更换姓名或编号。'
        elif w.can_link:
            message = '请核对客户编号，选中后确认关联。'
        elif w.selected:
            message = '仅查询，当前会话不可新增关联。'
        else:
            message = '仅查询，匹配微信会话后可关联客户。'
        self.hint.configure(text=message)
        w.notice.configure(text='已显示前 20 位，请缩小范围。' if len(items) == 20 else f'找到 {len(items)} 位客户')
