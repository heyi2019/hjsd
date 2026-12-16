"""WECHAT-01 网页采集范围、任务与确认。"""
import pytest
from desktop.customers.wechat_collector.collector import CollectorError


def test_collector_exposes_its_own_version(monkeypatch):
    from desktop.customers.wechat_collector.version import COLLECTOR_VERSION
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    assert WebController(lambda _: [], lambda *_: None).dispatch('version', {}) == {'version': COLLECTOR_VERSION}

    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from desktop.customers.wechat_collector.updates import update_package as updates
    key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(updates, 'PUBLIC_KEY', key.public_key().public_bytes_raw())
    digest = 'a' * 64
    signature = key.sign(updates.signed_payload('windows_x64', '20.0.1', digest))
    manifest = {'windows_x64': True, 'windows_x64_version': '20.0.1',
                'windows_x64_sha256': digest, 'windows_x64_signature': signature.hex()}
    assert updates.verify_release(manifest, 'windows_x64', '20.0.1') == digest
    for version in (COLLECTOR_VERSION, '0.0.1', '20.0.2', '../'):
        with pytest.raises(CollectorError):
            updates.verify_release(manifest, 'windows_x64', version)
    with pytest.raises(CollectorError):
        updates.verify_release(dict(manifest, windows_x64_sha256='b' * 64), 'windows_x64', '20.0.1')


def test_recent_session_limit_uses_message_time_and_excludes_public_accounts():
    import time
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    def runner(args):
        if args[0] == 'accounts': return [{'wxid': 'acct'}]
        if args[0] == 'sessions': return [
            {'username': 'old', 'last_timestamp': 1, 'kind': 'person'},
            {'username': 'gh_news', 'last_timestamp': 10, 'kind': 'official'},
            {'username': 'group@chatroom', 'last_timestamp': 9, 'kind': 'group'},
            {'username': 'friend', 'last_timestamp': 8, 'kind': 'person'},
        ]
        raise AssertionError('recent mode must not scan the contact directory')
    chosen = []
    def sync(_account, items, _since, _incremental, _progress):
        chosen.extend(items)
        return {'count': 0, 'errors': []}
    progress = {'friend': {'completed_until': '2026-12-01T01:00:00+00:00'}}
    controller = WebController(runner, sync, sync_progress=lambda account: progress if account == 'acct' else {})
    controller.dispatch('accounts', {})
    rows = controller.dispatch('sessions', {'account': 'acct', 'limit': 2})['sessions']
    assert [item['username'] for item in rows] == ['group@chatroom', 'friend']
    assert rows[0]['is_group'] is True
    assert rows[0]['last_timestamp'] == 9 and rows[0]['synced_until'] is None
    assert rows[1]['synced_until'] == '2026-12-01T01:00:00+00:00'
    progress['group@chatroom'] = {'completed_until': '2026-12-02T00:00:00+00:00'}
    controller.dispatch('sync', {'account': 'acct', 'chats': ['group@chatroom'], 'since': '2026-12-01', 'incremental': False})
    deadline = time.monotonic() + 3
    while controller.dispatch('job', {})['status'] == 'RUNNING' and time.monotonic() < deadline: time.sleep(.01)
    assert chosen[0]['is_group'] is True
    assert controller.dispatch('job', {})['sync_times'] == {'group@chatroom': '2026-12-02T00:00:00+00:00'}


@pytest.mark.parametrize('limit', [0, -1, 1001, True, '100'])
def test_session_limit_rejects_invalid_values(limit):
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    controller = WebController(lambda _: [], lambda *_: None)
    with pytest.raises(CollectorError):
        controller.dispatch('sessions', {'account': 'acct', 'limit': limit})


def test_sender_names_resolve_only_exact_contacts_for_discovered_account():
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    def runner(args):
        if args[0] == 'accounts': return [{'wxid': 'account-a'}]
        if args[2] == 'wxid_friend': return {'username': 'wxid_friend', 'remark': '客户备注', 'nick_name': '微信昵称'}
        if args[2] == 'wxid_wrong': return {'username': 'another_user', 'remark': '其他人'}
        raise CollectorError('不存在')
    controller = WebController(runner, lambda *_: None)
    controller.dispatch('accounts', {})
    result = controller.dispatch('sender_names', {'account': 'account-a', 'senders': ['wxid_friend', 'wxid_wrong', 'wxid_missing']})
    assert result == {'names': {'wxid_friend': '客户备注'}}
    with pytest.raises(CollectorError): controller.dispatch('sender_names', {'account': 'other', 'senders': ['wxid_friend']})
    with pytest.raises(CollectorError): controller.dispatch('sender_names', {'account': 'account-a', 'senders': ['x'] * 101})


def test_accounts_show_verified_self_nickname_and_fall_back_without_keys():
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    def runner(args):
        if args[0] == 'accounts':
            return [{'wxid': 'wxid_alpha_1234'}, {'wxid': 'wxid_beta_5678'}, {'wxid': 'wxid_gamma_abcd'}]
        if args[2] == 'wxid_alpha':
            return {'username': 'wxid_alpha', 'nick_name': '微信昵称甲'}
        if args[2] == 'wxid_beta':
            return {'username': 'someone_else', 'nick_name': '其他联系人'}
        raise CollectorError('缺少密钥')
    controller = WebController(runner, lambda *_: None)
    expected = [{'wxid': 'wxid_alpha_1234', 'display_name': '微信昵称甲'}, {'wxid': 'wxid_beta_5678'}, {'wxid': 'wxid_gamma_abcd'}]
    assert controller.dispatch('accounts', {})['accounts'] == expected
    assert controller.dispatch('cached_accounts', {})['accounts'] == expected


def test_public_accounts_are_not_offered_or_accepted_even_if_contacts_fail():
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    def runner(args):
        if args[0] == 'accounts': return [{'wxid': 'account-a'}]
        if args[0] == 'sessions': return [
            {'username': 'brandsessionholder', 'kind': 'other', 'last_timestamp': 8},
            {'username': 'brandservicesessionholder', 'kind': 'other', 'last_timestamp': 7},
            {'username': '@placeholder_foldgroup', 'kind': 'other', 'last_timestamp': 6},
            {'username': 'qqmail', 'last_timestamp': 5},
            {'username': 'filehelper', 'last_timestamp': 5},
            {'username': 'cmb4008205555', 'kind': 'person', 'last_timestamp': 5},
            {'username': 'gh_news', 'kind': 'official', 'last_timestamp': 4},
            {'username': 'ww123@qy_g', 'kind': 'other', 'last_timestamp': 4},
            {'username': 'friend', 'is_group': False, 'last_timestamp': 3},
            {'username': 'group@chatroom', 'is_group': True, 'last_timestamp': 2},
        ]
        raise CollectorError('联系人读取失败')
    controller = WebController(runner, lambda *_: None)
    controller.dispatch('accounts', {})
    all_result = controller.dispatch('sessions', {'account': 'account-a'})
    assert [row['username'] for row in all_result['sessions']] == ['friend', 'group@chatroom']
    assert all_result['unsupported_count'] == 1
    assert [row['username'] for row in controller.dispatch('sessions', {'account': 'account-a', 'limit': 2})['sessions']] == ['friend', 'group@chatroom']
    with pytest.raises(CollectorError):
        controller.dispatch('sync', {'account': 'account-a', 'chats': ['gh_news'], 'since': '2026-12-01', 'incremental': False})
    with pytest.raises(CollectorError):
        controller.dispatch('sync', {'account': 'account-a', 'chats': ['brandsessionholder'], 'since': '2026-12-01', 'incremental': False})
    with pytest.raises(CollectorError):
        controller.dispatch('sync', {'account': 'account-a', 'chats': ['ww123@qy_g'], 'since': '2026-12-01', 'incremental': False})


def test_web_controller_syncs_only_sessions_discovered_for_selected_account():
    import time
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    calls = []
    def runner(args):
        if args[0] == 'accounts': return [{'wxid': 'account-a'}]
        if args[0] == 'sessions': return [{'username': 'chat-a', 'display_name': '客户甲', 'is_group': False}]
        if args[0] == 'contacts': return []
        raise AssertionError(args)
    def sync(account, chosen, since, incremental, progress):
        calls.append((account, [item['username'] for item in chosen], since, incremental))
        progress('正在同步')
        return {'count': 1, 'errors': []}
    controller = WebController(runner, sync)
    assert controller.dispatch('accounts', {})['accounts'][0]['wxid'] == 'account-a'
    assert controller.dispatch('sessions', {'account': 'account-a'})['sessions'][0]['username'] == 'chat-a'
    with pytest.raises(CollectorError):
        controller.dispatch('sync', {'account': 'account-a', 'chats': ['unknown'], 'since': '2026-12-01', 'incremental': False})
    controller.dispatch('sync', {'account': 'account-a', 'chats': ['chat-a'], 'since': '2026-12-01', 'incremental': False})
    deadline = time.monotonic() + 3
    while controller.dispatch('job', {})['status'] == 'RUNNING' and time.monotonic() < deadline:
        time.sleep(.01)
    assert controller.dispatch('job', {})['status'] == 'COMPLETE'
    assert calls == [('account-a', ['chat-a'], '2026-12-01', False)]


def test_web_controller_reports_incomplete_wechat_key_setup():
    import time
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    def runner(args):
        if args[0] == 'accounts': return [{'wxid': 'account-a'}]
        if args[:2] == ['keys', 'sync']: return [{'pending': True}]
        raise AssertionError(args)
    controller = WebController(runner, lambda *_: None)
    controller.dispatch('accounts', {})
    controller.dispatch('init_keys', {'account': 'account-a'})
    deadline = time.monotonic() + 3
    while controller.dispatch('job', {})['status'] == 'RUNNING' and time.monotonic() < deadline: time.sleep(.01)
    result = controller.dispatch('job', {})
    assert result['status'] == 'PARTIAL' and '未获取' in result['message']


def test_web_controller_waits_for_attachment_confirmation_and_rejects_stale_answer():
    import threading
    import time
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    controller = WebController(lambda _args: [], lambda *_: None)
    answers = []
    worker = threading.Thread(target=lambda: answers.append(controller.confirm_attachment('chat-a', '42', 'contract.pdf')))
    worker.start()
    deadline = time.monotonic() + 3
    while controller.dispatch('job', {})['status'] != 'WAITING_CONFIRMATION' and time.monotonic() < deadline: time.sleep(.01)
    confirmation = controller.dispatch('job', {})['confirmation']
    with pytest.raises(CollectorError): controller.dispatch('confirm_attachment', {'id': 'wrong', 'confirmed': True})
    controller.dispatch('confirm_attachment', {'id': confirmation['id'], 'confirmed': False})
    worker.join(3)
    assert answers == [False]
    with pytest.raises(CollectorError): controller.dispatch('confirm_attachment', {'id': confirmation['id'], 'confirmed': True})


def test_web_controller_auto_sync_uses_confirmed_scope_and_stops():
    import time
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    timers, calls = [], []
    class Timer:
        def __init__(self, seconds, callback): self.seconds, self.callback, self.cancelled = seconds, callback, False; timers.append(self)
        def start(self): pass
        def cancel(self): self.cancelled = True
        def fire(self):
            if not self.cancelled: self.callback()
    def runner(args):
        if args[0] == 'accounts': return [{'wxid': 'account-a'}]
        if args[0] == 'sessions': return [{'username': 'chat-a', 'display_name': '客户甲'}]
        if args[0] == 'contacts': return []
        raise AssertionError(args)
    def sync(account, chosen, since, incremental, _progress):
        calls.append((account, [item['username'] for item in chosen], since, incremental))
        return {'count': 1, 'errors': []}
    controller = WebController(runner, sync, timer_factory=Timer)
    controller.dispatch('accounts', {}); controller.dispatch('sessions', {'account': 'account-a'})
    scope = {'account': 'account-a', 'chats': ['chat-a'], 'since': '2026-12-01', 'incremental': True}
    controller.dispatch('auto_start', {**scope, 'minutes': 2})
    assert timers[0].seconds == 120 and not calls
    timers[0].fire()
    deadline = time.monotonic() + 3
    while len(timers) < 2 and time.monotonic() < deadline: time.sleep(.01)
    assert calls == [('account-a', ['chat-a'], '2026-12-01', True)]
    controller.dispatch('auto_stop', {})
    assert timers[-1].cancelled and not controller.dispatch('auto_state', {})['enabled']


def test_web_controller_restores_only_the_original_available_scope():
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    def runner(args):
        if args[0] == 'accounts': return [{'wxid': 'account-a'}]
        if args[0] == 'sessions': return [{'username': 'chat-a', 'display_name': '客户甲', 'is_group': False}]
        if args[0] == 'contacts': return []
        raise AssertionError(args)
    saved = {'account': 'account-a', 'items': [{'source_id': 'chat-a', 'kind': 'PRIVATE'}], 'remaining': ['chat-a']}
    controller = WebController(runner, lambda *_: None, pending_scope=lambda: saved)
    controller.dispatch('accounts', {}); controller.dispatch('sessions', {'account': 'account-a'})
    assert controller.dispatch('restore_scope', {}) == {'chats': ['chat-a'], 'remaining': 1}
    saved['items'][0]['kind'] = 'GROUP'
    with pytest.raises(CollectorError): controller.dispatch('restore_scope', {})


def test_web_controller_retries_only_an_existing_failed_attachment():
    import time
    from desktop.customers.wechat_collector.bridge.web_controller import WebController
    entry = {'account': 'account-a', 'chat': 'chat-a', 'source_id': '42', 'kind': 'image', 'status': 'FAILED', 'error_code': 'resource_missing'}
    calls = []
    controller = WebController(lambda _: [], lambda *_: None, attachments=lambda: [entry], retry_attachment=lambda item: calls.append(item))
    assert controller.dispatch('attachments', {})['items'][0]['source_id'] == '42'
    with pytest.raises(CollectorError): controller.dispatch('retry_attachment', {'account': 'account-a', 'chat': 'chat-a', 'source_id': '99', 'kind': 'image'})
    controller.dispatch('retry_attachment', {'account': 'account-a', 'chat': 'chat-a', 'source_id': '42', 'kind': 'image'})
    deadline = time.monotonic() + 3
    while controller.dispatch('job', {})['status'] == 'RUNNING' and time.monotonic() < deadline: time.sleep(.01)
    assert calls == [entry] and controller.dispatch('job', {})['status'] == 'COMPLETE'
