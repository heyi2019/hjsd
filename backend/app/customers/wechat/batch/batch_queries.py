"""批量任务归属校验及列表查询。"""
from sqlalchemy import select
from app.core.errors import NotFound, PermissionDenied
from app.domain.wechat_ai import WechatBatchAnalysis, WechatBatchAnalysisItem
from .batch_output import _batch_output


def _get_batch(db, batch_id, user):
    task=db.get(WechatBatchAnalysis,batch_id)
    if task is None: raise NotFound('批量分析任务不存在')
    if not user.is_admin and task.owner_id != user.id: raise PermissionDenied('只能处理自己的分析任务')
    return task


def batch_page(db, user, unfinished, limit, before_id):
    statement = select(WechatBatchAnalysis).where(WechatBatchAnalysis.owner_id == user.id)
    if unfinished:
        statement = statement.where(select(WechatBatchAnalysisItem.id).where(
            WechatBatchAnalysisItem.batch_id == WechatBatchAnalysis.id,
            WechatBatchAnalysisItem.status.notin_(['COMPLETE', 'SKIPPED'])).exists())
    if before_id is not None:
        statement = statement.where(WechatBatchAnalysis.id < before_id)
    tasks = db.scalars(statement.order_by(WechatBatchAnalysis.id.desc()).limit(limit)).all()
    grouped = {task.id: [] for task in tasks}
    if grouped:
        items = db.scalars(select(WechatBatchAnalysisItem).where(WechatBatchAnalysisItem.batch_id.in_(grouped))
                           .order_by(WechatBatchAnalysisItem.id)).all()
        for item in items:
            grouped[item.batch_id].append(item)
    return {'items': [_batch_output(db, task, grouped[task.id]) for task in tasks],
            'next_before_id': tasks[-1].id if len(tasks) == limit else None}
