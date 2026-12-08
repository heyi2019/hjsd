"""AI 找号图片代理：签发短期签名 URL + 服务端代拉选号站图片。

为什么需要代理：
- 生产 nginx 的 CSP 限制 `img-src 'self'`，浏览器无法直连外部图片域名；
- `<img>` 请求无法携带 Authorization header，常规鉴权端点会返回 401；
- 选号站图片服务器可能校验 Referer，浏览器直连带的是 ERP 域名。

做法：search/detail 把外部图片 URL 换成本模块签发的同源 URL（HMAC 覆盖
URL 与过期时间），代理端点校验签名后由服务端带选号站 Referer 拉取图片。
签名只由后端产生，且只接受公网 http(s) 地址，避免端点沦为开放 SSRF 代理。
"""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import time
import urllib.error
import urllib.parse
import urllib.request

from app.core.settings import get_settings

TTL_SECONDS = 3600
MAX_IMAGE_BYTES = 5 * 1024 * 1024
FETCH_TIMEOUT_SECONDS = 12
UPSTREAM_REFERER = "https://yxjyzh.com/"


def _proxy_path() -> str:
    return f"{get_settings().api_prefix.rstrip('/')}/ai-finder/image"


def _signature(url: str, expires: int, secret: str) -> str:
    return hmac.new(
        secret.encode("utf-8"),
        f"{expires}:{url}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def signed_url(url: str | None) -> str | None:
    """把选号站图片 URL 转成同源代理 URL；空值原样返回。"""
    if not url:
        return None
    expires = int(time.time()) + TTL_SECONDS
    secret = get_settings().jwt_secret_key
    query = urllib.parse.urlencode({
        "url": url,
        "exp": expires,
        "sig": _signature(url, expires, secret),
    })
    return f"{_proxy_path()}?{query}"


def _is_public_http_url(url: str) -> bool:
    """只放公网 http(s)；字面量内网/环回地址一律拒绝（域名由签名保证来源）。"""
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return False
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return False
    try:
        address = ipaddress.ip_address(parts.hostname)
    except ValueError:
        return True
    return not (
        address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_reserved
        or address.is_multicast
    )


def verify(url: str, expires: int, signature: str) -> None:
    """校验签名、有效期与地址合法性；任一不满足抛 ValueError。"""
    if expires < int(time.time()):
        raise ValueError("图片链接已过期")
    expected = _signature(url, expires, get_settings().jwt_secret_key)
    if not hmac.compare_digest(expected, signature):
        raise ValueError("图片链接无效")
    if not _is_public_http_url(url):
        raise ValueError("图片地址不允许访问")


def _detect_image_type(data: bytes) -> str | None:
    """按文件头识别图片类型，不信任上游 Content-Type（可能是 octet-stream）。"""
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith(b"BM"):
        return "image/bmp"
    if data[4:8] == b"ftyp":
        return "image/avif"
    return None


def fetch(url: str) -> tuple[bytes, str]:
    """服务端代拉图片，返回 (字节, 实际图片类型)。失败抛 ValueError。"""
    request = urllib.request.Request(
        url,
        headers={"Referer": UPSTREAM_REFERER, "User-Agent": "Mozilla/5.0"},
        method="GET",
    )
    # 与选号站 API 调用一致：显式绕过进程继承的代理端口，避免 TLS 握手 EOF。
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=FETCH_TIMEOUT_SECONDS) as response:
            data = response.read(MAX_IMAGE_BYTES + 1)
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise ValueError(f"图片加载失败：{error}") from None
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError("图片过大")
    content_type = _detect_image_type(data)
    if content_type is None:
        raise ValueError("上游返回的不是可识别的图片")
    return data, content_type
