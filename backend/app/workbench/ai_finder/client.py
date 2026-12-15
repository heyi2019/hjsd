"""选号站公开接口客户端：签名 + HTTP 调用，仅依赖 core（纯技术）。

签名算法对齐 yxjyzh.com 前端：
  sign = 取位( MD5( MD5(排序参数串) + token ) + os + version )
不硬编码业务域名；base URL 由配置项 website_url 解析出的 origin 派生，
实际接口域名为选号站固定的 api host（从 website_url 无法推导时用默认值）。
"""
from __future__ import annotations

from copy import deepcopy
from functools import lru_cache
import hashlib
import json
import http.client
import subprocess
from threading import Lock
from time import monotonic
import urllib.error
import urllib.parse
import urllib.request
from urllib.parse import urlsplit

from . import macos_transport

SIGN_OS = "webapp"
SIGN_VERSION = "2.10.11"
# 选号站前端把这些公开接口挂在 api host 上；website_url 仅提供账号标识。
DEFAULT_API_ORIGIN = "https://kejinlianmeng.com"
TIMEOUT_SECONDS = 12
GAME_DIRECTORY = "/api/misc/home/game"
DIRECTORY_TIMEOUT_SECONDS = 35
DIRECTORY_TTL_SECONDS = 600
MAX_RESPONSE_BYTES = 2 * 1024 * 1024


class FinderUpstreamError(Exception):
    """上游接口不可用或返回异常；由 service 层归一化为友好提示。"""


def dict_rows(value: object) -> list[dict]:
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def _md5(value: str) -> str:
    return hashlib.md5(value.encode()).hexdigest()


def build_sign(params: dict, token: str = "", os_name: str = SIGN_OS, version: str = SIGN_VERSION) -> str:
    """复现选号站签名，参数与真实请求逐字节一致。"""
    parts: list[str] = []
    for key in sorted(params):
        if key in ("image", "file"):
            continue
        value = params[key]
        if isinstance(value, (dict, list)):
            parts.append(f"{key}={json.dumps(value, ensure_ascii=False, separators=(',', ':'))}")
        else:
            parts.append(f"{key}={value}")
    joined = ",".join(parts)
    digest = _md5(_md5(joined) + token)
    mixed = _md5(digest + os_name + version)
    digits = [ch for ch in mixed if ch.isdigit()]
    letters = [ch for ch in reversed(mixed) if ch.isalpha()]
    first_digit = digits[0] if digits else "8"
    first_letter = letters[0] if letters else "b"
    return f"{first_digit}{mixed[1]}{mixed[3]}{mixed[7]}{mixed[15]}{first_letter}{mixed[31]}"


def account_id_from_url(website_url: str) -> str:
    """从 https://yxjyzh.com/#/game/nnOv?id=1 解析账号标识 nnOv。"""
    try:
        fragment = urlsplit(website_url).fragment
        path = fragment.lstrip("/")
        segments = path.split("?")[0].split("/")
        if len(segments) >= 2 and segments[0] == "game" and segments[1]:
            return segments[1]
    except (ValueError, AttributeError):
        pass
    return ""


class _GameDirectory:
    """同一站点和账号的并发搜索共用一次目录请求，失败不续期。"""

    def __init__(self, origin: str, account_id: str) -> None:
        self.origin = origin
        self.account_id = account_id
        self.lock = Lock()
        self.payload: dict | None = None
        self.expires = 0.0

    def load(self) -> dict:
        with self.lock:
            if self.payload is None or monotonic() >= self.expires:
                result = _request(GAME_DIRECTORY, {"account_id": self.account_id}, self.origin)
                data = result.get("data")
                games = data.get("list") if isinstance(data, dict) else None
                if (result.get("success") is False or result.get("status") not in (None, 0, "0")
                        or not isinstance(games, list) or not games
                        or not all(isinstance(g, dict) and str(g.get("id")).isdigit()
                                   and isinstance(g.get("title"), str) and g["title"].strip() for g in games)):
                    raise FinderUpstreamError("选号站游戏目录不可用，请稍后重试")
                self.payload = result
                self.expires = monotonic() + DIRECTORY_TTL_SECONDS
            return deepcopy(self.payload)


_directory = lru_cache(maxsize=16)(_GameDirectory)


def call_api(path: str, params: dict, api_origin: str = DEFAULT_API_ORIGIN) -> dict:
    origin = api_origin.rstrip("/") or DEFAULT_API_ORIGIN
    if path == GAME_DIRECTORY and params.keys() == {"account_id"} and params["account_id"]:
        return _directory(origin, params["account_id"]).load()
    return _request(path, params, origin)


def _request(path: str, params: dict, origin: str) -> dict:
    """发起签名 POST 调用，返回已解析的 JSON；上游异常统一抛 FinderUpstreamError。"""
    payload = dict(params)
    payload["timestamp"] = int(__import__("time").time())
    payload["sign"] = build_sign(payload)
    body = json.dumps(payload).encode()
    timeout = DIRECTORY_TIMEOUT_SECONDS if path == GAME_DIRECTORY else TIMEOUT_SECONDS
    request = urllib.request.Request(
        origin + path,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0",
            "x-os": SIGN_OS,
            "x-ver": SIGN_VERSION,
            "Referer": "https://yxjyzh.com/",
        },
    )
    # 显式绕过进程继承的 HTTP(S)_PROXY：选号站为公网直连，宿主代理（如本地
    # socks5）对该域名的 TLS 握手会 EOF；且代理环境不应决定业务接口的可用性。
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        try:
            with opener.open(request, timeout=timeout) as response:
                raw = response.read(MAX_RESPONSE_BYTES)
        except OSError as error:
            if not macos_transport.eligible(request, error):
                raise
            raw = macos_transport.read_public_query(request, MAX_RESPONSE_BYTES)
        data = json.loads(raw)
    except urllib.error.HTTPError as error:
        raise FinderUpstreamError(f"选号站返回 HTTP {error.code}，请稍后重试") from None
    except (OSError, http.client.HTTPException, subprocess.SubprocessError) as error:
        if isinstance(error, TimeoutError) or isinstance(getattr(error, "reason", None), TimeoutError):
            target = "游戏目录" if path == GAME_DIRECTORY else "查询"
            raise FinderUpstreamError(f"选号站{target}响应超时，请稍后重试") from None
        raise FinderUpstreamError("选号站连接中断，请稍后重试") from None
    except (ValueError, UnicodeError):
        raise FinderUpstreamError("选号站返回的数据异常，请稍后重试") from None
    if not isinstance(data, dict):
        raise FinderUpstreamError("选号站返回的数据异常，请稍后重试")
    return data
