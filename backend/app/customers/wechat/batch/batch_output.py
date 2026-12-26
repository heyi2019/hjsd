"""批量分析任务和处理进度的响应装配。"""
from sqlalchemy import select
from app.domain.wechat_ai import WechatBatchAnalysisItem


def _batch_item_output(item):
    return {'conversation_id':item.conversation_id,'status':item.status,'processed':item.processed,'total':item.total,'cursor':item.cursor,'max_message_id':item.max_message_id}

def _batch_status(statuses):
    return 'COMPLETE' if not statuses or statuses <= {'COMPLETE', 'SKIPPED'} else 'RUNNING' if statuses & {'PENDING', 'RUNNING', 'SYNTHESIZING'} else 'PARTIAL'


def _batch_output(db, task, items=None):
    if items is None:
        items=db.scalars(select(WechatBatchAnalysisItem).where(WechatBatchAnalysisItem.batch_id==task.id).order_by(WechatBatchAnalysisItem.id)).all()
    statuses={i.status for i in items}
    status = _batch_status(statuses)
    return {'id':task.id,'status':status,'items':[_batch_item_output(i) for i in items], 'rule_snapshot':task.rule_snapshot}


def _process_output(db, task, item, compact):
    if not compact:
        return _batch_output(db, task)
    statuses = set(db.scalars(select(WechatBatchAnalysisItem.status).where(WechatBatchAnalysisItem.batch_id == task.id).distinct()).all())
    return {'id': task.id, 'status': _batch_status(statuses), 'item': _batch_item_output(item) if item else None}
