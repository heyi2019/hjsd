"""WECHAT-01 采集助手安全保存及恢复登录会话。"""
import pytest
from desktop.customers.wechat_collector.collector import CollectorError
from desktop.customers.wechat_collector.auth.login_session import remember_login, restore_login


class MemoryVault:
    def __init__(self): self.value = None; self.reads = 0
    def save(self, value): self.value = value
    def load(self):
        self.reads += 1
        return self.value
    def clear(self): self.value = None


class Client:
    def __init__(self, server): self.server, self.token, self.draft_scope = server, None, None
    def get(self, path):
        assert path == '/auth/me'
        return {'username': 'alice'}


def test_windows_protocol_registration_uses_current_user_and_quotes_executable(tmp_path, monkeypatch):
    from desktop.customers.wechat_collector.auth.windows_protocol import register_protocol

    class Registry:
        HKEY_CURRENT_USER = 'current-user'
        REG_SZ = 'string'
        def __init__(self): self.values = {}
        def CreateKey(self, root, path):
            assert root == self.HKEY_CURRENT_USER
            return path
        def SetValueEx(self, key, name, reserved, kind, value):
            self.values[(key, name)] = value
        def CloseKey(self, key): pass

    registry = Registry()
    register_protocol(r'C:\Program Files\宜游轩\助手.exe', registry)
    key = r'Software\Classes\yiyouxuan-wechat'
    assert registry.values[(key, 'URL Protocol')] == ''
    assert registry.values[(key + r'\shell\open\command', '')] == r'"C:\Program Files\宜游轩\助手.exe" "%1"'

    import sys
    from types import SimpleNamespace
    from desktop.customers.wechat_collector.auth.windows_protocol import WindowsLaunchInbox

    def locked(*args):
        raise PermissionError(13, 'busy')

    monkeypatch.setitem(sys.modules, 'msvcrt', SimpleNamespace(locking=locked, LK_NBLCK=2))
    inbox = WindowsLaunchInbox(tmp_path)
    assert not inbox.acquire(['yiyouxuan-wechat://open?server=https://erp.example.com&token=invalid'])
    assert not inbox.pending.exists()
    url = 'yiyouxuan-wechat://open?server=https://erp.example.com'
    assert not inbox.acquire([url])
    requests = []
    window = SimpleNamespace(handle_open_url=requests.append, after=lambda *args: None)
    inbox.poll(window)
    inbox.poll(window)
    assert requests == [url]


def test_saved_session_restores_only_after_server_validates_identity():
    vault = MemoryVault()
    client = Client('https://erp.example.com'); client.token = 'synthetic-token'
    remember_login(vault, client, 'alice')
    restored, username = restore_login(vault, Client, value=vault.load())
    assert username == 'alice' and restored.token == 'synthetic-token'
    assert restored.draft_scope














def test_expired_session_is_removed_but_network_failure_preserves_it():
    vault = MemoryVault(); vault.save({'server': 'https://erp.example.com', 'username': 'alice', 'token': 'synthetic-token'})
    class Offline(Client):
        def get(self, path): raise CollectorError('网络不可用', code='network')
    with pytest.raises(CollectorError): restore_login(vault, Offline, value=vault.load())
    assert vault.value is not None
    class Expired(Client):
        def get(self, path): raise CollectorError('已过期', code='auth_expired')
    with pytest.raises(CollectorError): restore_login(vault, Expired, value=vault.load())
    assert vault.value == {'server': 'https://erp.example.com', 'username': 'alice', 'token': ''}


def test_mismatched_identity_is_not_restored():
    vault = MemoryVault(); vault.save({'server': 'https://erp.example.com', 'username': 'bob', 'token': 'synthetic-token'})
    with pytest.raises(CollectorError): restore_login(vault, Client, value=vault.load())
    assert vault.value == {'server': 'https://erp.example.com', 'username': 'bob', 'token': ''}


def test_system_vault_roundtrips_and_clears_without_plaintext_files():
    from desktop.customers.wechat_collector.auth.secure_store import SecureVault
    class BytesBackend:
        def __init__(self): self.value = None
        def save(self, value): self.value = value
        def load(self): return self.value
        def clear(self): self.value = None
    backend = BytesBackend(); vault = SecureVault(backend=backend)
    value = {'server': 'https://erp.example.com', 'username': 'alice', 'token': 'synthetic-token'}
    assert vault.load() is None
    vault.save(value)
    assert isinstance(backend.value, bytes) and vault.load() == value
    vault.clear()
    assert vault.load() is None


def test_application_fills_saved_account_when_token_expired(monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    vault = MemoryVault(); vault.save({'server': 'https://erp.example.com', 'username': 'alice', 'token': 'synthetic-token'})
    class Expired(Client):
        def get(self, path): raise CollectorError('已过期', code='auth_expired')
    class Var:
        def __init__(self): self.value = None
        def set(self, value): self.value = value
    fake = SimpleNamespace(busy=False, launch_server=None, url=Var(), user=Var(), status=Var(), client=None, start=lambda action, done: done(action()))
    monkeypatch.setattr(app, 'SecureVault', lambda: vault)
    monkeypatch.setattr(app, 'ErpClient', Expired)
    app.Application.restore_saved_login(fake)
    assert vault.reads == 1
    assert fake.url.value == 'https://erp.example.com' and fake.user.value == 'alice'
    assert fake.client is None and '过期' in fake.status.value
    assert vault.value['token'] == ''
    fake.url.get = lambda: ''
    fake.web_job_active = lambda: False
    assert not hasattr(app.Application, 'toggle_manual_login')
    app.Application.web_login(fake)
    assert '连接微信' in fake.status.value
    callbacks = []
    fake.login_generation = 1
    fake.after = lambda delay, callback: callbacks.append((delay, callback))
    fake.restore_saved_login = lambda: callbacks.append('restored')
    app.Application.schedule_recovery(fake)
    assert callbacks[0][0] == 1000
    callbacks.pop()[1]()
    assert callbacks.pop() == 'restored'
    app.Application.schedule_recovery(fake)
    fake.login_generation += 1
    callbacks.pop()[1]()
    assert callbacks == []


def test_macos_protocol_registration_preserves_existing_plist(tmp_path):
    import plistlib
    from desktop.customers.wechat_collector.auth.macos_protocol import register_protocol
    from desktop.customers.wechat_collector.version import COLLECTOR_VERSION
    plist = tmp_path / 'Info.plist'
    plist.write_bytes(plistlib.dumps({'CFBundleIdentifier': 'com.example.collector', 'CFBundleURLTypes': [{'CFBundleURLSchemes': ['another-app']}]}))
    register_protocol(plist); register_protocol(plist)
    data = plistlib.loads(plist.read_bytes())
    assert data['CFBundleIdentifier'] == 'com.example.collector'
    assert data['CFBundleDisplayName'] == '宜游轩 ERP · 微信助手'
    assert data['CFBundleShortVersionString'] == COLLECTOR_VERSION
    assert data['CFBundleVersion'] == COLLECTOR_VERSION
    assert [scheme for item in data['CFBundleURLTypes'] for scheme in item['CFBundleURLSchemes']].count('yiyouxuan-wechat') == 1
    assert 'another-app' in data['CFBundleURLTypes'][0]['CFBundleURLSchemes']


def test_web_launch_accepts_only_valid_server_origin_without_credentials():
    from desktop.customers.wechat_collector.auth.login_session import server_from_launch
    from desktop.customers.wechat_collector.distribution.windows_browser_smoke import authorization_fragment_valid, mock_erp_response
    assert authorization_fragment_valid('#/collector/authorize?port=43210&challenge=' + 'a' * 43 + '&state=' + 'b' * 43)
    assert not authorization_fragment_valid('#/collector/authorize?port=43210&challenge=short&state=short')
    assert mock_erp_response('/api/auth/me')['username'] == 'smoke-test'
    assert mock_erp_response('/api/auth/collector-exchange')['access_token']
    assert mock_erp_response('/api/missing') is None
    assert server_from_launch(['yiyouxuan-wechat://open?server=https%3A%2F%2Ferp.example.com']) == 'https://erp.example.com'
    assert server_from_launch(['yiyouxuan-wechat://open?server=http%3A%2F%2Flocalhost%3A5188']) == 'http://localhost:5188'
    assert server_from_launch(['yiyouxuan-wechat://open/?server=https%3A%2F%2Ferp.example.com']) == 'https://erp.example.com'
    assert server_from_launch(['yiyouxuan-wechat://open/other?server=https://erp.example.com']) is None
    for argument in ['yiyouxuan-wechat://open?server=http%3A%2F%2Fevil.example.com',
                     'yiyouxuan-wechat://open?server=https%3A%2F%2Fuser%3Apass%40example.com',
                     'yiyouxuan-wechat://open?server=https%3A%2F%2Fexample.com%2Fsecret',
                     'yiyouxuan-wechat://open?server=https%3A%2F%2Fexample.com&token=secret',
                     'yiyouxuan-wechat://other?server=https%3A%2F%2Fexample.com']:
        assert server_from_launch([argument]) is None


def test_running_assistant_accepts_launch_url_without_switching_an_existing_erp():
    from types import SimpleNamespace
    from desktop.customers.wechat_collector.app import Application
    class Var:
        def __init__(self): self.value = ''
        def set(self, value): self.value = value
    logins = []
    fake = SimpleNamespace(client=None, busy=False, web_job_active=lambda: False, url=Var(), status=Var(),
                           pending_launch_server=None, after=lambda _delay, callback: callback(), web_login=lambda: logins.append('open'))
    fake.apply_launch_server = lambda server: Application.apply_launch_server(fake, server)
    Application.handle_open_url(fake, 'yiyouxuan-wechat://open?server=https%3A%2F%2Ferp.example.com')
    assert fake.url.value == 'https://erp.example.com' and logins == ['open']
    fake.client = SimpleNamespace(server='https://erp.example.com')
    Application.handle_open_url(fake, 'yiyouxuan-wechat://open?server=https%3A%2F%2Fother.example.com')
    assert fake.url.value == 'https://erp.example.com' and logins == ['open']
    assert '不一致' in fake.status.value


def test_launch_during_an_active_task_is_deferred_until_task_finishes():
    from types import SimpleNamespace
    from desktop.customers.wechat_collector.app import Application
    class Var:
        def set(self, value): self.value = value
    fake = SimpleNamespace(busy=True, web_job_active=lambda: False, status=Var(), pending_launch_server=None)
    Application.handle_open_url(fake, 'yiyouxuan-wechat://open?server=https%3A%2F%2Ferp.example.com')
    assert fake.pending_launch_server == 'https://erp.example.com'
    applied = []
    fake.busy = False
    fake.apply_launch_server = applied.append
    Application.process_pending_launch(fake)
    assert applied == ['https://erp.example.com'] and fake.pending_launch_server is None


def test_running_assistant_reopens_web_authorization_when_saved_login_expired():
    from types import SimpleNamespace
    from desktop.customers.wechat_collector.app import Application
    class Var:
        def set(self, value): self.value = value
        def get(self): return 'alice'
    class ExpiredClient:
        server = 'https://erp.example.com'
        def get(self, _path): raise CollectorError('expired', code='auth_expired')
    calls = []
    fake = SimpleNamespace(client=ExpiredClient(), status=Var(), user=Var(),
                           after=lambda _delay, callback: callback(), web_login=lambda: calls.append('reauthorize'),
                           start=lambda action, done, **_kwargs: done(action()))
    Application.apply_launch_server(fake, 'https://erp.example.com')
    assert calls == ['reauthorize']


def test_web_launch_does_not_send_saved_token_to_a_different_server(monkeypatch):
    from types import SimpleNamespace
    from desktop.customers.wechat_collector import app
    vault = MemoryVault(); vault.save({'server': 'https://old.example.com', 'username': 'alice', 'token': 'synthetic-token'})
    class Var:
        def __init__(self): self.value = None
        def set(self, value): self.value = value
    fake = SimpleNamespace(busy=False, launch_server='https://new.example.com', url=Var(), user=Var(), status=Var(), client=None, web_login=lambda: None, after=lambda *_: None, start=lambda action, done: done(action()))
    monkeypatch.setattr(app, 'SecureVault', lambda: vault)
    monkeypatch.setattr(app, 'ErpClient', lambda *_: pytest.fail('不得将原凭证发送到新地址'))
    app.Application.restore_saved_login(fake)
    assert fake.url.value == 'https://new.example.com' and fake.user.value is None
    assert fake.client is None and vault.value['token'] == 'synthetic-token'


def test_web_login_only_accepts_matching_local_callback_and_keeps_verifier_private():
    import base64
    import hashlib
    import threading
    from urllib.error import HTTPError
    from urllib.parse import parse_qs, urlsplit
    from urllib.request import urlopen
    from desktop.customers.wechat_collector.auth.browser_login import login_via_browser
    seen = {}
    class FakeClient:
        server = 'https://erp.example.com'
        def exchange(self, code, verifier):
            assert code == 'one-time-code' and verifier not in seen['url']
            digest = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
            assert digest == seen['challenge']
            return 'alice'
    def open_browser(url):
        seen['url'] = url
        params = parse_qs(urlsplit(url).fragment.split('?', 1)[1])
        port, state, seen['challenge'] = params['port'][0], params['state'][0], params['challenge'][0]
        def callback():
            with pytest.raises(HTTPError) as error:
                urlopen(f'http://127.0.0.1:{port}/callback?state=wrong&code=one-time-code', timeout=3)
            assert error.value.code == 400
            with urlopen(f'http://127.0.0.1:{port}/callback?state={state}&code=one-time-code', timeout=3) as response:
                assert response.status == 200
        thread = threading.Thread(target=callback); thread.start(); seen['thread'] = thread
        return True
    assert login_via_browser(FakeClient(), open_browser=open_browser, timeout=5) == 'alice'
    seen['thread'].join(timeout=3)
    assert not seen['thread'].is_alive()
