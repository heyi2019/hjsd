"""微信分析请求的用量观察上下文。"""
from contextlib import contextmanager

from app.customers.wechat.analysis.deepseek_client import observe_usage
from app.shared.ai.ai_usage import make_observer
from app.shared.team_scope import current_team


@contextmanager
def record_usage(db, *, actor_id, operation, model, conversation_id=None, batch_id=None):
    observer = make_observer(db, actor_id=actor_id, operation=operation, model=model, conversation_id=conversation_id, batch_id=batch_id)
    with observe_usage(observer, current_team(db)):
        yield
