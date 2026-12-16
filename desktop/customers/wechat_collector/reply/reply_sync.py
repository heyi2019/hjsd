"""智能回复专用的单会话同步，独立于网页批量同步范围。"""
from datetime import datetime, timedelta, timezone
from hashlib import sha256

from desktop.customers.wechat_collector.collector import Collector, CollectorError
from desktop.customers.wechat_collector.sync.session_directory import is_business_session
from desktop.customers.wechat_collector.sync.sync_checkpoint import SyncCheckpointStore
from desktop.customers.wechat_collector.sync.sync_task_drafts import SyncTaskDraftStore
from desktop.customers.wechat_collector.sync.sync_task_workflow import sync_selected
from desktop.customers.wechat_collector.transport import run_wxkit


def _skip_media(*_args):
    # 回复只同步消息和媒体占位，不读取附件原件。
    pass


def sync_reply(client, row, current, runner=run_wxkit):
    source = row.get('source_id')
    account = row.get('account')
    chat = {'username': source, 'display_name': row['name'], 'is_group': row['kind'] == 'GROUP'}
    if not row.get('can_manage') or not account or not is_business_session(chat):
        raise CollectorError('请重新选择可维护的业务会话。')
    drafts = SyncTaskDraftStore.for_client(client)
    checkpoints = SyncCheckpointStore.for_client(client)
    scope = sha256(f'{drafts.scope}:reply:{row["id"]}'.encode()).hexdigest()
    drafts = SyncTaskDraftStore(drafts.path.with_name('reply-sync-drafts.json'), scope)
    checkpoints = SyncCheckpointStore(checkpoints.path, scope)
    tz = timezone(timedelta(hours=8))
    today = datetime.now(tz).date()
    since = today - timedelta(days=6)
    if row.get('last_message_at'):
        since = max(since, min(today, datetime.fromtimestamp(row['last_message_at'], tz).date()))
    with drafts.session() as draft:
        recovering = bool(draft.current())
    # 恢复旧回执的截止时间早于本次点击，必须再读取一次。
    for _ in range(2 if recovering else 1):
        if not current():
            raise CollectorError('会话已切换，已停止生成。')
        collector = Collector(runner, None, voice_handler=_skip_media, image_handler=_skip_media)
        result = sync_selected(client, drafts, checkpoints, account, [chat], since.isoformat(), True, collector)
        if result['errors'] or result['conversation_ids'] != [row['id']]:
            raise CollectorError('同步未完成或会话不一致，未调用 AI。请检查微信登录及同步历史。')
    if not collector.last_snapshot or not collector.last_snapshot['last']:
        raise CollectorError('本机未读到近期消息，未调用 AI。请检查微信账号和聊天记录。')
    return collector.last_snapshot['last']
