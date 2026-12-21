"""AI 调用计量：按操作分组，逐次独立持久化外部请求。"""
from contextlib import contextmanager
from contextvars import ContextVar
from decimal import Decimal
from uuid import uuid4

from sqlalchemy.orm import Session

from app.shared.team_scope import inherit_team
from app.domain.wechat_ai import WechatAiUsage

PRICE_VERSION = 'deepseek-2026-12-11-peak'
RATES = {'deepseek-flash': ('0.04', '2', '8'), 'deepseek-v4-pro': ('0.30', '9', '27')}
_observer = ContextVar('ai_usage_observer', default=None)


def token_usage(response):
    usage = response.get('usage') if isinstance(response, dict) else None
    if not isinstance(usage, dict): return None
    prompt, completion, total = (usage.get(key) for key in ('prompt_tokens', 'completion_tokens', 'total_tokens'))
    if any(type(x) is not int or x < 0 for x in (prompt, completion, total)) or total != prompt + completion: return None
    cached, uncached = usage.get('prompt_cache_hit_tokens'), usage.get('prompt_cache_miss_tokens')
    if type(cached) is not int or type(uncached) is not int or cached < 0 or uncached < 0 or cached + uncached != prompt:
        cached = uncached = None
    return {'input': prompt, 'output': completion, 'total': total, 'cached': cached, 'uncached': uncached}


def estimate_cost(model, usage):
    rates = RATES.get(model)
    if not rates or not usage or usage['cached'] is None or usage['uncached'] is None: return None
    hit, miss, output = map(Decimal, rates)
    return ((Decimal(usage['cached']) * hit + Decimal(usage['uncached']) * miss + Decimal(usage['output']) * output) / Decimal(1_000_000)).quantize(Decimal('0.00000001'))


def make_observer(db, *, actor_id, operation, model=None, conversation_id=None, batch_id=None, operation_group=None):
    group = operation_group or (f'batch:{batch_id}' if batch_id is not None else f'op:{uuid4().hex}')
    current = None
    def observer(event, response, request_model=None):
        nonlocal current
        with Session(bind=db.get_bind()) as independent, independent.begin():
            inherit_team(db, independent)
            if event == 'start':
                item = WechatAiUsage(actor_id=actor_id, operation=operation, operation_group=group, model=request_model or model, conversation_id=conversation_id, batch_id=batch_id, status='PENDING')
                independent.add(item); independent.flush(); current = item.id
                return
            item = independent.get(WechatAiUsage, current)
            if item is None: raise RuntimeError('用量记录不存在')
            item.status = 'UNKNOWN'
            if event != 'response': return
            if operation == 'VOICE':
                duration = response.get('duration_ms') if isinstance(response, dict) else None
                if type(duration) is int and 0 < duration <= 120000:
                    item.duration_ms = duration
                    item.estimated_yuan = (Decimal(duration) * Decimal('0.78') / Decimal(3600000)).quantize(Decimal('0.00000001'))
                    item.price_version = PRICE_VERSION; item.status = 'MEASURED'
                return
            usage = token_usage(response)
            if usage is not None:
                item.token_data = usage
                item.estimated_yuan = estimate_cost(item.model, usage)
                item.price_version = PRICE_VERSION if item.estimated_yuan is not None else None
                item.status = 'MEASURED'
    return observer


@contextmanager
def finder_usage(db, actor_id):
    token = _observer.set(make_observer(db, actor_id=actor_id, operation='FINDER'))
    try: yield
    finally: _observer.reset(token)


def finder_event(event, response=None, model=None):
    observer = _observer.get()
    if observer: observer(event, response, model)
