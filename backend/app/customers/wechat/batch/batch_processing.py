"""同一任务只运行一次推理，模型调用期间不占用进度行锁。"""
from contextlib import contextmanager

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode
from app.domain.wechat_ai import WechatBatchAnalysisItem

# 双整数 advisory lock 的第一位为本模块独立命名空间，事务结束自动释放。
_BATCH_NAMESPACE = 0x57424149


def claim_next(db: Session, batch_id: int, retry_failed: bool):
    if not db.scalar(select(func.pg_try_advisory_xact_lock(_BATCH_NAMESPACE, batch_id))):
        raise Conflict("任务正在处理中，请稍后刷新", code=ErrorCode.WECHAT_ANALYSIS_IN_PROGRESS,
                       details={"task_id": batch_id})
    statuses = ["PENDING", "RUNNING", "SYNTHESIZING"]
    if retry_failed:
        statuses.append("FAILED")
    return db.scalar(select(WechatBatchAnalysisItem).where(
        WechatBatchAnalysisItem.batch_id == batch_id, WechatBatchAnalysisItem.status.in_(statuses),
    ).order_by(WechatBatchAnalysisItem.id).limit(1).execution_options(populate_existing=True))


def _progress(item):
    return (item.batch_id, item.conversation_id, item.status, item.cursor, item.processed, item.total,
            item.max_message_id, item.part_ids, item.summary_analysis_id, item.input_snapshot, item.analysis_model)


def accept_batch_model(item, model):
    if item.input_snapshot is None:
        return True
    if item.analysis_model is None:
        item.analysis_model = model
    return item.analysis_model == model


@contextmanager
def model_call(db: Session, item: WechatBatchAnalysisItem, model: str):
    """成功和失败均在回写前重新核对进度，防止覆盖并行更正。"""
    before = _progress(item)
    try:
        yield
    finally:
        current = db.scalar(select(WechatBatchAnalysisItem).where(
            WechatBatchAnalysisItem.id == item.id,
        ).with_for_update().execution_options(populate_existing=True))
        if current is None or _progress(current) != before:
            raise Conflict("分析进度已变化，请刷新任务", code=ErrorCode.WECHAT_ANALYSIS_IN_PROGRESS,
                           details={"task_id": before[0]})
        if not accept_batch_model(current, model):
            raise Conflict("分析模型已变化，请重新发起任务")
