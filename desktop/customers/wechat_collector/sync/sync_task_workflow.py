"""在持久化任务范围内同步会话，并在确认上报后继续。"""
from datetime import datetime, timedelta, timezone
from desktop.customers.wechat_collector.collector import CollectorError, PartialSyncError
from desktop.customers.wechat_collector.sync.sync_checkpoint import SyncWindow
from desktop.customers.wechat_collector.sync.sync_task_reporting import ensure_task, report_item

_ERRORS = {'ATTACHMENT_INCOMPLETE': '附件未完成，请在附件失败记录中重试', 'READ_FAILED': '微信记录读取失败',
           'UPLOAD_FAILED': '消息上传失败', 'SYNC_FAILED': '同步未完成'}


def _coverage(first, last, status):
    if first is None:
        return '本次未读取到消息' if status == 'COMPLETE' else '消息时间未知'
    try:
        tz = timezone(timedelta(hours=8))
        start = datetime.fromtimestamp(first, tz).strftime('%Y-%m-%d %H:%M:%S')
        end = datetime.fromtimestamp(last, tz).strftime('%Y-%m-%d %H:%M:%S')
        return f'读取消息时间 {start} 至 {end}（北京时间）'
    except (OSError, ValueError, OverflowError):
        return '消息时间范围不可显示'


def sync_selected(client, drafts, checkpoints, account, chosen, since, incremental, collector, on_progress=None):
    if not chosen:
        raise CollectorError('请选择业务会话')
    with drafts.session() as draft:
        planned = []
        for session in chosen:
            window = checkpoints.plan(account, session.get('username'), since, incremental, preview=True)
            planned.append({'source_id': window.chat, 'name': session.get('display_name') or window.chat,
                            'kind': 'GROUP' if session.get('is_group') else 'PRIVATE',
                            'requested_since': window.since, 'requested_until': window.until})
        try:
            task = ensure_task(client, draft, account, planned)
        except CollectorError as exc:
            raise CollectorError('同步任务未确认，请保留原账号和会话选择后重试') from exc
        entry = draft.current()
        by_source = {session['username']: session for session in chosen}
        saved_scopes = {item['source_id']: item for item in entry['payload']['items']}
        checkpoints.select(account, list(by_source))
        ids = dict(entry.get('conversation_ids', {}))
        count, errors, details = 0, [], []

        def send(source, result):
            try:
                report_item(client, draft, task, source, result)
            except Exception as exc:
                raise CollectorError('同步结果未确认，请保留原账号和会话选择后重试') from exc

        def recovered(source, result):
            nonlocal count
            count += result['submitted_count']
            reason = _ERRORS.get(result.get('error_code'), '同步未完成') if result.get('status') != 'COMPLETE' else '同步完成'
            if result.get('status') != 'COMPLETE':
                errors.append(f"{saved_scopes[source]['name']}：{reason}")
            details.append(f"{saved_scopes[source]['name']}：已恢复上报，确认提交 {result['submitted_count']} 条；{reason}。")

        for source, item in task['server_items'].items():
            if source not in entry['remaining']:
                recovered(source, item)

        for source, result in list(entry.get('results', {}).items()):
            send(source, result)
            recovered(source, result)

        current = draft.current()
        remaining = list(current['remaining']) if current else []
        for index, source in enumerate(remaining, 1):
            item, session = saved_scopes[source], by_source[source]
            window = SyncWindow(account, source, item['requested_since'], item['requested_until'])
            if on_progress:
                on_progress(f"正在同步 {index}/{len(remaining)}：{item['name']}")
            submitted, status, error_code, error_text = 0, 'COMPLETE', None, ''
            try:
                original_post = collector.post
                original_progress = collector.on_read_progress
                collector.post = lambda payload: client.request(f"/wechat/sync-tasks/{task['id']}/items/{task['items'][source]}/batches", payload)
                if on_progress:
                    collector.on_read_progress = lambda phase, count: on_progress(f"正在同步 {index}/{len(remaining)}：{item['name']}，{phase} {count} 条")
                try:
                    submitted = collector.sync(account, session, window.since, until=window.until)
                finally:
                    collector.post = original_post
                    collector.on_read_progress = original_progress
                if collector.conversation_id is None:
                    raise CollectorError('ERP 未返回会话标识')
            except PartialSyncError as exc:
                submitted, status, error_code = exc.message_count, 'PARTIAL', 'ATTACHMENT_INCOMPLETE'
                error_text = f'附件未完成：{exc}'
                errors.append(f"{item['name']}：{exc}")
            except Exception as exc:
                status = 'FAILED'
                error_code = {'read_failed': 'READ_FAILED', 'upload_failed': 'UPLOAD_FAILED'}.get(getattr(exc, 'code', None), 'SYNC_FAILED')
                confirmed = getattr(exc, 'submitted_count', 0)
                if isinstance(confirmed, int) and not isinstance(confirmed, bool) and confirmed >= 0:
                    submitted = confirmed
                error_text = f'同步未完成：{exc}'
                errors.append(f"{item['name']}：{exc}")
            snapshot = getattr(collector, 'last_snapshot', None)
            first = snapshot.get('first') if isinstance(snapshot, dict) else None
            last = snapshot.get('last') if isinstance(snapshot, dict) else None
            if (not isinstance(first, int) or isinstance(first, bool) or not isinstance(last, int) or isinstance(last, bool)
                    or not 1 <= first <= last <= 253402300799):
                first, last = None, None
            conversation_id = getattr(collector, 'conversation_id', None)
            if status in ('COMPLETE', 'PARTIAL') and conversation_id is not None:
                draft.remember_conversation(task['key'], source, conversation_id)
                ids[source] = conversation_id
                try:
                    if not checkpoints.finish(window):
                        errors.append(f"{item['name']}：本次范围不连续，未更新续传进度")
                except Exception:
                    errors.append(f"{item['name']}：本地续传进度保存失败，下次将重新读取")
            elif status == 'PARTIAL':
                errors.append(f"{item['name']}：ERP 未返回会话标识，无法自动分析")
            result = {'expected_status': 'PENDING', 'status': status, 'submitted_count': submitted,
                      'first_message_at': first, 'last_message_at': last, 'error_code': error_code}
            send(source, result)
            count += submitted
            summary = error_text or '消息同步完成'
            details.append(f"微信账号 {account}；{item['name']}：{window.since} 至 {window.until}；已提交 {submitted} 条；{_coverage(first, last, status)}；{summary}。")
        return {'task_id': task['id'], 'count': count, 'conversation_ids': list(dict.fromkeys(ids.values())),
                'errors': errors, 'details': details}
