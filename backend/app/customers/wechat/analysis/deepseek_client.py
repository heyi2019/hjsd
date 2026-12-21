"""DeepSeek 请求、错误和上下文内用量观察。"""
import json
import ssl
from contextlib import contextmanager
from contextvars import ContextVar
from urllib.request import HTTPSHandler, ProxyHandler, build_opener

from app.shared.ai.openai_network import open_model


_context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
_context.load_default_certs()
_context.minimum_version = ssl.TLSVersion.TLSv1_2
_context.maximum_version = ssl.TLSVersion.TLSv1_2
_context.set_alpn_protocols(['http/1.1'])
_OPENER = build_opener(ProxyHandler({}), HTTPSHandler(context=_context))
_team = ContextVar('wechat_ai_team', default=None)
_usage_observer = ContextVar('wechat_usage_observer', default=None)


@contextmanager
def observe_usage(observer, team_id=None):
    scope = _team.set(team_id)
    token = _usage_observer.set(observer)
    try:
        yield
    finally:
        _usage_observer.reset(token)
        _team.reset(scope)


class AnalysisError(ValueError):
    """分析或转写失败；错误不包含凭据及聊天内容。"""


def request_model(request, open_request):
    if open_request is None:
        def open_request(req, timeout):
            return open_model(req, _OPENER.open, timeout=timeout, team_id=_team.get())
    observer = _usage_observer.get()
    if observer: observer('start', None)
    try:
        with open_request(request, timeout=45) as response:
            result = json.loads(response.read(1024 * 1024))
    except Exception as exc:
        if observer: observer('unknown', None)
        raise AnalysisError("模型请求失败，请检查配置后重试") from exc
    if observer: observer('response', result)
    return result
