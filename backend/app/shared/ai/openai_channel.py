"""登录助手与 ERP 间的短期 TLS 密文交换。每台电脑同时只承接一次连接。"""
from functools import lru_cache
from secrets import token_hex
import select
import socket
from threading import Lock, Thread
import time

from redis import Redis
from redis.exceptions import RedisError

from app.core.settings import get_settings

PREFIX = "erp:openai:"
BLOCK = 128 * 1024


class LocalSlots:
    """未配置 Redis 的单进程开发服。"""
    def __init__(self):
        self.values = {}
        self.lock = Lock()

    def get(self, key):
        with self.lock:
            return self._read(key)

    def _read(self, key):
        if key in self.values and self.values[key][0] <= time.monotonic():
            del self.values[key]
        return self.values.get(key, (0, None))[1]

    def set(self, key, value, *, ex, nx=False):
        with self.lock:
            if nx and self._read(key) is not None:
                return False
            self.values[key] = (time.monotonic() + ex, value)
            return True

    def getdel(self, key):
        with self.lock:
            value = self._read(key)
            self.values.pop(key, None)
            return value

    def delete(self, *keys):
        with self.lock:
            for key in keys:
                self.values.pop(key, None)

    def scan_iter(self, match):
        with self.lock:
            return [key.encode() for key in list(self.values)
                    if key.startswith(match[:-1]) and self._read(key) is not None]


@lru_cache(maxsize=2)
def _store(url):
    return Redis.from_url(url, socket_timeout=1, socket_connect_timeout=1) if url else LocalSlots()


def store():
    settings = get_settings()
    url = settings.customer_rate_limit_redis_url.strip()
    if not url and not settings.is_development:
        raise OSError("未配置共享连接服务")
    return _store(url)


def online():
    slots = store()
    prefix = PREFIX + "seen:"
    return {key.decode()[len(prefix):]: value.decode() for key in slots.scan_iter(match=prefix + "*")
            if (value := slots.get(key.decode()))}


def exchange(device, label, ticket, data, failed, allowed):
    slots = store()
    slots.set(PREFIX + "seen:" + device, label.encode(), ex=18)
    active = slots.get(PREFIX + device) if allowed else None
    if not active or (ticket and active != ticket.encode()):
        return "", b""
    current = active.decode()
    key = PREFIX + current
    # 上一帧尚未消费时施加背压，避免快速返回的大图片丢帧。
    if data and not failed:
        deadline = time.monotonic() + 2
        while not slots.set(key + ":in", data, ex=15, nx=True):
            if time.monotonic() >= deadline:
                failed = True
                break
            time.sleep(0.01)
    if failed:
        slots.set(key + ":stop", b"1", ex=15)
        return "", b""
    return current, slots.getdel(key + ":out") or b""


def _pump(slots, device, ticket, peer):
    key = PREFIX + ticket
    incoming, outgoing, stop = key + ":in", key + ":out", key + ":stop"
    deadline = time.monotonic() + 135
    try:
        with peer:
            peer.settimeout(5)
            while time.monotonic() < deadline and not slots.get(stop):
                if data := slots.getdel(incoming):
                    peer.sendall(data)
                if slots.get(outgoing):
                    time.sleep(0.02)
                    continue
                if select.select([peer], [], [], 0.04)[0]:
                    chunk = peer.recv(BLOCK)
                    if not chunk:
                        break
                    slots.set(outgoing, chunk, ex=15)
    except (OSError, RedisError):
        pass
    finally:
        try:
            slots.delete(incoming, outgoing, stop)
            if slots.get(PREFIX + device) == ticket.encode():
                slots.delete(PREFIX + device)
        except RedisError:
            pass


def connect(device):
    slots = store()
    ticket = token_hex(24)
    if not slots.set(PREFIX + device, ticket.encode(), ex=145, nx=True):
        raise OSError("电脑正在处理其他请求")
    client, peer = socket.socketpair()
    Thread(target=_pump, args=(slots, device, ticket, peer), daemon=True).start()
    return client
