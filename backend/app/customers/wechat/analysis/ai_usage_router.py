"""AI 获客用量汇总，只展示已记录调用和明确的未知项。"""
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from app.customers.wechat.response_schemas import AiUsage
from fastapi import APIRouter, Depends, Query
from sqlalchemy import String, case, cast, func, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.database import get_db
from app.core.security import CurrentUser, PERM_AI_SETTINGS, PERM_WECHAT_READ
from app.shared.ai.ai_usage import PRICE_VERSION
from app.domain.wechat_ai import WechatAiUsage
from app.domain.users import User
from app.settings.auth.session import require_permissions

router = APIRouter(tags=['微信 AI 用量'])


@router.get('/wechat/ai-usage', response_model=AiUsage, response_model_exclude_unset=True)
def usage_summary(
    from_date: date | None = None, to_date: date | None = None, model: str | None = None,
    before_id: int | None = Query(None, gt=0), limit: int = Query(50, ge=1, le=100),
    db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_AI_SETTINGS, PERM_WECHAT_READ),
):
    if from_date and to_date and from_date > to_date:
        raise Validation("开始日期不能晚于结束日期")
    # 在业务分组前按实际调用时间筛选，跨日重试只计算范围内的部分。
    filters = []
    if from_date:
        filters.append(WechatAiUsage.created_at >= datetime.combine(from_date, time.min))
    if to_date and to_date < date.max:
        filters.append(WechatAiUsage.created_at < datetime.combine(to_date + timedelta(days=1), time.min))
    if model:
        filters.append(WechatAiUsage.model == model.strip())
    row = db.execute(select(
        func.count(WechatAiUsage.id),
        func.coalesce(func.sum(WechatAiUsage.token_data['input'].as_integer()), 0),
        func.coalesce(func.sum(WechatAiUsage.token_data['output'].as_integer()), 0),
        func.coalesce(func.sum(WechatAiUsage.token_data['total'].as_integer()), 0),
        func.coalesce(func.sum(WechatAiUsage.token_data['cached'].as_integer()), 0),
        func.coalesce(func.sum(WechatAiUsage.duration_ms), 0),
        func.sum(WechatAiUsage.estimated_yuan),
        func.coalesce(func.sum(case((WechatAiUsage.status != 'MEASURED', 1), else_=0)), 0),
        func.coalesce(func.sum(case(((WechatAiUsage.status == 'MEASURED') & (WechatAiUsage.estimated_yuan.is_(None)), 1), else_=0)), 0),
    ).where(*filters)).one()
    group_key = func.coalesce(WechatAiUsage.operation_group, case(
        (WechatAiUsage.batch_id.is_not(None), 'batch:' + cast(WechatAiUsage.batch_id, String)),
        else_='legacy:' + cast(WechatAiUsage.id, String)))
    query = select(
        group_key.label('group_key'), func.max(WechatAiUsage.id).label('id'), func.min(WechatAiUsage.actor_id).label('actor_id'),
        func.min(WechatAiUsage.operation).label('operation'), func.min(WechatAiUsage.model).label('model'),
        func.min(WechatAiUsage.conversation_id).label('conversation_id'), func.min(WechatAiUsage.batch_id).label('batch_id'),
        func.min(WechatAiUsage.created_at).label('created_at'), func.count(WechatAiUsage.id).label('attempt_count'),
        func.sum(WechatAiUsage.token_data['input'].as_integer()).label('input'),
        func.sum(WechatAiUsage.token_data['output'].as_integer()).label('output'),
        func.sum(WechatAiUsage.token_data['total'].as_integer()).label('total'),
        func.sum(WechatAiUsage.token_data['cached'].as_integer()).label('cached'),
        func.sum(WechatAiUsage.token_data['uncached'].as_integer()).label('uncached'),
        func.sum(WechatAiUsage.duration_ms).label('duration_ms'), func.sum(WechatAiUsage.estimated_yuan).label('estimated_yuan'),
        func.sum(case((WechatAiUsage.status != 'MEASURED', 1), else_=0)).label('unknown_calls'),
        func.sum(case((WechatAiUsage.estimated_yuan.is_(None), 1), else_=0)).label('incomplete_calls'),
    ).where(*filters).group_by(group_key).order_by(func.max(WechatAiUsage.id).desc()).limit(limit + 1)
    if before_id is not None:
        query = query.having(func.max(WechatAiUsage.id) < before_id)
    records = db.execute(query).all()
    recent = records[:limit]
    actor_ids = {item.actor_id for item in recent}
    actors = dict(db.execute(select(User.id, User.display_name).where(User.id.in_(actor_ids))).all()) if actor_ids else {}
    attempts = {item.group_key: [] for item in recent}
    if attempts:
        for item in db.scalars(select(WechatAiUsage).where(*filters, group_key.in_(attempts)).order_by(WechatAiUsage.id)).all():
            key = item.operation_group or (f'batch:{item.batch_id}' if item.batch_id is not None else f'legacy:{item.id}')
            attempts[key].append({'id': item.id, 'operation': item.operation, 'model': item.model,
                                  'status': item.status, 'tokens': item.token_data,
                                  'estimated_yuan': str(item.estimated_yuan) if item.estimated_yuan is not None else None,
                                  'created_at': item.created_at.isoformat()})
    by_operation = db.execute(select(
        WechatAiUsage.operation, func.count(WechatAiUsage.id),
        func.coalesce(func.sum(WechatAiUsage.token_data['total'].as_integer()), 0),
        func.coalesce(func.sum(WechatAiUsage.duration_ms), 0),
        func.sum(WechatAiUsage.estimated_yuan),
        func.coalesce(func.sum(case((WechatAiUsage.estimated_yuan.is_(None), 1), else_=0)), 0),
    ).where(*filters).group_by(WechatAiUsage.operation)).all()
    return {
        'price_version': PRICE_VERSION,
        'next_before_id': recent[-1].id if len(records) > limit else None,
        'by_operation': [{'operation': group[0], 'calls': group[1], 'total_tokens': group[2], 'voice_duration_ms': group[3], 'estimated_yuan': str(group[4] or Decimal('0')), 'incomplete_calls': group[5]} for group in by_operation],
        'totals': {'calls': row[0], 'input_tokens': row[1], 'output_tokens': row[2], 'total_tokens': row[3],
                   'cached_tokens': row[4], 'voice_duration_ms': row[5], 'estimated_yuan': str(row[6] or Decimal('0')),
                   'unknown_calls': row[7], 'unpriced_calls': row[8]},
        'recent': [{'id': item.id, 'operation': item.operation, 'model': item.model, 'status': 'UNKNOWN' if item.unknown_calls else 'MEASURED',
                    'project': 'FINDER' if item.operation == 'FINDER' else 'ACQUISITION', 'actor_name': actors.get(item.actor_id) or f'员工 #{item.actor_id}',
                    'attempt_count': item.attempt_count, 'unknown_calls': item.unknown_calls, 'incomplete_calls': item.incomplete_calls,
                    'attempts': attempts[item.group_key],
                    'conversation_id': item.conversation_id, 'batch_id': item.batch_id, 'tokens': {'input':item.input, 'output':item.output, 'total':item.total, 'cached':item.cached, 'uncached':item.uncached} if item.total is not None else None,
                    'duration_ms': item.duration_ms, 'estimated_yuan': str(item.estimated_yuan) if item.estimated_yuan is not None else None,
                    'created_at': item.created_at.isoformat()} for item in recent],
    }
