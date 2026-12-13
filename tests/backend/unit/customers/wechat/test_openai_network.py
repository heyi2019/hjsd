"""OPENAI-01 桌面助手系统代理和 TUN 连接。"""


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
