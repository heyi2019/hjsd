"""找号模型的配置读取、请求重试和 JSON 响应校验。"""
from __future__ import annotations

import json
import logging
import re
import ssl
import urllib.error
import urllib.request
from typing import Any, Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.options import OptionSet
from app.shared.team_scope import current_team
from app.settings.ai_configuration.credentials import cipher
from app.settings.ai_configuration.model_selection import CODE as AI_CONFIG_CODE, DEEPSEEK, resolve
from app.shared.ai.ai_usage import finder_event
from app.shared.ai.openai_network import URLS, open_model

logger = logging.getLogger(__name__)
LLM_MAX_ATTEMPTS = 3
DEFAULT_MAX_TOKENS = 500


class ModelReplyError(Exception):
    """只携带固定的失败说明，不带请求内容、地址或模型原文。"""


# 自然语言及训练提示中常见的联系信息和登录字段。保留“苹果微信 3500”一类预算。
_PRIVATE = re.compile(
    r"https?://[^\s，。\"}]+|[\w.+-]+@[\w.-]+|"
    r"(?:密码|口令|账号密码)\s*[:：=]?\s*[^\s，,。；;\"}]+|"
    r"(?:(?:账号|帐号|微信|QQ|VX)\s*[:：=]\s*|"
    r"(?:电话|手机号?|联系我|加我)\s*[:：=]?\s*|"
    r"(?<!安卓)(?<!苹果)(?:微信号|QQ号|VX)\s*[:：=]?\s*)[a-z0-9_+-]{4,}|"
    r"(?:\d[ -]?){7,}", re.I,
)


def mask_personal(text: str) -> str:
    return _PRIVATE.sub("…", text)


def _build_deepseek_ssl_context() -> ssl.SSLContext:
    """DeepSeek 前的网关会断连 Python urllib 默认 TLS 握手（实测 SSL EOF 约 60%）。

    锁死 TLS 1.2 + ALPN http/1.1 模拟 curl 指纹，实测成功率 10/10（默认 3/10）。
    """
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.maximum_version = ssl.TLSVersion.TLSv1_2
    context.set_alpn_protocols(["http/1.1"])
    return context


# 绕过进程继承的代理（详见 client.call_api 注释），并加固 TLS 握手避免随机 422。
_LLM_OPENER = urllib.request.build_opener(
    urllib.request.ProxyHandler({}),
    urllib.request.HTTPSHandler(context=_build_deepseek_ssl_context()),
)


def _load_llm(db: Session) -> tuple[str, str, str] | None:
    """找号、样本识别和评测复用同一配置，未指定时沿用 DeepSeek。"""
    selected = resolve(db, "finder")
    if selected:
        try:
            return cipher().decrypt(selected.secret).decode(), selected.model, selected.endpoint
        except Exception:
            logger.warning("找号模型配置解码失败")
            return None
    row = db.scalar(select(OptionSet).where(OptionSet.code == AI_CONFIG_CODE))
    if row is None or not row.description:
        return None
    try:
        api_key = cipher().decrypt(row.description.encode()).decode()
    except Exception:
        logger.warning("找号模型配置解码失败")
        return None
    return api_key, row.label or "deepseek-flash", DEEPSEEK


def call_json(
    db: Session,
    system_prompt: str,
    user_prompt: str,
    max_tokens: int = DEFAULT_MAX_TOKENS,
    validate: Callable[[dict], Any] | None = None,
    *,
    attempts: int = LLM_MAX_ATTEMPTS,
    timeout: float = 20,
    report_failure: bool = False,
    short_review: bool = False,
    review_retry: Callable[[dict | None], tuple[float, str] | None] | None = None,
) -> Any | None:
    """返回模型生成的 JSON。失败默认返回 None，复核调用可请求明确的失败说明。

    DeepSeek 偶发返回空 content（实测 5 次中 2 次），故对空响应/JSON 异常做
    短重试，最多 LLM_MAX_ATTEMPTS 次。validate 在循环内执行，格式不合格也重试。
    """
    llm = _load_llm(db)
    if llm is None:
        if report_failure:
            raise ModelReplyError("模型配置不可用")
        return None
    api_key, model, endpoint = llm
    limit_key = "max_completion_tokens" if endpoint == "https://api.openai.com/v1" else "max_tokens"
    payload_body = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        limit_key: max_tokens,
        "stream": False,
        "response_format": {"type": "json_object"},
    }
    # 只有已取得结构化证据的短批次复核使用直出。需求解析、训练和其他端点沿用原策略。
    if short_review and endpoint == DEEPSEEK and model == "deepseek-flash":
        payload_body["thinking"] = {"type": "disabled"}
    reason = "未获得模型回复"
    tried = 0
    invalid_responses = 0
    validation_errors = 0
    while attempts > 0:
        tried += 1
        attempts -= 1
        request = urllib.request.Request(
            endpoint + "/chat/completions",
            data=json.dumps(payload_body).encode(),
            method="POST",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        )
        finder_event('start', model=model)
        try:
            with open_model(request, _LLM_OPENER.open, timeout=timeout, team_id=current_team(db)) as response:
                payload = json.loads(response.read(65536))
        except Exception as error:
            finder_event('unknown')
            cause = error.reason if isinstance(error, urllib.error.URLError) else error
            if isinstance(cause, TimeoutError):
                reason = "模型请求超时"
            elif isinstance(error, (json.JSONDecodeError, UnicodeError)):
                reason = "回复格式异常"
            else:
                reason = "模型请求异常"
            if request.full_url in URLS:
                break
            if short_review and review_retry and isinstance(cause, TimeoutError):
                retry = review_retry(None)
                if retry:
                    timeout, _ = retry
                    review_retry = None
                    attempts += 1
            continue
        finder_event('response', payload)
        reason = "回复格式异常"
        try:
            if payload['choices'][0].get('finish_reason') == 'length':
                reason = "模型输出被截断"
                current_limit = payload_body[limit_key]
                payload_body[limit_key] = max(current_limit, min(current_limit * 2, 4000))
                continue
            content = payload["choices"][0]["message"]["content"]
            if not content or not content.strip():
                reason = "模型返回空回复"
                continue  # 上游偶发空响应，重试
            raw = json.loads(content)
            if not isinstance(raw, dict):
                continue
        except Exception:
            invalid_responses += 1
            continue
        # 复核纠偏与超时共用一次补试机会。复用同一模型，禁止重放的路线不追加请求。
        if short_review and review_retry and request.full_url not in URLS:
            retry = review_retry(raw)
            if retry:
                timeout, prompt = retry
                payload_body["messages"][0]["content"] = prompt
                review_retry = None
                attempts += 1
                continue
        try:
            return validate(raw) if validate else raw
        except Exception:
            validation_errors += 1
    if tried:
        logger.warning("找号模型调用失败，尝试 %d 次，解析异常 %d 次，校验异常 %d 次，%s",
                       tried, invalid_responses, validation_errors, reason)
    if report_failure:
        raise ModelReplyError(reason)
    return None
