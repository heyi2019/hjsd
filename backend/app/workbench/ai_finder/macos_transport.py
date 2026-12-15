"""macOS 虚拟网卡断连时，仅为选号站公开查询重新解析并建立 HTTPS 连接。"""
from http.client import HTTPSConnection
from ipaddress import IPv4Address, IPv4Network
import json
import socket
import ssl
import subprocess
import sys
import time
from urllib.parse import urlsplit

HOST = "kejinlianmeng.com"
_FAKE_IPS = IPv4Network("198.18.0.0/15")
_PATHS = {"/api/misc/home/game", "/api/account/goods/lists", "/api/account/goods/detail",
          "/api/account/game/servers", "/api/game/v2/goods/filter"}
_cached = None


def eligible(request, error):
    url = urlsplit(request.full_url)
    cause = getattr(error, "reason", error)
    if (sys.platform != "darwin" or url.scheme != "https" or url.netloc != HOST or url.path not in _PATHS
            or not isinstance(cause, (ssl.SSLEOFError, ConnectionResetError, TimeoutError))):
        return False
    try:
        return IPv4Address(socket.gethostbyname(HOST)) in _FAKE_IPS
    except OSError:
        return False


def _addresses():
    global _cached
    cached = _cached
    if cached and time.monotonic() < cached[0]:
        return cached[1], cached[2]
    source = subprocess.check_output(
        ["/usr/sbin/ipconfig", "getifaddr", "en0"], timeout=2, text=True, stderr=subprocess.DEVNULL,
    ).strip()
    source = (str(IPv4Address(source)), 0)
    resolver = HTTPSConnection("223.5.5.5", timeout=3, source_address=source)
    try:
        resolver.request("GET", f"/resolve?name={HOST}&type=A", headers={"Accept": "application/dns-json"})
        response = resolver.getresponse()
        if response.status != 200:
            raise OSError("DNS unavailable")
        result = json.loads(response.read(16384))
        answers = result.get("Answer", []) if isinstance(result, dict) else []
    finally:
        resolver.close()
    if not isinstance(answers, list):
        raise OSError("Invalid DNS response")
    addresses = []
    ttl = 120
    for answer in answers:
        if isinstance(answer, dict) and answer.get("type") == 1:
            ip = IPv4Address(str(answer.get("data")))
            if ip.is_global and not ip.is_multicast:
                addresses.append(str(ip))
                ttl = min(ttl, int(str(answer.get("TTL", 0))))
    if not addresses:
        raise OSError("No public address")
    _cached = (time.monotonic() + ttl, source, tuple(addresses))
    return source, addresses


def read_public_query(request, limit):
    global _cached
    source, addresses = _addresses()
    for address in addresses[:2]:
        conn = HTTPSConnection(HOST, timeout=4)
        try:
            with socket.create_connection((address, 443), timeout=4, source_address=source) as sock:
                conn.sock = ssl.create_default_context().wrap_socket(sock, server_hostname=HOST)
                conn.request("POST", request.selector, request.data, dict(request.header_items()))
                response = conn.getresponse()
                if response.status != 200:
                    break
                raw = response.read(limit)
                return raw
        except ssl.SSLCertVerificationError:
            raise
        except OSError:
            continue
        finally:
            conn.close()
    _cached = None
    raise OSError("Site unavailable")
