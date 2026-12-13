"""WECHAT-01 本机网页连接的授权边界。"""
import pytest
from desktop.customers.wechat_collector.collector import CollectorError


class Client:
    def __init__(self, server): self.server, self.token = server, None
    def get(self, path): return {"username": "alice"}


def test_web_bridge_checks_origin_and_requires_bound_session():
    import json
    from urllib.error import HTTPError
    from urllib.request import Request, urlopen
    from desktop.customers.wechat_collector.web_bridge import WebBridge

    class Client:
        server = 'https://erp.example.com'
        def validate(self): pass
        def request(self, path, payload):
            assert path == '/wechat/bridge-proof'
            assert len(payload['challenge']) == 43
            return {'proof': 'signed-proof'}
        def exchange(self, code, verifier):
            assert code == 'one-time-grant' and len(verifier) >= 43
            return 'alice'
    bridge = WebBridge(Client(), lambda command, data: {'command': command, 'data': data}, port=0)
    bridge.start()
    try:
        url = f'http://127.0.0.1:{bridge.port}'
        def request(path, origin='https://erp.example.com', body=None, token=None):
            headers = {'Origin': origin}
            if token: headers['X-Collector-Session'] = token
            if body is not None: headers['Content-Type'] = 'application/json'
            req = Request(url + path, headers=headers, data=None if body is None else json.dumps(body).encode())
            with urlopen(req, timeout=3) as result: return json.load(result)
        with pytest.raises(HTTPError) as other_origin:
            request('/status', origin='https://other.example.com')
        assert other_origin.value.code == 403
        assert request('/status')['proof'] == 'signed-proof'
        with pytest.raises(HTTPError) as missing_session:
            request('/command', body={'command': 'accounts', 'data': {}})
        assert missing_session.value.code == 401
        bound = request('/bind', body={'code': 'one-time-grant'})
        assert bound['username'] == 'alice'
        assert request('/command', body={'command': 'accounts', 'data': {}}, token=bound['session']) == {'command': 'accounts', 'data': {}}
    finally:
        bridge.close()


def test_bridge_identity_rejects_a_different_erp_account(monkeypatch):
    from desktop.customers.wechat_collector import web_bridge
    revoked = []
    class Temporary:
        def __init__(self, _server): pass
        def exchange(self, _code, _verifier): return 'bob'
        def request(self, path, _data): revoked.append(path)
    monkeypatch.setattr(web_bridge, 'ErpClient', Temporary)
    existing = Client('https://erp.example.com'); existing.token = 'original'
    identity = web_bridge.BridgeIdentity(existing, 'alice')
    with pytest.raises(CollectorError, match='账号不同'): identity.exchange('code', 'a' * 64)
    assert revoked == ['/auth/logout'] and existing.token == 'original'


def test_openai_windows_and_mac_system_proxy_and_tun(monkeypatch):
    from desktop.customers.wechat_collector import openai_network as network

    calls = []
    class Proxy:
        def __init__(self, host, port, timeout):
            calls.append((host, port))
            self.sock = "connected"
        def set_tunnel(self, host, port):
            calls.append((host, port))
        def connect(self):
            pass
        def close(self):
            assert self.sock is None
    monkeypatch.setattr(network, "HTTPConnection", Proxy)
    monkeypatch.setattr(network, "proxy_bypass", lambda host: False)
    for address in ("127.0.0.1:7890", "http://127.0.0.1:7890"):
        monkeypatch.setattr(network, "getproxies", lambda: {"https": address})
        assert network.open_socket() == "connected"
        assert calls[-2:] == [("127.0.0.1", 7890), ("api.openai.com", 443)]
    monkeypatch.setattr(network, "getproxies", lambda: {})
    monkeypatch.setattr(network.socket, "create_connection", lambda target, timeout: target)
    assert network.open_socket() == ("api.openai.com", 443)
