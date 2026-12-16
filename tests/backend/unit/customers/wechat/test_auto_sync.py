"""WECHAT-01 自动同步只执行员工本次明确启用的业务范围。"""
import importlib
import importlib.util
import pytest


def controller_class():
    name = 'desktop.customers.wechat_collector.sync.auto_sync'
    assert importlib.util.find_spec(name) is not None, '尚未实现自动同步控制'
    return importlib.import_module(name).AutoSyncController


class Clock:
    def __init__(self): self.jobs = {}; self.n = 0
    def after(self, delay, callback):
        self.n += 1; self.jobs[self.n] = (delay, callback); return self.n
    def cancel(self, key): self.jobs.pop(key, None)
    def tick(self):
        key = next(iter(self.jobs)); _, callback = self.jobs.pop(key); callback()


def test_auto_sync_is_opt_in_and_does_not_overlap_or_change_scope():
    clock = Clock(); calls = []; states = []; context = {'scope': ('erp', 'wx', ('a', 'b')), 'busy': False}
    controller = controller_class()(clock.after, clock.cancel, lambda: context['scope'], lambda: context['busy'], lambda: calls.append('sync'), lambda *event: states.append(event))
    assert not controller.enabled and not clock.jobs
    controller.start(context['scope'], '15')
    assert next(iter(clock.jobs.values()))[0] == 15 * 60 * 1000 and not calls
    context['busy'] = True; clock.tick()
    assert calls == [] and len(clock.jobs) == 1
    context['busy'] = False; clock.tick()
    assert calls == ['sync'] and len(clock.jobs) == 1
    context['scope'] = ('erp', 'wx', ('a', 'c')); clock.tick()
    assert not controller.enabled and not clock.jobs and calls == ['sync']
    assert '范围' in states[-1][1]


def test_auto_sync_can_stop_and_invalid_or_unconfirmed_scope_cannot_start():
    clock = Clock(); events = []
    controller = controller_class()(clock.after, clock.cancel, lambda: ('erp', 'wx', ('a',)), lambda: False, lambda: None, lambda *x: events.append(x))
    for scope, interval in [(None, '15'), (('erp', 'wx', ('a',)), '0'), (('erp', 'wx', ('a',)), '1441'), (('erp', 'wx', ('a',)), '1.5')]:
        with pytest.raises(ValueError): controller.start(scope, interval)
    assert not controller.enabled and not clock.jobs
    controller.start(('erp', 'wx', ('a',)), '1')
    controller.stop('已停止')
    assert not controller.enabled and not clock.jobs


def test_auto_sync_failure_remains_visible_and_next_interval_retries():
    clock = Clock(); calls = []; events = []
    def sync():
        calls.append(1)
        if len(calls) == 1: raise RuntimeError('不能泄露的内部信息')
    controller = controller_class()(clock.after, clock.cancel, lambda: ('erp', 'wx', ('a',)), lambda: False, sync, lambda *x: events.append(x))
    controller.start(('erp', 'wx', ('a',)), '2'); clock.tick()
    assert controller.enabled and len(clock.jobs) == 1 and '失败' in events[-1][1]
    assert '不能泄露' not in events[-1][1]
    clock.tick(); assert len(calls) == 2


def test_application_auto_scope_requires_login_explicit_selection_and_incremental():
    from types import SimpleNamespace
    from desktop.customers.wechat_collector.app import Application
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
    selection = [0]
    app = SimpleNamespace(client=None, account=Var('wx'), sessions_account='wx', incremental=Var(True),
                          sessions=[{'username': 'business'}, {'username': 'private'}],
                          listbox=SimpleNamespace(curselection=lambda: selection), login_generation=1)
    assert Application.current_auto_scope(app) is None
    app.client = SimpleNamespace(draft_scope='hashed-erp-account')
    assert Application.current_auto_scope(app) == ('hashed-erp-account', 1, 'wx', ('business',))
    selection.append(1)
    assert Application.current_auto_scope(app)[-1] == ('business', 'private')
    app.incremental.value = False
    assert Application.current_auto_scope(app) is None


def test_session_search_preserves_hidden_selection_and_auto_scope():
    from types import SimpleNamespace
    from desktop.customers.wechat_collector.app import Application, _selected_sessions
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
        def set(self, value): self.value = value
    class Listbox:
        def __init__(self): self.items, self.selected = [], set()
        def curselection(self): return tuple(sorted(self.selected))
        def delete(self, *_): self.items.clear(); self.selected.clear()
        def insert(self, _, value): self.items.append(value)
        def selection_set(self, index): self.selected.add(index)
    sessions = [{'username': 'first', 'display_name': '客户甲'}, {'username': 'second', 'display_name': '交易群乙'}]
    box = Listbox(); box.selected = {0, 1}
    fake = SimpleNamespace(sessions=sessions, visible_sessions=sessions, selected_chats={'first', 'second'}, sessions_progress={}, sessions_labels={'second': ['合作客户']},
        listbox=box, session_search=Var('客户甲'), selection_status=Var(''), client=SimpleNamespace(draft_scope='scope'),
        account=Var('wx'), sessions_account='wx', incremental=Var(True), login_generation=1)
    Application.filter_sessions(fake)
    assert len(box.items) == 1 and '客户甲' in box.items[0]
    assert [item['username'] for item in _selected_sessions(fake)] == ['first', 'second']
    assert Application.current_auto_scope(fake)[-1] == ('first', 'second')
    box.selected.clear()
    assert [item['username'] for item in _selected_sessions(fake)] == ['second']
    fake.selected_chats = {item['username'] for item in _selected_sessions(fake)}
    fake.session_search.value = ''
    Application.filter_sessions(fake)
    assert box.selected == {1} and '已选 1 个' in fake.selection_status.value
    fake.session_search.value = '合作客户'
    Application.filter_sessions(fake)
    assert len(box.items) == 1 and '交易群乙' in box.items[0] and '标签：合作客户' in box.items[0]
    assert [item['username'] for item in _selected_sessions(fake)] == ['second']


def test_switching_login_clears_previous_session_before_new_login_completes():
    from types import SimpleNamespace
    from desktop.customers.wechat_collector.app import Application
    events = []
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
    app = SimpleNamespace(client=object(), busy=False, login_generation=0, auto_controller=SimpleNamespace(stop=events.append),
                          url=Var('https://erp.example.com'), status=SimpleNamespace(set=events.append),
                          web_job_active=lambda: False, stop_web_bridge=lambda: events.append('bridge stopped'),
                          account_changed=lambda: events.append('cleared selection'),
                          start=lambda action, done: None)
    Application.web_login(app)
    assert app.client is None
    assert app.login_generation == 1 and 'cleared selection' in events
    events.clear()
    previous = app.client = object()
    app.web_bridge = object()
    Application.web_login(app)
    assert app.client is previous and 'bridge stopped' not in events and 'cleared selection' not in events


def test_auto_sync_locks_login_fields_and_keeps_stop_available_while_busy():
    from types import SimpleNamespace
    from desktop.customers.wechat_collector.app import Application
    class Widget:
        def __init__(self): self.options = {}
        def configure(self, **values): self.options.update(values)
    interval, button, web_login = Widget(), Widget(), Widget()
    app = SimpleNamespace(busy=True, auto_interval=interval,
                          auto_button=button, web_login_button=web_login, auto_status=SimpleNamespace(set=lambda value: None))
    Application.auto_state_changed(app, True, '已开启')
    assert interval.options['state'] == 'disabled'
    assert button.options['state'] == 'normal' and button.options['text'] == '停止自动同步'
    assert web_login.options['state'] == 'disabled'
    app.busy = False
    Application.auto_state_changed(app, False, '已停止')
    assert web_login.options['state'] == 'normal' and interval.options['state'] == 'normal'
