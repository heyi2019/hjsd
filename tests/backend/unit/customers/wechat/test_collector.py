"""WECHAT-01 微信采集助手只上传用户选定会话并保留失败状态。"""
import pytest
from desktop.customers.wechat_collector.collector import Collector, CollectorError, validate_server_url


def test_collect_selected_session_paginates_and_maps_only_that_session(tmp_path, monkeypatch):
    calls = []
    def runner(args):
        calls.append(args)
        if args[0:2] == ['messages', 'list']:
            off = int(args[args.index('--offset') + 1])
            message = {'server_id': 15, 'chat_username': 'selected', 'create_time': 1800000000, 'sender_username': 'wxid_a', 'msg_type': 'text', 'content': '你好'}
            return {'messages': [message] if off == 0 else [], 'skipped_shards': []}
        raise AssertionError(args)
    posted = []
    c = Collector(runner, lambda body: (posted.append(body) or {'id': 1, 'message_ids': {'15': 15}}), page_size=1)
    result = c.sync('acct', {'username': 'selected', 'display_name': '客户', 'is_group': False}, '2026-12-01')
    assert result == 1 and len(posted) == 1
    assert posted[0]['conversation'] == 'selected' and posted[0]['messages'][0]['server_id'] == '15'
    assert all(a[a.index('--chat') + 1] == 'selected' for a in calls)

    from desktop.customers.wechat_collector.reply.reply_sync import sync_reply
    from desktop.customers.wechat_collector.sync.sync_checkpoint import SyncCheckpointStore
    from desktop.customers.wechat_collector.sync.sync_task_drafts import SyncTaskDraftStore
    drafts = SyncTaskDraftStore(tmp_path / 'tasks.json', 'employee')
    checkpoints = SyncCheckpointStore(tmp_path / 'progress.db', 'employee')
    checkpoints.select('acct', ['other'])
    monkeypatch.setattr(SyncTaskDraftStore, 'for_client', lambda _: drafts)
    monkeypatch.setattr(SyncCheckpointStore, 'for_client', lambda _: checkpoints)

    class Client:
        def request(self, path, payload, **kwargs):
            if path == '/wechat/sync-tasks':
                assert [item['source_id'] for item in payload['items']] == ['selected']
                return dict(payload, id=2, items=[dict(id=3, source_id='selected')])
            if path.endswith('/batches'):
                return {'id': 1, 'message_ids': {'15': 15}}
            assert kwargs['method'] == 'PUT'
            return dict(id=2, item=dict(payload, id=3, source_id='selected'))

    row = dict(id=1, name='客户', account='acct', source_id='selected', kind='PRIVATE', can_manage=True)
    assert sync_reply(Client(), row, lambda: True, runner) == 1800000000
    assert checkpoints.selected('acct') == ['other']
    with pytest.raises(CollectorError, match='会话已切换'):
        sync_reply(Client(), row, lambda: False, runner)
    with pytest.raises(CollectorError, match='未调用 AI'):
        sync_reply(Client(), row, lambda: True, lambda _: {'messages': []})


def test_preview_reads_selected_session_without_upload():
    posted = []
    message = {'server_id': 15, 'chat_username': 'selected', 'create_time': 1800000000, 'sender_username': 'wxid_a', 'msg_type': 'text', 'content': '合成消息'}
    c = Collector(lambda args: {'messages': [message], 'skipped_shards': []}, posted.append)
    result = c.preview('acct', {'username': 'selected', 'display_name': '客户'}, '2026-12-01', until='2026-12-11T12:00:00+00:00')
    assert result == {'count': 1, 'first': 1800000000, 'last': 1800000000}
    assert posted == []


def test_preview_missing_shard_does_not_upload():
    posted = []
    c = Collector(lambda args: {'messages': [], 'skipped_shards': ['message_0.db']}, posted.append)
    with pytest.raises(CollectorError, match='分片'):
        c.preview('acct', {'username': 'selected'}, '2026-12-01')
    assert posted == []


def test_contact_directory_includes_unselected_contacts_without_current_session():
    from desktop.customers.wechat_collector.sync.session_directory import session_directory
    calls = []
    def runner(args):
        calls.append(args)
        offset = int(args[args.index('--offset') + 1])
        records = [{'username': 'chat', 'kind': 'person', 'display_name': '客户', 'labels': ['合作客户']},
                   {'username': 'other', 'kind': 'person', 'display_name': '其他联系人', 'labels': ['个人']},
                   {'username': 'system', 'kind': 'system', 'labels': []}]
        return records[offset:offset + 1]
    sessions, labels = session_directory('acct', [{'username': 'chat'}], runner, page_size=1)
    assert [s['username'] for s in sessions] == ['chat', 'other'] and sessions[1]['contact_only'] is True
    assert labels == {'chat': ['合作客户'], 'other': ['个人']}
    from desktop.customers.wechat_collector.reply.title_match import candidates
    rows = [dict(id=1, kind='PRIVATE', name='F | 客户'), dict(id=2, kind='PRIVATE', name='F｜客户'),
            dict(id=3, kind='GROUP', name='业务群'), dict(id=4, kind='PRIVATE', name='业务群')]
    assert candidates('F|客户', rows) == rows[:2]
    assert candidates('业务群（15）', rows) == [rows[2]]
    assert not candidates('客户', rows)
    from desktop.customers.wechat_collector.reply.window_dock import _foreground_wechat
    chat = dict(kCGWindowOwnerName='WeChat', kCGWindowLayer=0, kCGWindowName='业务群',
                kCGWindowSharingState=1, kCGWindowBounds=dict(X=1, Y=2, Width=480, Height=360))
    main = dict(chat, kCGWindowName='Weixin', kCGWindowBounds=dict(X=0, Y=0, Width=900, Height=700))
    assert _foreground_wechat([chat, main], None, title_only=True) == '业务群'
    assert not _foreground_wechat([dict(chat, kCGWindowSharingState=0)], None, title_only=True)
    # macOS 微信独立聊天可能没有可共享的像素，窗口列表仍可提供完整标题。
    root = dict(main, kCGWindowOwnerPID=42, kCGWindowNumber=100, kCGWindowSharingState=0)
    named = dict(chat, kCGWindowOwnerPID=42, kCGWindowNumber=101, kCGWindowSharingState=0)
    assert _foreground_wechat([named, root], None, title_only=True) == '业务群'
    assert _foreground_wechat([named, root], None) == [(1, 2, 480, 360)]
    assert not _foreground_wechat([named, root], require_main=True)
    assert not _foreground_wechat([named, root], ())
    assert not _foreground_wechat([named, dict(root, kCGWindowOwnerPID=43)], None, title_only=True)
    assert not _foreground_wechat([named, dict(root, kCGWindowNumber=101)], None, title_only=True)
    assert not _foreground_wechat([root, named], None, title_only=True)
    for name in ('', '业务群…', '业务...', '设置', 'WeixinStart Group Chat', 'Chat History'):
        assert not _foreground_wechat([dict(named, kCGWindowName=name), root], None, title_only=True)
    for tool in ('Settings', 'Search', 'Chat Files', '朋友圈', '通讯录', '收藏', '搜索', 'Weixin (Window)',
                 'WeixinStart Group Chat', 'Start Group Chat', '发起群聊'):
        assert not _foreground_wechat([dict(chat, kCGWindowName=tool)], None, title_only=True)
    assert _foreground_wechat([chat, main], {'业务群'}) == [(1, 2, 480, 360)]
    assert _foreground_wechat([chat, main], {'业务群'}, title_only=True) == '业务群'
    assert not _foreground_wechat([chat, main], require_main=True)
    assert _foreground_wechat([dict(main, kCGWindowSharingState=0)], require_main=True)
    assert _foreground_wechat([{k: v for k, v in main.items() if k != "kCGWindowSharingState"}], require_main=True)
    assert _foreground_wechat([dict(main, kCGWindowSharingState=1)], require_main=True)
    assert not _foreground_wechat([main, chat], {'业务群'}, title_only=True)
    unnamed = {k: v for k, v in main.items() if k != 'kCGWindowName'}
    assert _foreground_wechat([unnamed]) == [(0, 0, 900, 700)]
    settings = dict(unnamed, kCGWindowBounds=dict(X=438, Y=264, Width=640, Height=560))
    protected = dict(unnamed, kCGWindowSharingState=0, kCGWindowOwnerPID=42)
    assert not _foreground_wechat([settings])
    assert not _foreground_wechat([dict(settings, kCGWindowOwnerPID=42), protected])
    assert _foreground_wechat([protected, settings]) == [(0, 0, 900, 700)]
    preview = dict(protected, kCGWindowSharingState=1, kCGWindowBounds=dict(X=0, Y=0, Width=1200, Height=900))
    assert not _foreground_wechat([preview, protected])
    assert not _foreground_wechat([dict(settings, kCGWindowName='Settings')], {'Settings'})
    overlay = dict(unnamed, kCGWindowOwnerName='Control Center')
    assert _foreground_wechat([overlay, unnamed]) == [(0, 0, 900, 700)]
    assert not _foreground_wechat([overlay, dict(unnamed, kCGWindowOwnerName='Other'), main])
    assert not _foreground_wechat([dict(overlay, kCGWindowBounds=chat['kCGWindowBounds']), main])
    # 系统操作提示在其他窗口之前出现，不应打断当前会话的连续两帧检测。
    pointer = dict(unnamed, kCGWindowOwnerName='ChatGPT Computer Use',
                   kCGWindowBounds=dict(X=491, Y=495, Width=126, Height=126))
    assert _foreground_wechat([pointer, main]) == [(0, 0, 900, 700)]
    assert _foreground_wechat([pointer, pointer, chat, main], None, title_only=True) == '业务群'
    assert not _foreground_wechat([pointer, dict(unnamed, kCGWindowOwnerName='Other'), main])
    assert not _foreground_wechat([dict(pointer, kCGWindowOwnerName='Other'), main])
    assert not _foreground_wechat([dict(pointer, kCGWindowBounds=main['kCGWindowBounds']), main])
    assert not _foreground_wechat([pointer, protected], require_main=True)
    assert not _foreground_wechat([unnamed], {'业务群'}, title_only=True)
    assert not _foreground_wechat([dict(unnamed, kCGWindowOwnerName='Other')])
    assert not _foreground_wechat([dict(chat, kCGWindowSharingState=0)], {'业务群'})
    assert not _foreground_wechat([dict(chat, kCGWindowName='Photos and Videos')], {'Photos and Videos'})
    from desktop.customers.wechat_collector.reply.title_match import title_directory
    pages = {'0': rows[:2], '2': rows[2:]}
    class Directory:
        def get(self, url):
            return {'items': pages[url.split('offset=')[1]], 'total': 4}
    assert title_directory(Directory())['items'] == rows
    pages['2'] = rows[:2]
    incomplete = title_directory(Directory())
    assert len(incomplete['items']) < incomplete['total']
    assert len(calls) == 4 and all(args[args.index('--wxid') + 1] == 'acct' for args in calls)


def test_mac_wechat_header_joins_fragments_and_excludes_toolbar(monkeypatch):
    import json
    from unittest.mock import Mock
    from desktop.customers.wechat_collector.reply import title_reader

    def block(text, x, y=15, width=34):
        return dict(text=text, x=x, y=y, width=width, height=16, confidence=0.92)

    frame = dict(width=1000, blocks=[block('搜索', 245), block('小周', 422),
                                    block('QXM |', 365, width=48), block('工具', 805),
                                    block('折叠聊天', 360, y=37)])
    launch = Mock()
    proc = launch.return_value
    proc.stdout.readline.side_effect = lambda size: json.dumps(frame).encode() + b'\n'
    monkeypatch.setattr(title_reader.subprocess, 'Popen', launch)
    monkeypatch.setattr(title_reader, 'select', lambda *args: ([proc.stdout], [], []))
    monkeypatch.setattr(title_reader, 'screen_capture_allowed', lambda: False)
    reader = title_reader.TitleReader()
    text, notice = reader.read()
    assert text is None and '手动匹配' in notice
    launch.assert_not_called()

    monkeypatch.setattr(title_reader, 'screen_capture_allowed', lambda: True)
    assert reader.read() == ('QXM | 小周', 0.92)
    frame['blocks'] = [block('周', 365)]
    assert reader.read() == ('周', 0.92)
    frame['blocks'] = [block('小周…', 365), block('12:35', 520)]
    assert not reader.read()[0]
    frame['blocks'] = [block('客户', 365), block('另一个客户', 520)]
    assert not reader.read()[0]
    proc.stdout.readline.side_effect = [b'not_main', b'solid', b'no_text', b'blank', json.dumps(frame).encode()]
    for clue in ('聊天主窗', '纯色', '未识别出文字', '未读到', '完整'):
        text, notice = reader.read()
        assert text == '' and clue in notice
    proc.stdout.readline.side_effect = [json.dumps(dict(width=1000, blocks=[block('小周', 365)])).encode()]
    assert reader.read() == ('小周', 0.92)
    launch.assert_called_once()
    assert launch.call_args.args[0][-1] == '--auto'
    reader.close()
    proc.terminate.assert_called_once()
    assert reader.read()[0] is None

    for status in (b'permission', b'hidden', b'unavailable', b''):
        proc.stdout.readline.side_effect = [status]
        reader = title_reader.TitleReader()
        text, notice = reader.read()
        assert text is None and '手动匹配' in notice
        assert reader.read()[0] is None
    assert launch.call_count == 5
    assert all(call.args[0][-1] == '--auto' for call in launch.call_args_list)
    monkeypatch.setattr(title_reader, 'select', lambda *args: ([], [], []))
    reader = title_reader.TitleReader()
    text, notice = reader.read()
    assert text is None and '超时' in notice and '重试' in notice
    assert reader.read()[0] is None and launch.call_count == 6


@pytest.mark.parametrize('interruption', [b'hidden', BrokenPipeError(), b'invalid-frame'])
def test_wechat_title_retries_only_on_visible_main(monkeypatch, interruption):
    from unittest.mock import Mock
    from desktop.customers.wechat_collector.reply import title_reader

    launch = Mock()
    proc = launch.return_value
    proc.stdout.readline.side_effect = [interruption, b'blank']
    monkeypatch.setattr(title_reader.subprocess, 'Popen', launch)
    monkeypatch.setattr(title_reader, 'select', lambda *args: ([proc.stdout], [], []))
    monkeypatch.setattr(title_reader, 'screen_capture_allowed', lambda: True)
    monkeypatch.setattr(title_reader, 'main_window_visible', Mock(side_effect=[False, True]))
    clock = Mock(return_value=0)
    monkeypatch.setattr(title_reader, 'monotonic', clock)
    reader = title_reader.TitleReader()
    assert reader.read()[0] is None
    clock.return_value = 4
    assert reader.read()[0] is None and launch.call_count == 1
    clock.return_value = 8
    assert reader.read()[0] == '' and launch.call_count == 2
    reader.close()
    clock.return_value = 12
    assert reader.read()[0] is None and launch.call_count == 2


def _reply_window_for_title_test(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock
    from desktop.customers.wechat_collector.reply import reply_window

    monkeypatch.setattr(reply_window, 'sys', SimpleNamespace(platform='darwin'))
    w = object.__new__(reply_window.ReplyWindow)
    w.master = SimpleNamespace(sessions_account=None, web_controller=None)
    w.contacts, w.contacts_partial, w.contacts_until = {}, False, float('inf')
    for name in ('mode switch notice combo message_button empty sync_label details register card '
                 'customer_search link_existing '
                 'identity profile editor reply_timer reset_trades controls load_card refresh_titles').split():
        setattr(w, name, Mock())
    w.recognize = reply_window.tk.BooleanVar(reply_window.tk.Tcl(), True)
    w.title_reader = reply_window.TitleReader()
    w.title_epoch = w.generation = 0
    w.waiting_for_wechat = False
    w.selected = w.resume_draft = None
    w.toggle_titles()
    w.title_results = reply_window.Queue()
    w.body, w.after = Mock(), Mock()
    w.follow_hidden = False
    w.combo.current.return_value = 0
    return w


def test_reply_customer_search_without_chat_is_read_only_and_requires_explicit_choice(monkeypatch):
    """无会话也能按姓名或编号查询 ERP 客户，重名不默认选中，改词清空旧选择。"""
    from unittest.mock import Mock
    from urllib.parse import parse_qs, urlsplit
    from desktop.customers.wechat_collector.reply.reply_customer_search import CustomerSearch

    w = _reply_window_for_title_test(monkeypatch)
    w.client = Mock()
    w.client.get.return_value = {'items': [
        dict(id=i, display_name='甲 & 乙', customer_no=f'CUS00{i}') for i in (10, 20)]}
    w.run = lambda task, done: done(task())
    search = object.__new__(CustomerSearch)
    search.window = w
    for key in ('keyword', 'table', 'hint', 'confirm', 'open'):
        setattr(search, key, Mock())
    search.busy = False
    search.table.get_children.return_value = ()
    search.table.selection.return_value = ()
    search.keyword.get.return_value = '  '
    search.search()
    w.client.get.assert_not_called()
    for keyword in ('甲 & 乙', 'CUS0020'):
        search.keyword.get.return_value = f' {keyword} '
        search.search()
        parsed = urlsplit(w.client.get.call_args.args[0])
        assert parsed.path == '/wechat/customer-options' and parse_qs(parsed.query) == {'keyword': [keyword]}
        assert search.selected_id() is None
        search.table.selection.return_value = ('20',)
        assert search.selected_id() == 20
        assert search.confirm.configure.call_args.kwargs['state'] == 'disabled'
        search.changed()
        assert search.selected_id() is None
        search.table.selection.return_value = ()
    w.client.request.assert_not_called()


def test_reply_customer_link_confirms_unchanged_empty_binding_and_rejects_stale_chat(monkeypatch):
    """只允许给未关联会话绑定明确选择的客户，切窗、切账号或已有隐藏关联均不得写入。"""
    from unittest.mock import Mock
    from desktop.customers.wechat_collector.reply import reply_window
    from desktop.customers.wechat_collector.reply.window_dock import ChatWindow

    w = _reply_window_for_title_test(monkeypatch)
    w.master = Mock()
    w.client = w.master.client
    w.selected = dict(id=15, kind='PRIVATE', account='demo', source_id='wxid_test', can_manage=True, customer_ids=[])
    w.chat_window = ChatWindow(8, 9, '甲', False)
    current = Mock(return_value=w.chat_window)
    monkeypatch.setattr(reply_window, 'current_chat_window', current)
    w.switch.instate.return_value = False
    w.title_fallback = False
    w.run = Mock()
    w.customer_search.selected_id.return_value = 22
    w.show_card(dict(linked=True, items=[], can_register=False))
    w.save_customer()
    w.run.assert_not_called()
    w.show_card(dict(linked=False, items=[], can_register=False))
    w.save_customer(create=True)
    w.run.assert_not_called()
    w.save_customer()
    task, done = w.run.call_args.args
    w.generation += 1
    current.return_value = ChatWindow(8, 10, '甲', False)
    with pytest.raises(CollectorError, match='切换'):
        task()
    current.return_value = w.chat_window
    w.master.client = Mock()
    with pytest.raises(CollectorError, match='切换'):
        task()
    w.master.client = w.client
    w.client.request.assert_not_called()
    w.client.request.return_value = {'id': 15, 'customer_ids': [22]}
    done(task())
    w.client.request.assert_called_once_with('/wechat/conversations/15/customers',
        {'customer_ids': [22], 'expected_customer_ids': []}, method='PUT')
    assert w.selected['customer_ids'] == [22] and w.load_card.called
    w.save_customer()
    assert w.run.call_count == 1


def test_reply_customer_uid_is_from_private_source_and_suggestions_do_not_write(monkeypatch):
    """私信 UID 取自对方标识，重名、本人、群和隐藏客户不能错绑或误建档。"""
    from unittest.mock import Mock
    from desktop.customers.wechat_collector.reply.title_match import contact_uid, pasted_matches

    w = _reply_window_for_title_test(monkeypatch)
    w.client = Mock()
    w.run = Mock()
    w.title_fallback = False
    row = dict(id=91, account='wxid_self_ab12', name='微信同名', kind='PRIVATE',
               source_id='wxid_A123', can_manage=True, customer_ids=[])
    w.selected = row
    other = dict(row, id=92, source_id='wxid_B567', name='wxid_A123')
    assert contact_uid(row) == 'wxid_A123'
    from desktop.customers.wechat_collector.reply.title_match import resolve_chat
    local = dict(username=row['source_id'], display_name='新备注', is_group=False)
    cache = [(row['account'], [local])]
    assert resolve_chat('新备注', [row], cache).rows == [row]
    assert resolve_chat('新备注', [dict(row, account='other')], cache).rows == []
    assert resolve_chat('新备注', [dict(other, name='新备注')], cache).rows == []
    assert resolve_chat('新备注', [], cache).uid == row['source_id']
    assert resolve_chat('新备注', [row], cache + [('other', [local])]).ambiguous
    group = resolve_chat('新备注', [row], [('acct', [dict(local, is_group=True)])])
    assert group.group and group.uid is None
    from desktop.customers.wechat_collector.sync.session_directory import contact_index
    def runner(args):
        if args[0] == 'accounts':
            return [{'wxid': 'wxid_self'}, {'wxid': 'wxid_unavailable'}]
        assert args[:2] == ['contacts', 'list']
        if 'wxid_unavailable' in args:
            raise CollectorError('不可用')
        return [dict(local, kind='person', labels=['仅本机'])]
    index, partial = contact_index(runner)
    assert partial and len(index['新备注']) == 1
    local_match = resolve_chat('新备注', [], index['新备注'])
    assert local_match.account == 'wxid_self' and local_match.uid == row['source_id']
    for invalid in (dict(row, kind='GROUP'), dict(row, source_id='wxid_self'), dict(row, source_id='demo')):
        assert not contact_uid(invalid)
    assert pasted_matches(w.client, [other, row], ' wxid_A123 ') == ([row], True)
    assert pasted_matches(w.client, [other], 'wxid_A123') == ([], False)
    w.client.get.assert_not_called()
    w.match_message = Mock()
    w.message_button.winfo_ismapped.return_value = True
    w.paste_match(Mock(widget=w.customer_search.entry))
    w.match_message.assert_not_called()
    matched = dict(id=1, display_name='已改名', customer_no='CUS0001')
    card = dict(linked=False, items=[], uid_matches=[matched], can_register=True)
    w.show_card(card)
    label = w.card.configure.call_args.kwargs['text']
    assert '微信 UID' in label and 'wxid_A123' in label and '已改名' in label
    assert 'wxid_self' not in label and w.can_link and not w.can_register
    assert 'CUS0001' in w.link_existing.configure.call_args.kwargs['text']
    w.show_card(dict(card, uid_matches=[matched, dict(matched, id=2, customer_no='CUS0002')]))
    w.review_customer()
    assert w.customer_search.show_results.called and not w.run.called
    w.show_card(dict(card, linked=True))
    assert not w.can_link and not w.uid_matches and '已改名' not in w.card.configure.call_args.kwargs['text']
    w.client.request.assert_not_called()


@pytest.mark.parametrize('strict_two_frames', [True, False])
def test_mac_wechat_manual_picker_returns_to_auto_without_switching_customers(monkeypatch, strict_two_frames):
    """临时手选可直接退出；过期标题不能重选旧客户，草稿只跟随同一客户。"""
    from types import SimpleNamespace
    from unittest.mock import Mock
    from desktop.customers.wechat_collector.reply import reply_window

    w = _reply_window_for_title_test(monkeypatch)
    a = dict(id=1, name='甲客户', account='demo', can_manage=True, kind='PRIVATE')
    b = dict(a, id=2, name='乙客户')
    w.title_rows, w.complete = [a, b], True
    w.apply_title(None, '主窗不可读')
    assert w.recognize.get() and not w.manual_picker and not w.rows
    assert '主窗不可读' in w.empty.configure.call_args.kwargs['text']
    assert '自动匹配' in w.empty.configure.call_args.kwargs['text']
    w.switch_conversation()
    assert w.manual_picker and w.rows == [a, b]
    w.combo.current.return_value = 0
    w.select(None)
    w.editor.get.return_value = '甲客户的草稿'
    epoch = w.title_epoch
    w.switch_conversation()
    assert w.title_epoch > epoch and w.recognize.get() and not w.manual_picker
    assert not w.title_fallback and w.selected is None and not w.rows
    w.title_reader.strict_two_frames = strict_two_frames
    w.title_rows, w.complete = [a, b], True
    w.combo.current.return_value = 0
    w.apply_title('乙客户', 1)
    assert w.selected is None
    w.apply_title('乙客户', 1)
    assert w.selected == b
    w.editor.insert.assert_not_called()

    # 旧版连续两次识别到同名就显示，但低置信度不自动加载客户。
    w.apply_title('甲客户', .5)
    w.apply_title('甲客户', .5)
    assert w.selected is None
    if strict_two_frames:
        assert w.matched_title == '甲客户' and w.rows == [a]
    w.apply_title('甲客户', .5)
    assert w.selected == (None if strict_two_frames else a)
    if strict_two_frames:
        w.title_rows = [b] + [dict(a, id=i + 3) for i in range(500)]
        w.apply_title('乙客户', 1)
        w.apply_title('乙客户', 1)
        assert w.matched_title == '乙客户' and w.selected is None

    # 读线程中断后仍要重试。切回自动时不能被旧任务阻塞或被它选回甲客户。
    jobs = []
    monkeypatch.setattr(reply_window, 'Thread', lambda target, daemon: SimpleNamespace(start=lambda: jobs.append(target)))
    monkeypatch.setattr(reply_window, 'current_chat_window', lambda: SimpleNamespace(title=None))
    monkeypatch.setattr(reply_window.TitleReader, 'read', Mock(side_effect=[
        OSError(), ('甲客户', 1.0), ('乙客户', 1.0), ('乙客户', 1.0)]))
    w.retry_matching()
    w.scan_title()
    jobs.pop(0)()
    w.next_scan = 0
    w.scan_title()
    assert '重试' in w.last_title_error and len(jobs) == 1
    w.switch_conversation()
    w.switch_conversation()
    w.title_rows, w.complete = [a, b], True
    w.scan_title()
    assert len(jobs) == 2
    jobs.pop(0)()
    w.next_scan = 0
    w.scan_title()
    assert w.previous_title is None and len(jobs) == 1
    for _ in range(2):
        jobs.pop(0)()
        w.next_scan = 0
        w.scan_title()
    assert w.selected == b


def test_mac_detached_chat_switch_ignores_stale_ocr_and_ambiguous_titles(monkeypatch):
    """独立聊天切换不沿用旧窗口结果，同名须确认，未同步仍显示名称。"""
    from types import SimpleNamespace
    from unittest.mock import Mock
    from desktop.customers.wechat_collector.reply import reply_window
    from desktop.customers.wechat_collector.reply import window_dock

    w = _reply_window_for_title_test(monkeypatch)
    a = dict(id=1, name='甲客户', account='demo', can_manage=True, kind='PRIVATE')
    b = dict(a, id=2, name='乙客户')
    w.title_rows, w.complete = [a, b], True
    w.title_reader.strict_two_frames = True
    w.title_reader.read = Mock(return_value=('甲客户', 1.0))
    jobs = []
    monkeypatch.setattr(reply_window, 'Thread', lambda target, daemon: SimpleNamespace(start=lambda: jobs.append(target)))
    root = dict(kCGWindowOwnerName='WeChat', kCGWindowOwnerPID=42, kCGWindowLayer=0,
                kCGWindowName='Weixin', kCGWindowNumber=10, kCGWindowSharingState=0,
                kCGWindowBounds=dict(X=0, Y=0, Width=1041, Height=850))
    first = dict(root, kCGWindowName='甲客户', kCGWindowNumber=11)
    second = dict(root, kCGWindowName='乙客户', kCGWindowNumber=12)
    active = [root]
    monkeypatch.setattr(window_dock, '_mac_rows', lambda: active)
    monkeypatch.setattr(window_dock, 'sys', SimpleNamespace(platform='darwin'))

    def frame(*windows):
        active[:] = [*windows, root]
        w.next_scan = 0
        w.scan_title()

    # 主窗口 OCR 的第二帧到达前，已切换到另一个独立窗口。
    frame()
    jobs.pop()()
    frame()
    assert w.previous_title[0] == '甲客户'
    jobs.pop()()
    frame(second)
    assert w.selected is None and not w.load_card.called
    frame(second)
    assert w.selected == b
    frame(first, second)
    assert w.selected is None
    frame(first, second)
    assert w.selected == a and w.load_card.call_count == 2
    frame(dict(first, kCGWindowBounds=dict(X=20, Y=15, Width=750, Height=600)))
    assert w.selected == a and w.load_card.call_count == 2

    other = dict(first, kCGWindowName='甲 客户', kCGWindowNumber=13)
    frame(first, other)
    frame(first, other)
    assert not w.selected and w.rows == [a]
    assert '同名' in w.notice.configure.call_args.kwargs['text']
    w.switch_conversation()
    w.select(None)
    frame(first, other)
    assert w.selected == a
    frame(other, first)
    assert w.selected is None
    unknown = dict(first, kCGWindowName='未同步对象', kCGWindowNumber=14)
    frame(unknown)
    frame(unknown)
    assert w.matched_title == '未同步对象' and not w.selected
    assert w.title_reader.read.call_count == 2 and not jobs
    frame()
    assert not w.matched_title and not w.selected and len(jobs) == 1


def test_mac_wechat_message_match_is_exact_local_and_scoped():
    from desktop.customers.wechat_collector.reply import title_match

    rows = [dict(id=i, can_manage=i != 3, last_message_at=i) for i in range(1, 9)]
    line = '周五下午确认新订单的明细'
    calls = []
    class Client:
        def get(self, path):
            calls.append(path)
            assert line not in path
            content = line if path.startswith('/wechat/conversations/7/') else line + '和金额'
            return {'items': [{'kind': 'text', 'content': content}, {'kind': 'image', 'content': line}]}

    assert title_match.message_matches(Client(), rows, ' 好的 ') == [] and not calls
    assert title_match.message_matches(Client(), rows, line + '\n') == [rows[6]]
    assert [path.split('/')[3] for path in calls] == ['8', '7', '6', '5', '4']
    rows[6]['can_manage'] = False
    assert not title_match.message_matches(Client(), rows, line)
    assert not any('/3/' in path for path in calls)
    names = [dict(row, name=f'会话{row["id"]}', kind='PRIVATE') for row in rows]
    names[0]['name'] = '小周'
    names[1]['name'] = '小周业务合作沟通群'
    names[1]['kind'] = 'GROUP'
    names[2]['name'] = '无权维护的业务会话'
    calls.clear()
    assert title_match.pasted_matches(Client(), names, ' 小周 ') == (names[:1], True)
    assert title_match.pasted_matches(Client(), names, '小周业务合作沟通群（12）') == (names[1:2], True)
    assert title_match.pasted_matches(Client(), names, '无权维护的业务会话') == ([], False)
    names[4]['name'] = '小 周'
    assert title_match.pasted_matches(Client(), names, '小周') == ([names[0], names[4]], False)
    names[4]['can_manage'] = False
    assert title_match.pasted_matches(Client(), names, '小周') == (names[:1], False)
    assert title_match.pasted_matches(Client(), names, '小') == ([], False)
    assert not calls
    names[6]['can_manage'] = True
    assert title_match.pasted_matches(Client(), names, line) == (names[6:7], True)
    assert len(calls) == 5


def test_contact_labels_reject_malformed_results():
    from desktop.customers.wechat_collector.sync.session_directory import session_directory
    with pytest.raises(CollectorError, match='标签'):
        session_directory('acct', [{'username': 'chat'}], lambda args: [{'username': 'chat', 'labels': '合作'}])


@pytest.mark.parametrize('legacy_cap', [None, 500])
def test_contact_directory_reads_large_books_completely_with_bounded_calls(legacy_cap):
    from desktop.customers.wechat_collector.sync.session_directory import session_directory
    records = [{'username': f'wxid_{i}', 'kind': 'person', 'display_name': f'客户{i}', 'labels': ['业务']}
               for i in range(2501)]
    calls = []
    def runner(args):
        limit = int(args[args.index('--limit') + 1])
        offset = int(args[args.index('--offset') + 1])
        calls.append(offset)
        return records[offset:offset + min(limit, legacy_cap or limit)]
    sessions, labels = session_directory('acct', [], runner)
    assert len(sessions) == 2501 and labels['wxid_2500'] == ['业务']
    assert len(calls) <= (6 if legacy_cap else 2)


def test_sync_task_draft_survives_restart_and_replays_identical_result(tmp_path):
    from desktop.customers.wechat_collector.sync.sync_task_drafts import SyncTaskDraftStore
    path = tmp_path / 'sync-drafts.json'
    store = SyncTaskDraftStore(path, 'erp-user')
    items = [{'source_id': 'chat', 'name': '合成客户', 'kind': 'PRIVATE', 'requested_since': '2026-12-01', 'requested_until': '2026-12-11T12:00:00+00:00'}]
    with store.session() as draft:
        initial = draft.prepare('account', items)
        draft.mark_task(initial['key'], 77)
        result = {'expected_status': 'PENDING', 'status': 'COMPLETE', 'submitted_count': 2,
                  'first_message_at': 100, 'last_message_at': 200, 'error_code': None}
        draft.stage(initial['key'], 'chat', result)
    restarted = SyncTaskDraftStore(path, 'erp-user')
    with restarted.session() as draft:
        resumed = draft.prepare('account', [{**items[0], 'requested_until': '2026-12-12T12:00:00+00:00'}])
        assert resumed['key'] == initial['key'] and resumed['task_id'] == 77
        assert resumed['payload']['items'] == items and resumed['results']['chat'] == result
        with pytest.raises(CollectorError, match='范围'):
            draft.prepare('account', [{**items[0], 'source_id': 'other'}])
        draft.ack(initial['key'], 'chat', result)
        assert draft.current() is None
        next_task = draft.prepare('account', items)
        assert next_task['key'] != initial['key'] and next_task['payload']['device_id'] == initial['payload']['device_id']
    assert '合成消息正文' not in path.read_text('utf-8')


def test_sync_task_reporting_replays_after_response_lost(tmp_path):
    from desktop.customers.wechat_collector.sync.sync_task_drafts import SyncTaskDraftStore
    from desktop.customers.wechat_collector.sync.sync_task_reporting import ensure_task, report_item
    store = SyncTaskDraftStore(tmp_path / 'task.json', 'scope')
    items = [{'source_id': 'chat', 'name': '合成客户', 'kind': 'PRIVATE', 'requested_since': '2026-12-01', 'requested_until': '2026-12-11T12:00:00+00:00'}]
    result = {'expected_status': 'PENDING', 'status': 'COMPLETE', 'submitted_count': 2,
              'first_message_at': 100, 'last_message_at': 200, 'error_code': None}
    class Client:
        def __init__(self): self.calls = []; self.lost = True
        def request(self, path, payload, method='POST', extra_headers=None):
            self.calls.append((path, payload, method, extra_headers))
            if path == '/wechat/sync-tasks':
                return {'id': 77, 'account': payload['account'], 'device_id': payload['device_id'], 'items': [{'id': 91, 'source_id': 'chat'}]}
            if self.lost:
                self.lost = False
                raise CollectorError('网络中断')
            return {'id': 77, 'items': [{'id': 91, 'source_id': 'chat', **{k: v for k, v in payload.items() if k != 'expected_status'}}]}
    client = Client()
    with store.session() as draft:
        task = ensure_task(client, draft, 'account', items)
        with pytest.raises(CollectorError, match='网络中断'):
            report_item(client, draft, task, 'chat', result)
        assert draft.current()['results']['chat'] == result
    with SyncTaskDraftStore(store.path, 'scope').session() as draft:
        task = ensure_task(client, draft, 'account', items)
        report_item(client, draft, task, 'chat', draft.current()['results']['chat'])
        assert draft.current() is None
    create_calls = [call for call in client.calls if call[0] == '/wechat/sync-tasks']
    assert create_calls[0][3]['Idempotency-Key'] == create_calls[1][3]['Idempotency-Key']
    assert client.calls[-1][1] == result


def test_sync_coverage_does_not_treat_failed_read_as_empty_history():
    from desktop.customers.wechat_collector.sync.sync_task_workflow import _coverage
    assert _coverage(None, None, 'FAILED') == '消息时间未知'
    assert _coverage(None, None, 'COMPLETE') == '本次未读取到消息'


def test_application_preview_reports_each_session_without_sync(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    from desktop.customers.wechat_collector.sync.sync_checkpoint import SyncCheckpointStore
    store = SyncCheckpointStore(tmp_path / 'preview.db', 'scope')
    store.select('account', ['prior'])
    monkeypatch.setattr(app.SyncCheckpointStore, 'for_client', lambda _client: store)
    def read(args):
        chat = args[args.index('--chat') + 1]
        if chat == 'bad': return {'messages': [], 'skipped_shards': ['unavailable']}
        return {'messages': [{'server_id': '1', 'chat_username': chat, 'create_time': 1797000000,
                              'sender_username': 'customer', 'msg_type': 'text', 'content': '合成'}], 'skipped_shards': []}
    monkeypatch.setattr(app, 'run_wxkit', read)
    previews, statuses = [], []
    fake = SimpleNamespace(client=object(), account=SimpleNamespace(get=lambda: 'account'), since=SimpleNamespace(get=lambda: '2026-12-01'),
        incremental=SimpleNamespace(get=lambda: True), listbox=SimpleNamespace(curselection=lambda: (0, 1)),
        sessions=[{'username': 'good', 'display_name': '客户甲'}, {'username': 'bad', 'display_name': '客户乙'}],
        sessions_account='account', status=SimpleNamespace(set=statuses.append), events=SimpleNamespace(put=statuses.append), start=lambda action, done: done(action()), show_preview=previews.append)
    app.Application.preview(fake)
    assert '客户甲' in previews[0][0] and '可读取 1 条' in previews[0][0] and '北京时间' in previews[0][0]
    assert ('status', '正在预览 客户甲：复核 1 条', None) in statuses
    assert '客户乙：无法预览' in previews[0][1]
    assert store.selected('account') == ['prior']


def test_missing_shard_is_error_without_upload():
    posted = []
    c = Collector(lambda args: {'messages': [], 'skipped_shards': ['message_0.db']}, posted.append)
    with pytest.raises(CollectorError, match='分片'):
        c.sync('acct', {'username': 'g', 'display_name': '群', 'is_group': True}, '2026-12-01')
    assert posted == []


def test_missing_id_aborts_without_upload():
    posted = []
    c = Collector(lambda args: {'messages': [{'server_id': 0}], 'skipped_shards': []}, posted.append)
    with pytest.raises(CollectorError, match='标识'):
        c.sync('acct', {'username': 'g', 'display_name': '群', 'is_group': True}, '2026-12-01')
    assert posted == []


def test_server_requires_https_except_loopback():
    assert validate_server_url('https://erp.example.com/') == 'https://erp.example.com'
    assert validate_server_url('http://127.0.0.1:8123') == 'http://127.0.0.1:8123'
    with pytest.raises(CollectorError):
        validate_server_url('http://erp.example.com')


@pytest.mark.parametrize(('stderr', 'expected'), [
    ('检测到微信仍在运行：macOS 抓取密钥前请先完全退出微信后重试 secret-token', '完全退出微信'),
    ('Permission denied secret-token', '访问权限'),
    ('unsupported WeChat version secret-token', '版本'),
    ('unknown failure secret-token', '微信读取失败'),
])
def test_wxkit_known_failures_have_safe_actionable_messages(monkeypatch, stderr, expected):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import transport
    monkeypatch.setattr(transport.subprocess, 'run', lambda *args, **kwargs: SimpleNamespace(returncode=1, stderr=stderr, stdout=''))
    with pytest.raises(CollectorError) as failure:
        transport.run_wxkit(['keys', 'sync', '--json'])
    assert expected in str(failure.value)
    assert 'secret-token' not in str(failure.value)


@pytest.mark.parametrize('fail', [False, True])
def test_busy_work_locks_context_controls_until_finished(monkeypatch, fail):
    import queue
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    class Widget:
        def __init__(self): self.states = []
        def configure(self, **kwargs): self.states.append(kwargs['state'])
    class ImmediateThread:
        def __init__(self, target, **kwargs): self.target = target
        def start(self): self.target()
    monkeypatch.setattr(app.threading, 'Thread', ImmediateThread)
    button, account, date, selection, incremental = (Widget() for _ in range(5))
    errors, finished = [], []
    fake = SimpleNamespace(busy=False, web_controller=None, buttons=[button], account=account, since_entry=date,
                           listbox=selection, incremental_control=incremental,
                           status=SimpleNamespace(set=errors.append), events=queue.Queue(), after=lambda *args: None,
                           process_pending_launch=lambda: None)
    fake.set_busy = lambda busy: app.Application.set_busy(fake, busy)
    fake.drain = lambda: app.Application.drain(fake)
    def action():
        if fail: raise CollectorError('同步失败')
        return 'ok'
    app.Application.start(fake, action, finished.append)
    assert all(widget.states[-1] == 'disabled' for widget in (button, account, date, selection, incremental))
    fake.drain()
    assert account.states[-1] == 'readonly'
    assert all(widget.states[-1] == 'normal' for widget in (button, date, selection, incremental))
    assert errors == (['同步失败'] if fail else [])
    assert finished == ([] if fail else ['ok'])


def test_system_message_with_no_sender_keeps_system_identity():
    out = []
    c = Collector(lambda args: {'messages': [{'server_id': 7, 'chat_username': 'g', 'create_time': 1800000000, 'sender_username': None, 'msg_type': 'system', 'content': '系统提示'}], 'skipped_shards': []}, lambda body: (out.append(body) or {'id': 1, 'message_ids': {'7': 7}}))
    assert c.sync('acct', {'username': 'g', 'display_name': '群', 'is_group': True}, '2026-12-01') == 1
    assert out[0]['messages'][0]['sender'] == 'SYSTEM'


def test_voice_extraction_keeps_chat_and_message_identity(tmp_path):
    import sqlite3
    import wave
    import io
    from desktop.customers.wechat_collector.media.voice import voice_wav
    def runner(args):
        if args[:2] == ['messages', 'attachments']:
            return {'attachment': {'status': 'stored_in_database', 'database_payload': {'database': 'message/media_0.db'}}}
        if args[:2] == ['db', 'decrypt']:
            conn = sqlite3.connect(args[args.index('--out') + 1])
            conn.executescript('CREATE TABLE Name2Id(user_name TEXT); CREATE TABLE VoiceInfo(chat_name_id INTEGER, svr_id INTEGER, voice_data BLOB);')
            conn.execute('INSERT INTO Name2Id(rowid,user_name) VALUES (1,?)', ('selected',))
            conn.execute('INSERT INTO VoiceInfo VALUES (1,?,?)', (7,b"voice"));conn.commit();conn.close();return []
        raise AssertionError(args)
    def decoder(input_path, output_path):
        assert input_path.read_bytes() == b'voice'
        output_path.write_bytes(b'\x01\x00' * 240)
    result = voice_wav('acct', 'selected', '7', runner, decoder)
    with wave.open(io.BytesIO(result)) as w:
        assert w.getframerate() == 24000 and w.getnframes() == 240


def test_voice_upload_uses_erp_message_id():
    sent = []
    def read(args):
        return {'messages': [{'server_id': 7, 'chat_username': 'group', 'create_time': 1800000000, 'sender_username': 'person', 'msg_type': 'voice', 'content': '[语音]'}], 'skipped_shards': []}
    c = Collector(read, lambda body: {'id': 3, 'message_ids': {'7': 123}}, voice_handler=lambda account, chat, source, target: sent.append((account, chat, source, target)))
    assert c.sync('acct', {'username': 'group', 'display_name': '群', 'is_group': True}, '2026-12-01') == 1
    assert sent == [('acct', 'group', '7', 123)]


def test_image_export_rejects_ambiguous_and_path_traversal():
    from desktop.customers.wechat_collector.media.attachments import image_bytes
    for attachment in [
        {'status': 'candidate', 'files': [{'role': 'original', 'relative_path': 'a.dat'}]},
        {'status': 'located', 'files': [{'role': 'original', 'relative_path': '../outside'}]},
    ]:
        with pytest.raises(CollectorError):
            image_bytes('acct', 'chat', '9', lambda args: {'attachment': attachment})


def test_image_export_explains_missing_resource_record():
    from desktop.customers.wechat_collector.media.attachments import image_original
    with pytest.raises(CollectorError, match='资源索引.*未获取'):
        image_original('acct', 'chat', '9', lambda args: {'attachment': {'status': 'missing', 'reason': 'resource_record', 'files': []}})


def test_image_resource_database_reuses_local_key_once_and_retries():
    from pathlib import Path
    from desktop.customers.wechat_collector.media.attachments import image_original
    calls = []
    def runner(args):
        calls.append(args)
        if args[:2] == ['keys', 'sync']:
            assert '--reuse-local' in args and args[args.index('--wxid') + 1] == 'acct'
            assert args[args.index('--db') + 1] == 'message/message_resource.db'
            return [{'pending': 0, 'timed_out': False}]
        if '--out' in args:
            Path(args[args.index('--out') + 1]).write_bytes(b'original')
            return {}
        if len(calls) == 1:
            return {'attachment': {'status': 'unavailable', 'reason': 'resource_database', 'files': []}}
        return {'attachment': {'status': 'located', 'files': [{'role': 'original', 'relative_path': 'msg/picture.dat'}]}}
    assert image_original('acct', 'chat', '9', runner) == ('picture.dat', b'original')
    assert [call[:2] for call in calls] == [['messages', 'attachments'], ['keys', 'sync'], ['messages', 'attachments'], ['messages', 'attachments']]


def test_image_resource_database_still_unavailable_is_reported():
    from desktop.customers.wechat_collector.media.attachments import image_original
    calls = []
    def runner(args):
        calls.append(args)
        if args[:2] == ['keys', 'sync']:
            raise CollectorError('无法复用密钥')
        return {'attachment': {'status': 'unavailable', 'reason': 'resource_database', 'files': []}}
    with pytest.raises(CollectorError, match='图片资源数据库') as error:
        image_original('acct', 'chat', '9', runner)
    assert error.value.code == 'resource_database'
    assert len(calls) == 2


def test_image_resource_database_retries_changing_snapshot_without_guessing(monkeypatch):
    from pathlib import Path
    from desktop.customers.wechat_collector.media import attachments
    monkeypatch.setattr(attachments.time, 'sleep', lambda _seconds: None)
    count = 0
    def runner(args):
        nonlocal count
        if args[:2] == ['keys', 'sync']:
            return [{'pending': 0, 'timed_out': False}]
        if '--out' in args:
            Path(args[args.index('--out') + 1]).write_bytes(b'image')
            return {}
        count += 1
        if count < 4:
            return {'attachment': {'status': 'unavailable', 'reason': 'resource_database', 'files': []}}
        return {'attachment': {'status': 'located', 'files': [{'role': 'original', 'relative_path': 'msg/picture.dat'}]}}
    assert attachments.image_original('acct', 'chat', '9', runner) == ('picture.dat', b'image')
    assert count == 4


def test_media_database_failure_is_preserved_for_retry(tmp_path):
    from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope')
    def missing(*_args):
        raise CollectorError('图片资源数据库不可读取', code='resource_database')
    collector = Collector(lambda _args: {'messages': [{'server_id': 7, 'chat_username': 'chat', 'create_time': 1800000000,
        'sender_username': 'sender', 'msg_type': 'image', 'content': '[图片]'}], 'skipped_shards': []},
        lambda _payload: {'id': 3, 'message_ids': {'7': 4}}, image_handler=missing, attachment_ledger=ledger)
    with pytest.raises(CollectorError):
        collector.sync('account', {'username': 'chat'}, '2026-12-01')
    assert ledger.list_entries()[0]['error_code'] == 'resource_database'


def test_attachment_failure_ledger_survives_restart_and_resolves_on_retry(tmp_path):
    from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
    db = tmp_path / 'ledger.sqlite3'
    ledger = AttachmentLedger(db, 'scope-a')
    message = {'server_id': 7, 'chat_username': 'chat', 'create_time': 1800000000, 'sender_username': 'person', 'msg_type': 'image', 'content': '私人聊天正文'}
    def broken(*args): raise CollectorError('不能保存本异常中的敏感内容')
    client = Collector(lambda args: {'messages': [message], 'skipped_shards': []}, lambda body: {'id': 3, 'message_ids': {'7': 44}}, image_handler=broken, attachment_ledger=ledger)
    with pytest.raises(CollectorError): client.sync('account', {'username': 'chat'}, '2026-12-01')
    entry = AttachmentLedger(db, 'scope-a').list_entries()[0]
    assert (entry['source_id'], entry['target_id'], entry['status'], entry['error_code']) == ('7', 44, 'FAILED', 'handler_failed')
    assert not AttachmentLedger(db, 'scope-b').list_entries()
    raw = db.read_bytes()
    assert '私人聊天正文'.encode() not in raw and '不能保存本异常中的敏感内容'.encode() not in raw
    client.image_handler = lambda *args: None
    assert client.retry_attachment(entry) is True
    assert AttachmentLedger(db, 'scope-a').list_entries()[0]['status'] == 'RESOLVED'


def test_sync_analyzes_imported_text_even_if_image_is_missing(tmp_path, monkeypatch):
    from contextlib import nullcontext
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
    from desktop.customers.wechat_collector.sync.sync_checkpoint import SyncCheckpointStore

    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope-a')
    messages = [
        {'server_id': 6, 'chat_username': 'chat', 'create_time': 1800000000, 'sender_username': 'p', 'msg_type': 'text', 'content': '有合作意向'},
        {'server_id': 7, 'chat_username': 'chat', 'create_time': 1800000001, 'sender_username': 'p', 'msg_type': 'image', 'content': '[图片]'},
    ]
    posted, analyzed = [], []
    class Client:
        def get(self, path): return {'voice_enabled': False, 'image_enabled': True}
        def request(self, path, payload, method='POST', extra_headers=None):
            if path.endswith('/batches'):
                return self.upload(payload)
            if method == 'POST':
                self.task = {'id': 1, 'account': payload['account'], 'device_id': payload['device_id'], 'items': [{'id': i + 1, 'source_id': item['source_id']} for i, item in enumerate(payload['items'])]}
            else:
                self.task['items'][0].update({k: v for k, v in payload.items() if k != 'expected_status'})
            return self.task
        def upload(self, body):
            posted.append(body)
            return {'id': 44, 'message_ids': {'6': 61, '7': 71}}
    client = Client()
    def reader(args): return {'messages': messages, 'skipped_shards': []}
    def missing(*args): raise CollectorError('图片资源缺失', code='resource_missing')
    collector = Collector(reader, client.upload, image_handler=missing, attachment_ledger=ledger)
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
        def set(self, value): self.value = value
    fake = SimpleNamespace(client=client, account=Var('acct'), since=Var('2026-12-01'), incremental=Var(True),
                           sessions=[{'username': 'chat', 'display_name': '客户'}], sessions_account='acct',
                           listbox=SimpleNamespace(curselection=lambda: [0]), status=Var(''),
                           make_collector=lambda *args: collector, events=SimpleNamespace(put=lambda value: None))
    fake.start = lambda action, done: done(action())
    monkeypatch.setattr(app, 'run_wxkit', lambda args: [])
    monkeypatch.setattr(app, 'VoiceCache', lambda runner: nullcontext(None))
    monkeypatch.setattr(app.AttachmentLedger, 'for_client', lambda client: ledger)
    monkeypatch.setattr(app.SyncCheckpointStore, 'for_client', lambda client: SyncCheckpointStore(tmp_path / 'sync.sqlite3', 'scope-a'))
    monkeypatch.setattr(app.DraftStore, 'for_client', lambda client: None)
    monkeypatch.setattr(app.SyncTaskDraftStore, 'for_client', lambda client: app.SyncTaskDraftStore(tmp_path / 'task.json', 'scope-a'))
    monkeypatch.setattr(app, 'run_batch_analysis', lambda client, ids, **kwargs: analyzed.extend(ids))

    app.Application.sync(fake)

    assert posted[0]['messages'][0]['content'] == '有合作意向'
    assert analyzed == [44]
    assert ledger.list_entries()[0]['status'] == 'FAILED'
    assert '2 条消息' in fake.status.value and '附件未完成' in fake.status.value


def test_auto_analysis_up_to_date_skips_process_and_clears_idempotency_draft(tmp_path):
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    store = DraftStore(tmp_path / 'drafts.json', 'scope')
    keys = []
    class Client:
        def get(self, path): return {'auto_enabled': True}
        def request(self, path, payload, extra_headers=None):
            assert path == '/wechat/batch-analyses'
            keys.append(extra_headers['Idempotency-Key'])
            return {'id': None, 'status': 'UP_TO_DATE', 'items': []}
    client = Client()
    assert run_batch_analysis(client, [1], draft_store=store)['status'] == 'UP_TO_DATE'
    assert store.existing([1]) is None
    assert run_batch_analysis(client, [1], draft_store=store)['status'] == 'UP_TO_DATE'
    assert len(keys) == 2 and keys[0] != keys[1]


def test_invalid_noop_response_keeps_draft_for_safe_recovery(tmp_path):
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    store = DraftStore(tmp_path / 'drafts.json', 'scope')
    class Client:
        def get(self, path): return {'auto_enabled': True}
        def request(self, path, payload, extra_headers=None): return {'id': None, 'status': 'UP_TO_DATE', 'items': [{'conversation_id': 2}]}
    with pytest.raises(CollectorError, match='无法确认'):
        run_batch_analysis(Client(), [1], draft_store=store)
    assert store.existing([1]) is not None


def test_manual_resume_stale_only_clears_its_draft_without_reprocessing(tmp_path):
    from desktop.customers.wechat_collector.analysis import resume_batch_analysis
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    store = DraftStore(tmp_path / 'drafts.json', 'scope')
    key = store.prepare([1]); store.mark_task([1], key, 17)
    other = store.prepare([2]); store.mark_task([2], other, 18)
    class Client:
        def get(self, path): return {'id': 17, 'status': 'PARTIAL', 'items': [{'conversation_id': 1, 'status': 'STALE'}]}
        def request(self, *args, **kwargs): raise AssertionError('STALE 不应自动重新调用模型')
    result = resume_batch_analysis(Client(), 17, draft_store=store)
    assert result['items'][0]['status'] == 'STALE'
    assert store.existing([1]) is None and store.existing([2]) == other


def test_failed_items_keep_draft_if_manual_recovery_interrupts(tmp_path):
    from desktop.customers.wechat_collector.analysis import resume_batch_analysis
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    store = DraftStore(tmp_path / 'drafts.json', 'scope')
    key = store.prepare([1, 2]); store.mark_task([1, 2], key, 17)
    class Client:
        def get(self, path): return {'id': 17, 'status': 'PARTIAL', 'items': [{'conversation_id': 1, 'status': 'STALE'}, {'conversation_id': 2, 'status': 'FAILED'}]}
        def request(self, *args, **kwargs): raise CollectorError('网络失败')
    with pytest.raises(CollectorError): resume_batch_analysis(Client(), 17, draft_store=store)
    assert store.existing([1, 2]) == key


@pytest.mark.parametrize(('result', 'expected'), [
    ({'id': None, 'status': 'UP_TO_DATE', 'items': []}, '内容无变化，未调用模型'),
    ({'id': 17, 'status': 'PARTIAL', 'items': [{'status': 'STALE'}]}, '内容已变化，下次同步将重新检查'),
    ({'id': 17, 'status': 'PARTIAL', 'items': [{'status': 'STALE'}, {'status': 'FAILED'}]}, '有失败项，请先恢复'),
])
def test_sync_status_explains_noop_or_stale_result(monkeypatch, result, expected):
    from contextlib import nullcontext
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
        def set(self, value): self.value = value
    class Client:
        def get(self, path): return {'voice_enabled': False, 'image_enabled': False}
    fake = SimpleNamespace(client=Client(), account=Var('wx'), since=Var('2026-12-01'), incremental=Var(True),
                           sessions=[{'username': 'chat'}], sessions_account='wx',
                           listbox=SimpleNamespace(curselection=lambda: [0]), status=Var(''),
                           events=SimpleNamespace(put=lambda value: None))
    fake.start = lambda action, done: done(action())
    fake.make_collector = lambda *args: SimpleNamespace(conversation_id=1, sync=lambda *a, **k: 1)
    store = SimpleNamespace(select=lambda *a: None, plan=lambda *a: SimpleNamespace(since='2026-12-01', until='2026-12-02T00:00:00+00:00'), finish=lambda *a: True)
    monkeypatch.setattr(app.SyncCheckpointStore, 'for_client', lambda client: store)
    monkeypatch.setattr(app.AttachmentLedger, 'for_client', lambda client: None)
    monkeypatch.setattr(app.DraftStore, 'for_client', lambda client: None)
    monkeypatch.setattr(app.SyncTaskDraftStore, 'for_client', lambda client: None)
    monkeypatch.setattr(app, 'sync_selected', lambda *args, **kwargs: {'conversation_ids': [1], 'count': 1, 'details': [], 'errors': []})
    monkeypatch.setattr(app, 'run_wxkit', lambda args: [])
    monkeypatch.setattr(app, 'VoiceCache', lambda runner: nullcontext(None))
    monkeypatch.setattr(app, 'run_batch_analysis', lambda *args, **kwargs: result)
    app.Application.sync(fake)
    assert expected in fake.status.value


def test_auto_analysis_conflict_points_to_recovery_without_exposing_server_body(monkeypatch, tmp_path):
    import io
    from urllib.error import HTTPError
    from desktop.customers.wechat_collector import transport
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    body = b'{"code":"WECHAT_ANALYSIS_IN_PROGRESS","message":"secret-token","details":{"task_id":5}}'
    def fail(*args, **kwargs):
        raise HTTPError('http://127.0.0.1', 409, 'Conflict', {}, io.BytesIO(body))
    monkeypatch.setattr(transport, 'urlopen', fail)
    client = transport.ErpClient('http://127.0.0.1')
    client.get = lambda path: {'auto_enabled': True}
    store = DraftStore(tmp_path / 'drafts.json', 'scope')
    with pytest.raises(CollectorError) as error:
        run_batch_analysis(client, [1], draft_store=store)
    assert '恢复未完成分析' in str(error.value)
    assert error.value.code == 'analysis_in_progress'
    assert 'secret-token' not in str(error.value)
    assert store.existing([1]) is None


def test_attachment_failure_missing_mapping_cannot_retry_directly(tmp_path):
    from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope')
    msg = {'server_id': 7, 'chat_username': 'chat', 'create_time': 1800000000, 'sender_username': 'p', 'msg_type': 'image', 'content': ''}
    uploaded = []
    c = Collector(lambda args: {'messages': [msg], 'skipped_shards': []}, lambda body: {}, image_handler=lambda *args: uploaded.append(args), attachment_ledger=ledger)
    with pytest.raises(CollectorError): c.sync('acct', {'username': 'chat'}, '2026-12-01')
    assert ledger.list_entries() == [] and uploaded == []
    c.post = lambda body: {'id': 3, 'message_ids': {'7': 55}}
    assert c.sync('acct', {'username': 'chat'}, '2026-12-01') == 1
    assert uploaded == [('acct', 'chat', '7', 55)]


def test_attachment_failure_records_resource_missing_category(tmp_path):
    from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
    from desktop.customers.wechat_collector.media.attachments import image_original
    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope')
    msg = {'server_id': 7, 'chat_username': 'chat', 'create_time': 1800000000, 'sender_username': 'p', 'msg_type': 'image', 'content': ''}
    def handler(account, chat, source, target):
        image_original(account, chat, source, lambda args: {'attachment': {'status': 'missing', 'reason': 'resource_record', 'files': []}})
    c = Collector(lambda args: {'messages': [msg], 'skipped_shards': []}, lambda body: {'id': 3, 'message_ids': {'7': 4}}, image_handler=handler, attachment_ledger=ledger)
    with pytest.raises(CollectorError): c.sync('acct', {'username': 'chat'}, '2026-12-01')
    assert ledger.list_entries()[0]['error_code'] == 'resource_missing'


def test_file_and_video_sync_only_message_metadata():
    messages = [{'server_id': i, 'chat_username': 'chat', 'create_time': 1800000000,
                 'sender_username': 'person', 'msg_type': kind, 'content': '[附件]'}
                for i, kind in ((7, 'file'), (8, 'video'))]
    sent = []
    def runner(args):
        assert args[:2] == ['messages', 'list']
        return {'messages': messages, 'skipped_shards': []}
    def post(payload):
        sent.extend(payload['messages'])
        return {'id': 3, 'message_ids': {'7': 4, '8': 5}}
    assert Collector(runner, post).sync('acct', {'username': 'chat'}, '2026-12-01') == 2
    assert [row['kind'] for row in sent] == ['file', 'video']


def test_retry_does_not_resolve_when_recognition_settings_unavailable(tmp_path, monkeypatch):
    from desktop.customers.wechat_collector.app import Application
    from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
    from desktop.customers.wechat_collector.media import media_collector
    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope')
    ledger.failed('acct', 'chat', '7', 'image', 4, 'handler_failed')
    monkeypatch.setattr(media_collector, 'image_original', lambda *args: ('image.dat', b'encrypted'))
    class Client:
        def upload(self, body): pass
        def upload_attachment(self, target, filename, data): pass
    c = Application.make_collector(None, Client(), None, None, ledger)
    with pytest.raises(CollectorError): c.retry_attachment(ledger.list_entries()[0])
    assert ledger.list_entries()[0]['status'] == 'FAILED'


def test_retry_skips_completed_image_recognition(tmp_path, monkeypatch):
    from desktop.customers.wechat_collector.app import Application
    from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
    from desktop.customers.wechat_collector.media import media_collector
    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope')
    ledger.failed('acct', 'chat', '7', 'image', 4, 'handler_failed')
    monkeypatch.setattr(media_collector, 'image_original', lambda *args: ('image.png', b'\x89PNG\r\n\x1a\n'))
    class Client:
        def upload(self, body): pass
        def upload_attachment(self, *args): pass
        def upload_image(self, *args): pass
        def get(self, path): return {'image': {'status': 'COMPLETE'}}
        def request(self, *args): raise AssertionError('已完成识别不得重新计费')
    c = Application.make_collector(None, Client(), None, {'image_enabled': True}, ledger)
    assert c.retry_attachment(ledger.list_entries()[0])
    assert ledger.list_entries()[0]['status'] == 'RESOLVED'


@pytest.mark.parametrize('enabled', [False, True])
def test_v2_image_is_decoded_for_erp_and_ai_only_runs_when_enabled(monkeypatch, enabled):
    from desktop.customers.wechat_collector import app
    from desktop.customers.wechat_collector.media import media_collector
    calls = []
    monkeypatch.setattr(media_collector, 'image_original', lambda *args: ('image.dat', b'encrypted'))
    monkeypatch.setattr(media_collector, 'decode_image', lambda data, account: calls.append(('decode', account)) or b'\xff\xd8\xffdecoded')
    class Client:
        def upload(self, body): pass
        def upload_attachment(self, target, filename, data): calls.append(('original', data))
        def upload_image(self, target, data): calls.append(('image', data))
        def get(self, path): return {'image': {'status': 'PENDING'}}
        def request(self, path, payload): calls.append(('recognize', path))
    collector = app.Application.make_collector(None, Client(), None, {'image_enabled': enabled}, None)
    collector.image_handler('acct', 'chat', '7', 4)
    assert calls[:2] == [('decode', 'acct'), ('image', b'\xff\xd8\xffdecoded')]
    assert not any(item[0] == 'original' for item in calls)
    assert any(item[0] == 'recognize' for item in calls) is enabled


def test_retry_rejects_unknown_recognition_status(tmp_path, monkeypatch):
    from desktop.customers.wechat_collector.app import Application
    from desktop.customers.wechat_collector.media.attachment_ledger import AttachmentLedger
    from desktop.customers.wechat_collector.media import media_collector
    ledger = AttachmentLedger(tmp_path / 'ledger.sqlite3', 'scope')
    ledger.failed('acct', 'chat', '7', 'image', 4, 'handler_failed')
    monkeypatch.setattr(media_collector, 'image_original', lambda *args: ('image.png', b'\x89PNG\r\n\x1a\n'))
    class Client:
        def upload(self, body): pass
        def upload_attachment(self, *args): pass
        def upload_image(self, *args): pass
        def get(self, path): return {'image': {'status': 'UNKNOWN'}}
        def request(self, *args): raise AssertionError('未知状态不得调用识别')
    c = Application.make_collector(None, Client(), None, {'image_enabled': True}, ledger)
    with pytest.raises(CollectorError, match='状态未知'): c.retry_attachment(ledger.list_entries()[0])
    assert ledger.list_entries()[0]['status'] == 'FAILED'


def test_image_export_requires_supported_magic():
    from desktop.customers.wechat_collector.media.attachments import image_bytes
    def runner(args):
        if '--out' not in args:
            return {'attachment': {'status': 'located', 'files': [{'role': 'original', 'relative_path': 'msg/a.dat'}]}}
        from pathlib import Path
        Path(args[args.index('--out') + 1]).write_bytes(b'not an image')
        return {}
    with pytest.raises(CollectorError, match='图片'):
        image_bytes('acct', 'chat', '9', runner)


def test_candidate_file_requires_explicit_confirmation():
    from desktop.customers.wechat_collector.media.attachments import attachment_bytes
    def runner(args):
        if '--out' not in args:
            return {'attachment': {'status': 'candidate', 'files': [{'role': 'original', 'relative_path': 'msg/file/2026-12/test.txt'}]}}
        from pathlib import Path
        Path(args[args.index('--out') + 1]).write_bytes(b'data')
        return {}
    with pytest.raises(CollectorError, match='确认'):
        attachment_bytes('acct', 'chat', '9', runner)
    name, data = attachment_bytes('acct', 'chat', '9', runner, confirm=lambda name: name == 'test.txt')
    assert (name, data) == ('test.txt', b'data')


def test_changed_snapshot_aborts_before_upload():
    calls = []
    def reader(args):
        calls.append(1)
        return {'messages': [{'server_id': 1 if len(calls) == 1 else 2, 'chat_username': 'chat', 'create_time': 1800000000, 'sender_username': 'p', 'msg_type': 'text', 'content': 'x'}], 'skipped_shards': []}
    posted = []
    with pytest.raises(CollectorError, match='变化'):
        Collector(reader, posted.append).sync('acct', {'username': 'chat', 'display_name': '客户', 'is_group': False}, '2026-12-01')
    assert posted == []


def test_voice_preserves_original_bytes():
    import sqlite3
    from desktop.customers.wechat_collector.media.voice import voice_media
    def runner(args):
        if args[:2] == ['messages', 'attachments']:
            return {'attachment': {'status': 'stored_in_database', 'database_payload': {'database': 'message/media_0.db'}}}
        conn = sqlite3.connect(args[args.index('--out') + 1])
        conn.executescript('CREATE TABLE Name2Id(user_name TEXT); CREATE TABLE VoiceInfo(chat_name_id INTEGER, svr_id INTEGER, voice_data BLOB);')
        conn.execute('INSERT INTO Name2Id(rowid,user_name) VALUES (1,?)', ('selected',))
        conn.execute('INSERT INTO VoiceInfo VALUES (1,?,?)', (7,b'original-silk'));conn.commit();conn.close();return []
    def decoder(input_path, output_path): output_path.write_bytes(b'\x01\x00' * 100)
    original, wav = voice_media('acct', 'selected', '7', runner, decoder)
    assert original == b'original-silk' and wav.startswith(b'RIFF')


def test_original_voice_can_be_saved_without_decoder():
    import sqlite3
    from desktop.customers.wechat_collector.media.voice import voice_original
    def runner(args):
        if args[:2] == ['messages', 'attachments']:
            return {'attachment': {'status': 'stored_in_database', 'database_payload': {'database': 'message/media_0.db'}}}
        conn = sqlite3.connect(args[args.index('--out') + 1]); conn.executescript('CREATE TABLE Name2Id(user_name TEXT); CREATE TABLE VoiceInfo(chat_name_id INTEGER, svr_id INTEGER, voice_data BLOB);')
        conn.execute('INSERT INTO Name2Id(rowid,user_name) VALUES (1,?)', ('chat',)); conn.execute('INSERT INTO VoiceInfo VALUES (1,?,?)', (7,b'raw')); conn.commit();conn.close(); return []
    assert voice_original('acct', 'chat', '7', runner) == b'raw'


def test_encrypted_original_image_can_be_retained():
    from desktop.customers.wechat_collector.media.attachments import image_original
    def runner(args):
        if '--out' not in args:
            return {'attachment': {'status': 'located', 'files': [{'role': 'original', 'relative_path': 'msg/abc.dat'}]}}
        from pathlib import Path
        Path(args[args.index('--out') + 1]).write_bytes(b'encrypted-data')
        return {}
    filename, data = image_original('acct', 'chat', '9', runner)
    assert filename == 'abc.dat' and data == b'encrypted-data'


def test_voice_cache_reuses_snapshot_for_multiple_messages():
    import sqlite3
    from desktop.customers.wechat_collector.media.voice import VoiceCache
    decrypts=[]
    def runner(args):
        if args[:2] == ['messages', 'attachments']:
            return {'attachment': {'status': 'stored_in_database', 'database_payload': {'database': 'message/media_0.db'}}}
        decrypts.append(1)
        conn=sqlite3.connect(args[args.index('--out')+1]);conn.executescript('CREATE TABLE Name2Id(user_name TEXT); CREATE TABLE VoiceInfo(chat_name_id INTEGER, svr_id INTEGER, voice_data BLOB);')
        conn.execute('INSERT INTO Name2Id(rowid,user_name) VALUES (1,?)', ('chat',))
        conn.executemany('INSERT INTO VoiceInfo VALUES (1,?,?)', [(7,b'a'),(8,b'b')]);conn.commit();conn.close();return []
    with VoiceCache(runner) as cache:
        assert cache.original('acct','chat','7') == b'a'
        assert cache.original('acct','chat','8') == b'b'
    assert len(decrypts) == 1


def test_collector_records_server_conversation_id():
    c = Collector(lambda args: {'messages': [], 'skipped_shards': []}, lambda body: {'id': 42, 'message_ids': {}})
    assert c.sync('acct', {'username': 'c', 'display_name': '客户', 'is_group': False}, '2026-12-01') == 0
    assert c.conversation_id == 42


def test_batch_analysis_runs_to_terminal_and_reports_partial():
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    calls=[]
    class Client:
        def get(self, path): return {'auto_enabled': True}
        def request(self, path, payload, extra_headers=None):
            calls.append((path, payload))
            if path.endswith('batch-analyses'): return {'id': 9, 'status': 'PENDING'}
            return {'id': 9, 'status': 'PARTIAL', 'items': [{'conversation_id': 1, 'status': 'FAILED', 'processed': 0, 'total': 1}]}
    out=run_batch_analysis(Client(), [1])
    assert out['status']=='PARTIAL' and len(calls)==2


def test_batch_analysis_disabled_sends_nothing():
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    class Client:
        def get(self, path): return {'auto_enabled': False}
        def request(self, path, payload): raise AssertionError('disabled')
    assert run_batch_analysis(Client(), [1]) is None


def test_automatic_stale_task_releases_draft_for_next_sync(tmp_path):
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    store = DraftStore(tmp_path / 'drafts.json', 'scope')
    class Client:
        def __init__(self): self.creations = []
        def get(self, _path): return {'auto_enabled': True}
        def request(self, path, payload, extra_headers=None):
            if path.endswith('/batch-analyses'):
                self.creations.append(extra_headers['Idempotency-Key'])
                if len(self.creations) == 1:
                    return {'id': 7, 'status': 'RUNNING', 'items': [{'status': 'PENDING'}]}
                return {'id': None, 'status': 'UP_TO_DATE', 'items': []}
            return {'id': 7, 'status': 'PARTIAL', 'items': [{'status': 'STALE'}]}
    client = Client()
    assert run_batch_analysis(client, [1], draft_store=store)['status'] == 'PARTIAL'
    assert store.existing([1]) is None
    assert run_batch_analysis(client, [1], draft_store=store)['status'] == 'UP_TO_DATE'
    assert len(client.creations) == 2 and client.creations[0] != client.creations[1]


def test_automatic_stale_with_failure_keeps_draft_for_recovery(tmp_path):
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    store = DraftStore(tmp_path / 'drafts.json', 'scope')
    class Client:
        def get(self, _path): return {'auto_enabled': True}
        def request(self, path, payload, extra_headers=None):
            if path.endswith('/batch-analyses'):
                return {'id': 7, 'status': 'RUNNING', 'items': [{'status': 'PENDING'}]}
            return {'id': 7, 'status': 'PARTIAL', 'items': [{'status': 'STALE'}, {'status': 'FAILED'}]}
    assert run_batch_analysis(Client(), [1], draft_store=store)['status'] == 'PARTIAL'
    assert store.task_id([1]) == 7


def test_automatic_batch_identifies_each_request_as_automatic():
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    requests=[]
    class Client:
        def get(self, path): return {'auto_enabled': True}
        def request(self, path, payload, extra_headers=None):
            requests.append((path, extra_headers))
            if path.endswith('/batch-analyses'): return {'id':9, 'status':'RUNNING', 'items':[]}
            return {'id':9, 'status':'COMPLETE', 'items':[]}
    assert run_batch_analysis(Client(), [1])['status']=='COMPLETE'
    assert len(requests)==2 and all((headers or {}).get('X-Wechat-Automatic')=='true' for _, headers in requests)


def test_resume_failed_batch_explicitly_retries():
    from desktop.customers.wechat_collector.analysis import resume_batch_analysis
    calls = []
    class Client:
        def get(self, path): return {'id': 10, 'status': 'PARTIAL', 'items': [{'status': 'FAILED'}]}
        def request(self, path, payload):
            calls.append((path, payload))
            return {'id': 10, 'status': 'COMPLETE', 'items': []}
    assert resume_batch_analysis(Client(), 10)['status'] == 'COMPLETE'
    assert calls == [('/wechat/batch-analyses/10/process?compact=true', {'retry_failed': True})]


def test_batch_analysis_continues_after_all_messages_enter_synthesis():
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    calls=[]
    class Client:
        def get(self, path): return {'auto_enabled': True}
        def request(self, path, payload, extra_headers=None):
            calls.append(path)
            if path.endswith('batch-analyses'): return {'id': 3, 'status': 'RUNNING', 'items': [{'status': 'PENDING', 'processed': 0, 'total': 1}]}
            if calls.count('/wechat/batch-analyses/3/process?compact=true') == 1:
                return {'id': 3, 'status': 'RUNNING', 'items': [{'status': 'SYNTHESIZING', 'processed': 1, 'total': 1}]}
            return {'id': 3, 'status': 'COMPLETE', 'items': [{'status': 'COMPLETE', 'processed': 1, 'total': 1}]}
    assert run_batch_analysis(Client(), [1])['status'] == 'COMPLETE'
    assert calls.count('/wechat/batch-analyses/3/process?compact=true') == 2


def test_analysis_creation_timeout_never_retries_and_shows_recovery():
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    calls=[]
    class Client:
        def get(self, path): return {'auto_enabled': True}
        def request(self, path, payload, extra_headers=None): calls.append(path); raise CollectorError('连接中断')
    with pytest.raises(CollectorError, match='可能已创建'):
        run_batch_analysis(Client(), [1])
    assert calls == ['/wechat/batch-analyses']


def test_mismatched_chat_is_never_uploaded():
    out = []
    c = Collector(lambda args: {'messages': [{'server_id': 9, 'chat_username': 'another-chat', 'create_time': 1800000000, 'sender_username': 'p', 'msg_type': 'text', 'content': 'x'}], 'skipped_shards': []}, out.append)
    with pytest.raises(CollectorError, match='会话'):
        c.sync('acct', {'username': 'selected', 'display_name': '客户', 'is_group': False}, '2026-12-01')
    assert out == []


def test_analysis_draft_survives_disconnect_and_reuses_key(tmp_path):
    from desktop.customers.wechat_collector.analysis import run_batch_analysis
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    store=DraftStore(tmp_path / 'drafts.json', 'scope')
    class Client:
        def __init__(self): self.keys=[]
        def get(self, path): return {'auto_enabled': True}
        def request(self, path, payload, extra_headers=None):
            self.keys.append(extra_headers['Idempotency-Key'])
            if len(self.keys)==1: raise CollectorError('网络中断')
            return {'id': 5, 'status': 'COMPLETE', 'items': []}
    client=Client()
    with pytest.raises(CollectorError): run_batch_analysis(client, [1,2], draft_store=store)
    assert '聊天内容' not in (tmp_path / 'drafts.json').read_text()
    assert run_batch_analysis(client, [1,2], draft_store=DraftStore(tmp_path / 'drafts.json', 'scope'))['status'] == 'COMPLETE'
    assert len(client.keys)==2 and client.keys[0] == client.keys[1]


def test_analysis_changed_conversation_set_uses_new_key(tmp_path):
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    store=DraftStore(tmp_path / 'drafts.json', 'scope')
    assert store.prepare([1,2]) == store.prepare([1,2])
    assert store.prepare([1,3]) != store.prepare([1,2])


def test_resumed_completed_task_clears_only_current_account_draft(tmp_path):
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    from desktop.customers.wechat_collector.analysis import resume_batch_analysis
    p = tmp_path / 'drafts.json'
    a, b = DraftStore(p, 'a'), DraftStore(p, 'b')
    key_a, key_b = a.prepare([1]), b.prepare([1])
    a.mark_task([1], key_a, 8); b.mark_task([1], key_b, 8)
    class Client:
        def get(self, path): return {'id': 8, 'status': 'COMPLETE', 'items': []}
    resume_batch_analysis(Client(), 8, draft_store=a)
    assert a.prepare([1]) != key_a
    assert b.prepare([1]) == key_b


@pytest.mark.parametrize('original_reached', [False, True])
def test_resume_recovers_creation_response_loss_without_leaving_stale_key(tmp_path, original_reached):
    from desktop.customers.wechat_collector.sync.drafts import DraftStore
    from desktop.customers.wechat_collector.analysis import resume_batch_analysis, run_batch_analysis
    store=DraftStore(tmp_path / 'drafts.json', 'scope')
    key=store.prepare([1,2])
    class Client:
        def __init__(self): self.requests=[]; self.creations=0
        def get(self, path):
            if path == '/wechat/analysis-settings': return {'auto_enabled': True}
            return {'id': 9, 'status': 'COMPLETE', 'items': [{'conversation_id': 1}, {'conversation_id': 2}]}
        def request(self, path, payload, extra_headers=None):
            self.requests.append((path, payload, extra_headers))
            assert path == '/wechat/batch-analyses' and extra_headers['Idempotency-Key'] == key
            assert extra_headers['X-Wechat-Automatic'] == 'true'
            if not original_reached: self.creations += 1
            return {'id': 9 if original_reached else 10, 'status': 'COMPLETE', 'items': []}
    client=Client()
    assert resume_batch_analysis(client, 9, draft_store=store)['status'] == 'COMPLETE'
    assert client.requests == [] and store.existing([1,2]) == key
    assert run_batch_analysis(client, [1,2], draft_store=store)['status'] == 'COMPLETE'
    assert len(client.requests) == 1 and client.creations == (0 if original_reached else 1)
    assert store.existing([1,2]) is None


def test_restore_unfinished_sync_scope_requires_review_and_restores_all_items(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    from desktop.customers.wechat_collector.sync.sync_task_drafts import SyncTaskDraftStore

    store = SyncTaskDraftStore(tmp_path / 'draft.json', 'scope')
    items = [dict(source_id=source, name=source, kind=kind, requested_since='2026-12-01', requested_until='2026-12-08')
             for source, kind in [('one', 'PRIVATE'), ('two', 'GROUP')]]
    with store.session() as draft:
        entry = draft.prepare('acct', items)
        result = dict(expected_status='PENDING', status='COMPLETE', submitted_count=0,
                      first_message_at=None, last_message_at=None, error_code=None)
        draft.stage(entry['key'], 'one', result)
        draft.ack(entry['key'], 'one', result)
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
        def set(self, value): self.value = value
    class Listbox:
        def __init__(self): self.selected = set()
        def curselection(self): return sorted(self.selected)
        def delete(self, *args): self.selected.clear()
        def insert(self, *args): pass
        def selection_set(self, index): self.selected.add(index)
    sessions = [dict(username='one', is_group=False), dict(username='two', is_group=True)]
    stopped = []
    fake = SimpleNamespace(client=object(), account=Var('acct'), sessions_account='acct', sessions=sessions,
                           visible_sessions=sessions, selected_chats={'one'}, listbox=Listbox(),
                           session_search=Var('one'), sessions_labels={}, sessions_progress={},
                           selection_status=Var(''), status=Var(''), auto_controller=SimpleNamespace(stop=stopped.append))
    fake.listbox.selected = {0}
    fake.filter_sessions = lambda: app.Application.filter_sessions(fake)
    fake.start = lambda action, done: done(action())
    monkeypatch.setattr(app.SyncTaskDraftStore, 'for_client', lambda client: store)
    app.Application.restore_sync_scope(fake)
    assert fake.selected_chats == {'one', 'two'}
    assert fake.listbox.selected == {0, 1}
    assert fake.session_search.get() == ''
    assert '2' in fake.status.get() and '1' in fake.status.get() and '核对' in fake.status.get()
    assert stopped
    with store.session() as draft:
        assert draft.current()['remaining'] == ['two']


def test_restore_unfinished_sync_scope_rejects_missing_or_mismatched_session(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    from desktop.customers.wechat_collector.sync.sync_task_drafts import SyncTaskDraftStore

    store = SyncTaskDraftStore(tmp_path / 'draft.json', 'scope')
    with store.session() as draft:
        draft.prepare('acct', [dict(source_id='group', name='群', kind='GROUP', requested_since='2026-12-01', requested_until='2026-12-08')])
    class Var:
        def __init__(self, value): self.value = value
        def get(self): return self.value
        def set(self, value): self.value = value
    fake = SimpleNamespace(client=object(), account=Var('acct'), sessions_account='acct',
                           sessions=[dict(username='group', is_group=False)], selected_chats={'existing'},
                           status=Var(''), start=lambda action, done: done(action()))
    monkeypatch.setattr(app.SyncTaskDraftStore, 'for_client', lambda client: store)
    app.Application.restore_sync_scope(fake)
    assert fake.selected_chats == {'existing'}
    assert '无法恢复' in fake.status.get()
    fake.account.set('other')
    app.Application.restore_sync_scope(fake)
    assert fake.selected_chats == {'existing'}
    assert '读取会话' in fake.status.get()


def test_load_accounts_does_not_assume_first_cached_account_is_active(monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    class Account:
        def __init__(self): self.values = []; self.chosen = None
        def __setitem__(self, key, value): self.values = value
        def set(self, value): self.chosen = None
        def current(self, value): self.chosen = value
    class Status:
        def set(self, value): self.value = value
    account, status = Account(), Status()
    fake = SimpleNamespace(account=account, status=status, account_changed=lambda: None,
                           start=lambda action, done: done(action()))
    monkeypatch.setattr(app, 'run_wxkit', lambda args: [{'wxid': 'old'}, {'wxid': 'active'}])
    app.Application.load_accounts(fake)
    assert account.chosen is None
    assert '选择' in status.value


def test_attachment_retry_dialog_stays_open_while_another_task_is_busy(monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    selected = {'account': 'acct', 'chat': 'chat', 'source_id': '42', 'kind': 'image',
                'status': 'FAILED', 'error_code': 'handler_failed', 'updated_at': 'now', 'target_id': 7}
    class Window:
        destroyed = False
        def title(self, *_args): pass
        def geometry(self, *_args): pass
        def destroy(self): self.destroyed = True
    class Widget:
        def __init__(self, *_args, **kwargs): self.command = kwargs.get('command')
        def pack(self, **_kwargs): pass
        def heading(self, *_args, **_kwargs): pass
        def column(self, *_args, **_kwargs): pass
        def configure(self, **_kwargs): pass
        def insert(self, *_args, **_kwargs): pass
        def selection(self): return ['0']
        def yview(self, *_args): pass
        def set(self, *_args): pass
    window, buttons, statuses, retries = Window(), [], [], []
    def make_button(*args, **kwargs):
        button = Widget(*args, **kwargs); buttons.append(button); return button
    monkeypatch.setattr(app.tk, 'Toplevel', lambda *_args: window)
    monkeypatch.setattr(app.ttk, 'Treeview', Widget)
    monkeypatch.setattr(app.ttk, 'Scrollbar', Widget)
    monkeypatch.setattr(app.ttk, 'Label', Widget)
    monkeypatch.setattr(app.ttk, 'Button', make_button)
    ledger = SimpleNamespace(list_entries=lambda: [selected])
    monkeypatch.setattr(app.AttachmentLedger, 'for_client', lambda _client: ledger)
    client = object()
    fake = SimpleNamespace(client=client, busy=True, status=SimpleNamespace(set=statuses.append),
                           retry_attachments=lambda *args: retries.append(args))
    app.Application.show_attachments(fake)
    buttons[0].command()
    assert not window.destroyed and not retries
    assert '正在执行' in statuses[-1]
    fake.busy = False
    buttons[0].command()
    assert window.destroyed and retries == [(client, ledger, [selected])]


def test_bulk_select_visible_preserves_hidden_and_clear_removes_everything():
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    class Var:
        def __init__(self): self.value = ''
        def set(self, value): self.value = value
    class Listbox:
        selected = set()
        def curselection(self): return sorted(self.selected)
        def selection_set(self, index): self.selected.add(index)
        def selection_clear(self, *_args): self.selected.clear()
    sessions = [{'username': x} for x in ('hidden', 'visible-1', 'visible-2')]
    changed = []
    fake = SimpleNamespace(sessions=sessions, visible_sessions=sessions[1:], selected_chats={'hidden'},
                           listbox=Listbox(), selection_status=Var(), status=Var(), auto_scope_changed=lambda: changed.append(True))
    fake.session_selection_changed = lambda: app.Application.session_selection_changed(fake)
    app.Application.select_visible_sessions(fake)
    assert fake.selected_chats == {'hidden', 'visible-1', 'visible-2'}
    assert fake.listbox.selected == {0, 1} and '3' in fake.selection_status.value
    app.Application.clear_session_selection(fake)
    assert fake.selected_chats == set() and fake.listbox.selected == set()
    assert '0' in fake.selection_status.value and len(changed) == 2


def test_bulk_select_above_task_limit_preserves_existing_selection():
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    class Var:
        def __init__(self): self.value = ''
        def set(self, value): self.value = value
    class Listbox:
        def curselection(self): return []
        def selection_set(self, _index): raise AssertionError('超限时不能修改选择')
    sessions = [{'username': str(i)} for i in range(1001)]
    fake = SimpleNamespace(sessions=sessions, visible_sessions=sessions, selected_chats=set(), listbox=Listbox(), status=Var())
    app.Application.select_visible_sessions(fake)
    assert not fake.selected_chats and '1000' in fake.status.value


@pytest.mark.parametrize('mismatch', [False, True])
def test_sync_task_reporting_checks_compact_ack_before_clearing_draft(tmp_path, mismatch):
    from desktop.customers.wechat_collector.sync.sync_task_drafts import SyncTaskDraftStore
    from desktop.customers.wechat_collector.sync.sync_task_reporting import report_item
    store = SyncTaskDraftStore(tmp_path / 'task.json', 'scope')
    items = [{'source_id': 'chat', 'name': '合成客户', 'kind': 'PRIVATE', 'requested_since': '2026-12-01', 'requested_until': '2026-12-11T12:00:00+00:00'}]
    result = {'expected_status': 'PENDING', 'status': 'COMPLETE', 'submitted_count': 2,
              'first_message_at': 100, 'last_message_at': 200, 'error_code': None}
    class Client:
        def request(self, path, payload, method='POST'):
            assert path == '/wechat/sync-tasks/77/items/91?compact=true' and method == 'PUT'
            return {'id': 77, 'item': {'id': 91, 'source_id': 'other' if mismatch else 'chat',
                                      **{k: v for k, v in payload.items() if k != 'expected_status'}}}
    with store.session() as draft:
        entry = draft.prepare('account', items)
        task = {'id': 77, 'key': entry['key'], 'items': {'chat': 91}}
        if mismatch:
            with pytest.raises(CollectorError, match='未确认'):
                report_item(Client(), draft, task, 'chat', result)
            assert draft.current()['results']['chat'] == result
        else:
            report_item(Client(), draft, task, 'chat', result)
            assert draft.current() is None


def test_preview_reports_read_and_verification_progress_without_upload():
    records = [{'server_id': str(i), 'chat_username': 'chat', 'create_time': 1796928090 + i,
                'sender_username': '客户', 'msg_type': 'text', 'content': '合成消息'} for i in range(1, 4)]
    def runner(args):
        offset = int(args[args.index('--offset') + 1])
        return {'messages': records[offset:offset + 2], 'skipped_shards': []}
    progress = []
    collector = Collector(runner, lambda payload: pytest.fail('预览不得上传'), page_size=2,
                          on_read_progress=lambda phase, count: progress.append((phase, count)))
    result = collector.preview('acct', {'username': 'chat'}, '2026-12-01', until='2026-12-11T12:00:00+00:00')
    assert result['count'] == 3
    assert progress == [('读取', 2), ('读取', 3), ('复核', 2), ('复核', 3)]


def test_larger_read_pages_remain_compatible_with_legacy_500_limit():
    messages = [{'server_id': str(i), 'chat_username': 'chat', 'create_time': 1796928090 + i,
                 'sender_username': '客户', 'msg_type': 'text', 'content': '合成消息'} for i in range(1, 1202)]
    offsets, uploads = [], []
    def old_runner(args):
        offset = int(args[args.index('--offset') + 1])
        limit = min(int(args[args.index('--limit') + 1]), 500)
        offsets.append(offset)
        return {'messages': messages[offset:offset + limit], 'skipped_shards': []}
    def post(payload):
        uploads.append(len(payload['messages']))
        return {'id': 10, 'message_ids': {msg['server_id']: int(msg['server_id']) for msg in payload['messages']}}
    collector = Collector(old_runner, post, page_size=2000)
    assert collector.sync('acct', {'username': 'chat'}, '2026-12-01', until='2026-12-11T12:00:00+00:00') == 1201
    assert offsets == [0, 500, 1000, 0, 500, 1000]
    assert uploads == [500, 500, 201]


def test_resume_analysis_fetches_all_unfinished_pages_before_processing(monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    calls, processed, statuses = [], [], []
    class Client:
        def get(self, path):
            calls.append(path)
            if 'before_id=120' in path:
                return {'items': [{'id': 1, 'status': 'RUNNING'}], 'next_before_id': None}
            return {'items': [{'id': 120, 'status': 'PARTIAL'}], 'next_before_id': 120}
    client = Client()
    monkeypatch.setattr(app.DraftStore, 'for_client', lambda _client: None)
    def resume(_client, task_id, **_kwargs):
        assert len(calls) == 2
        processed.append(task_id)
        return {'id': task_id, 'status': 'COMPLETE', 'items': []}
    monkeypatch.setattr(app, 'resume_batch_analysis', resume)
    fake = SimpleNamespace(client=client, status=SimpleNamespace(set=statuses.append), start=lambda action, done: done(action()))
    app.Application.resume(fake)
    assert processed == [120, 1]
    assert any('处理 2 个未完成任务' in status for status in statuses)


def test_resume_analysis_warns_when_legacy_server_cannot_page(monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    statuses = []
    class Client:
        def get(self, _path): return {'items': [{'id': i, 'status': 'COMPLETE'} for i in range(100, 0, -1)]}
    monkeypatch.setattr(app.DraftStore, 'for_client', lambda _client: None)
    fake = SimpleNamespace(client=Client(), status=SimpleNamespace(set=statuses.append), start=lambda action, done: done(action()))
    app.Application.resume(fake)
    assert '不支持查看更多历史任务' in statuses[-1]
    assert '均已完成' not in statuses[-1]


def test_resume_analysis_rejects_repeated_page_before_processing(monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    started = []
    class Client:
        def get(self, _path): return {'items': [{'id': 120, 'status': 'RUNNING'}], 'next_before_id': 120}
    monkeypatch.setattr(app, 'resume_batch_analysis', lambda *_args, **_kwargs: started.append(True))
    fake = SimpleNamespace(client=Client(), status=SimpleNamespace(set=lambda _value: None), start=lambda action, done: done(action()))
    with pytest.raises(CollectorError, match='分页异常'):
        app.Application.resume(fake)
    assert not started


def test_resume_analysis_rejects_unsorted_page_before_processing(monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    started = []
    class Client:
        def get(self, _path):
            return {'items': [{'id': 1, 'status': 'RUNNING'}, {'id': 120, 'status': 'RUNNING'}], 'next_before_id': 120}
    monkeypatch.setattr(app, 'resume_batch_analysis', lambda *_args, **_kwargs: started.append(True))
    fake = SimpleNamespace(client=Client(), status=SimpleNamespace(set=lambda _value: None), start=lambda action, done: done(action()))
    with pytest.raises(CollectorError, match='分页异常'):
        app.Application.resume(fake)
    assert not started


def test_automatic_analysis_merges_compact_progress_and_finishes():
    from desktop.customers.wechat_collector.analysis import _drive
    initial = {'id': 42, 'status': 'RUNNING', 'items': [
        {'conversation_id': 7, 'status': 'PENDING', 'processed': 0, 'total': 1, 'cursor': 0, 'max_message_id': 1},
        {'conversation_id': 8, 'status': 'PENDING', 'processed': 0, 'total': 1, 'cursor': 0, 'max_message_id': 2}]}
    class Client:
        def __init__(self): self.index = 0
        def request(self, path, payload, **kwargs):
            assert path == '/wechat/batch-analyses/42/process?compact=true'
            self.index += 1
            source = initial['items'][self.index - 1]
            return {'id': 42, 'status': 'RUNNING' if self.index == 1 else 'COMPLETE',
                    'item': {**source, 'status': 'COMPLETE', 'processed': 1, 'cursor': source['max_message_id']}}
    client = Client()
    result = _drive(client, initial, None, False, automatic=True)
    assert result['status'] == 'COMPLETE' and all(item['status'] == 'COMPLETE' for item in result['items'])
    assert client.index == 2 and initial['items'][0]['status'] == 'PENDING'


def test_compact_analysis_refreshes_when_other_client_changed_task():
    from desktop.customers.wechat_collector.analysis import _merge_progress
    old = {'id': 42, 'status': 'RUNNING', 'items': [
        {'conversation_id': 7, 'status': 'PENDING', 'processed': 0, 'total': 1, 'cursor': 0, 'max_message_id': 1},
        {'conversation_id': 8, 'status': 'PENDING', 'processed': 0, 'total': 1, 'cursor': 0, 'max_message_id': 2}]}
    item = {**old['items'][0], 'status': 'COMPLETE', 'processed': 1, 'cursor': 1}
    full = {'id': 42, 'status': 'COMPLETE', 'items': [item, {**old['items'][1], 'status': 'COMPLETE', 'processed': 1, 'cursor': 2}]}
    paths = []
    class Client:
        def get(self, path): paths.append(path); return full
    assert _merge_progress(Client(), old, {'id': 42, 'status': 'COMPLETE', 'item': item}) == full
    assert paths == ['/wechat/batch-analyses/42']
    with pytest.raises(CollectorError, match='范围不一致'):
        _merge_progress(Client(), old, {'id': 42, 'status': 'RUNNING', 'item': {**item, 'conversation_id': 999}})


def test_sync_does_not_confirm_batch_with_incomplete_erp_receipt():
    messages = [{'server_id': number, 'chat_username': 'chat', 'create_time': 1800000000,
                 'sender_username': 'person', 'msg_type': 'text', 'content': '测试'} for number in range(1, 502)]
    def read(args):
        offset = int(args[args.index('--offset') + 1])
        return {'messages': messages[offset:offset + 2000], 'skipped_shards': []}
    def post(payload):
        batch = payload['messages']
        return {'id': 8, 'message_ids': {item['server_id']: int(item['server_id']) for item in batch} if len(batch) == 500 else {}}
    collector = Collector(read, post)
    with pytest.raises(CollectorError) as error:
        collector.sync('acct', {'username': 'chat'}, '2026-12-01')
    assert error.value.code == 'upload_failed'
    assert error.value.submitted_count == 500


def test_windows_silk_build_rejects_non_windows_host(tmp_path):
    import os
    import subprocess
    from pathlib import Path

    if os.name == 'nt':
        pytest.skip('此用例验证非 Windows 主机的保护')
    script = Path(__file__).resolve().parents[5] / 'desktop/customers/wechat_collector/silk/build_windows.sh'
    result = subprocess.run(['sh', str(script), str(tmp_path), str(tmp_path / 'decoder.exe')], capture_output=True, text=True)
    assert result.returncode != 0
    assert 'Windows' in result.stderr
    assert not (tmp_path / 'decoder.exe').exists()


def test_windows_package_rejects_wrong_or_invalid_binary_architecture(tmp_path):
    import struct
    from desktop.customers.wechat_collector.distribution.check_windows_binaries import is_x64_executable

    binary = tmp_path / 'component.exe'
    def pe(machine=0x8664, magic=0x20b, characteristics=0x0002):
        data = bytearray(0x80 + 24 + 0xf0)
        data[:2] = b'MZ'
        struct.pack_into('<I', data, 0x3c, 0x80)
        data[0x80:0x84] = b'PE\0\0'
        struct.pack_into('<H', data, 0x84, machine)
        struct.pack_into('<H', data, 0x94, 0xf0)
        struct.pack_into('<H', data, 0x96, characteristics)
        struct.pack_into('<H', data, 0x98, magic)
        return data
    binary.write_bytes(pe())
    assert is_x64_executable(binary)
    for content in (b'not a PE file', pe(machine=0x14c), pe(machine=0xaa64), pe(magic=0x10b), pe(characteristics=0x2002), pe()[:100]):
        binary.write_bytes(content)
        assert not is_x64_executable(binary)


def test_media_collector_does_not_upload_raw_attachments(monkeypatch):
    from desktop.customers.wechat_collector.media import media_collector
    calls = []
    monkeypatch.setattr(media_collector, 'image_original', lambda *args: ('image.dat', b'original'))
    monkeypatch.setattr(media_collector, 'decode_image', lambda *args: b'\xff\xd8\xffdecoded')
    class Client:
        def upload(self, payload): pass
        def upload_attachment(self, *args): calls.append('raw')
        def upload_image(self, target, data): calls.append('image')
    collector = media_collector.make_media_collector(Client(), None, {'image_enabled': False}, None, runner=lambda _: None)
    collector.image_handler('acct', 'chat', '7', 4)
    assert calls == ['image']
    assert collector._handler('file') is None


def test_reply_activity_only_recommends_new_authorized_synced_conversations():
    from desktop.customers.wechat_collector.reply.reply_activity import activity_label, recent_activity
    row = dict(id=1, owner_id=3, account='a', source_id='wxid_1', name='同名', kind='PRIVATE',
               can_manage=True, last_message_at=100)
    other = dict(row, id=2, account='b', last_message_at=101)
    rows = [row, other, dict(row, id=3, can_manage=False), dict(row, id=4),
            dict(row, id=5, last_message_at=80), dict(row, id=6, source_id='')]
    assert recent_activity([row], rows, {1, 2, 3, 5, 6}, 90) == [other]
    assert recent_activity(rows, rows, {1, 2}, 90) == []
    assert recent_activity([], rows, {1, 2}, 90) == [other, row]
    assert '待关联' in activity_label(other, dict(items=[], linked=False))
    assert '已关联' in activity_label(other, dict(items=[], linked=True))
    assert 'CUS01' in activity_label(row, dict(items=[dict(customer_no='CUS01', name='客户')]))
    from desktop.customers.wechat_collector.reply.reply_activity import recent_label, preview_key
    linked = dict(row, customer_ids=[17])
    assert preview_key(linked) != preview_key(dict(other, customer_ids=[17]))
    assert preview_key(linked) != preview_key(dict(linked, customer_ids=[18]))
    assert preview_key(dict(linked, can_manage=False)) is None
    assert preview_key(dict(linked, customer_ids=[])) is None
    assert '待关联' in recent_label(dict(row, customer_ids=[]))
    assert '已关联' in recent_label(linked, dict(items=[], linked=True))
    cards = dict(items=[dict(customer_no='CUS01', name='客户甲')], linked=True)
    assert '客户甲' in recent_label(linked, cards) and 'CUS01' in recent_label(linked, cards)
    assert '#1' in recent_label(linked, cards) and '#2' in recent_label(other, cards)
    assert '客户甲' not in recent_label(dict(linked, can_manage=False), cards)


def test_title_switch_tolerates_transition_frames(monkeypatch):
    """切换会话时 OCR 过渡帧在标题间波动，不应让确认计数反复清零而卡在“正在核对”。"""
    from unittest.mock import Mock
    from desktop.customers.wechat_collector.reply import reply_window

    w = _reply_window_for_title_test(monkeypatch)
    a = dict(id=1, name='甲客户', account='demo', can_manage=True, kind='PRIVATE')
    b = dict(a, id=2, name='乙客户')
    w.title_rows, w.complete = [a, b], True
    w.chat_window = None
    w.selected = None
    w.title_candidates = {}
    w.title_fallback = False
    w.matched_title = None
    w.previous_title = None
    w.manual_title = None
    w.combo.current.return_value = 0

    # 低置信度确认路径：连续 3 次出现同一 key 即选中。
    # 中间夹一帧过渡的旧标题，新逻辑应保留计数，而不是清零重来。
    w.apply_title('甲客户', 0.6)   # count=1
    w.apply_title('乙客户', 0.6)   # 过渡帧，记为另一候选
    w.apply_title('甲客户', 0.6)   # 回到甲，沿用计数 count=2
    assert w.previous_title[0] == '甲客户' and w.previous_title[2] == 2
    w.apply_title('甲客户', 0.6)   # count=3 -> 确认选中
    assert w.selected == a


def test_mac_wechat_header_ignores_adjacent_menu_ellipsis(monkeypatch):
    """标题栏右上角独立的“…”菜单块不应并入标题，导致整帧被判为不完整。"""
    import json
    from unittest.mock import Mock
    from desktop.customers.wechat_collector.reply import title_reader

    def block(text, x, y=15, width=34):
        return dict(text=text, x=x, y=y, width=width, height=16, confidence=0.92)

    frame = dict(width=1000, blocks=[block('何一_Aries_AI First', 365, width=180),
                                     block('···', 585, width=20)])
    launch = Mock()
    proc = launch.return_value
    proc.stdout.readline.side_effect = lambda size: json.dumps(frame).encode() + b'\n'
    monkeypatch.setattr(title_reader.subprocess, 'Popen', launch)
    monkeypatch.setattr(title_reader, 'select', lambda *args: ([proc.stdout], [], []))
    monkeypatch.setattr(title_reader, 'screen_capture_allowed', lambda: True)
    reader = title_reader.TitleReader()
    assert reader.read() == ('何一_Aries_AI First', 0.92)

    # 真正的截断标题（文字与省略号同块）仍须判失败，不能放宽。
    frame['blocks'] = [block('何一_Aries…', 365, width=180)]
    assert not reader.read()[0]
