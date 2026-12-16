"""仅向 OpenAI 建连，助手不接收任意目标、模型密钥或明文请求。"""
from base64 import b64decode, b64encode
from http.client import HTTPConnection, HTTPException
from secrets import token_hex
from select import select
import socket
import ssl
import sys
from threading import Event, Thread
from time import monotonic
from urllib.parse import urlsplit
from urllib.request import getproxies, proxy_bypass

from desktop.customers.wechat_collector.collector import CollectorError
from desktop.customers.wechat_collector.sync.drafts import DraftStore

HOST = "api.openai.com"
PATH = "/wechat/openai-network/exchange"


def open_socket():
    # urllib 在 Windows 读取 Internet 设置，macOS 使用系统网络设置。TUN 由系统路由处理。
    proxy = getproxies().get("https")
    if not proxy or proxy_bypass(HOST):
        return socket.create_connection((HOST, 443), timeout=5)
    endpoint = urlsplit(proxy if "://" in proxy else "http://" + proxy)
    if endpoint.scheme != "http" or not endpoint.hostname or endpoint.username or endpoint.password:
        raise OSError("仅支持免认证 HTTP 系统代理或 TUN")
    conn = HTTPConnection(endpoint.hostname, endpoint.port or 80, timeout=5)
    conn.set_tunnel(HOST, 443)
    try:
        conn.connect()
        stream, conn.sock = conn.sock, None
        return stream
    finally:
        conn.close()


def preference(client, enabled=None):
    base = DraftStore.for_client(client)
    store = DraftStore(base.path.with_name("openai-network.json"), base.scope)
    if enabled is None and not store.path.exists():
        return None
    with store._locked():
        values = store._read()
        if enabled is not None:
            if enabled:
                values[store.scope] = token_hex(32)
            else:
                values.pop(store.scope, None)
            store._write(values)
        return values.get(store.scope)


class OpenAINetwork:
    def __init__(self, client, identity):
        self.client = client
        self.identity = identity
        self.stop = Event()
        self.status = "检测中"
        Thread(target=self.run, daemon=True, name="openai-network").start()

    def exchange(self, ticket="", data=b"", failed=False):
        return self.client.request(PATH, {
            "identity": self.identity, "platform": "Windows" if sys.platform == "win32" else "macOS",
            "ticket": ticket, "data": b64encode(data).decode(), "failed": failed,
        })

    def transfer(self, response):
        ticket = response["ticket"]
        self.status = "连接中"
        deadline = monotonic() + 135
        try:
            with open_socket() as stream:
                while not self.stop.is_set() and monotonic() < deadline and response.get("ticket") == ticket:
                    outbound = b64decode(response["data"], validate=True)
                    if outbound:
                        stream.sendall(outbound)
                    incoming = b""
                    if select([stream], [], [], 0.12)[0]:
                        incoming = stream.recv(128 * 1024)
                        if not incoming:
                            break
                    response = self.exchange(ticket, incoming)
        except (OSError, HTTPException, ValueError):
            self.status = "连接中断"
            if not self.stop.is_set():
                self.exchange(ticket, failed=True)
            raise

    def run(self):
        check_at = 0
        while not self.stop.is_set():
            try:
                if monotonic() >= check_at:
                    with open_socket() as raw, ssl.create_default_context().wrap_socket(raw, server_hostname=HOST):
                        check_at = monotonic() + 60
                if self.stop.is_set():
                    break
                response = self.exchange()
                if response.get("ticket"):
                    self.transfer(response)
                    continue
                status = "已就绪" if response.get("approved") else "待授权或云端模式"
                self.status = f"{response.get('device', '')} · {status}"
                self.stop.wait(2 if response.get("approved") else 5)
            except (OSError, HTTPException, ValueError, CollectorError):
                check_at = 0
                self.status = "未连接，请检查登录和代理"
                self.stop.wait(10)
