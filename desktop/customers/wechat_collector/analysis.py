"""按 ERP 配置驱动持久化的批量分析任务。"""
from desktop.customers.wechat_collector.collector import CollectorError


def _only_stale_terminal_items(task):
    items = task.get('items')
    return (task.get('status') == 'PARTIAL' and isinstance(items, list) and bool(items)
            and all(isinstance(item, dict) and item.get('status') in ('COMPLETE', 'SKIPPED', 'STALE') for item in items)
            and any(item.get('status') == 'STALE' for item in items))


def _merge_progress(client, previous, response):
    if not isinstance(response, dict):
        raise CollectorError('分析任务响应异常，请在 ERP 核对')
    if 'item' not in response:
        if response.get('id') != previous.get('id') or not isinstance(response.get('items'), list):
            raise CollectorError('分析任务响应异常，请在 ERP 核对')
        return response  # 兼容尚未支持精简回执的 ERP。
    task_id, item, status = response.get('id'), response.get('item'), response.get('status')
    if type(task_id) is not int or task_id != previous.get('id') or status not in ('RUNNING', 'COMPLETE', 'PARTIAL'):
        raise CollectorError('分析任务回执异常，请在 ERP 核对')
    def refresh():
        full = client.get(f'/wechat/batch-analyses/{task_id}')
        if not isinstance(full, dict) or type(full.get('id')) is not int or full['id'] != task_id or not isinstance(full.get('items'), list):
            raise CollectorError('分析任务状态无法确认，请在 ERP 核对')
        return full
    if item is None:
        return refresh()
    fields = ('conversation_id', 'processed', 'total', 'cursor', 'max_message_id')
    if (not isinstance(item, dict) or any(type(item.get(field)) is not int or item[field] < 0 for field in fields)
            or item['conversation_id'] == 0 or item['processed'] > item['total'] or item['cursor'] > item['max_message_id']
            or item.get('status') not in ('PENDING', 'RUNNING', 'SYNTHESIZING', 'COMPLETE', 'SKIPPED', 'FAILED', 'STALE')):
        raise CollectorError('分析任务分项回执异常，请在 ERP 核对')
    items = previous.get('items')
    if not isinstance(items, list) or any(not isinstance(row, dict) for row in items) or sum(row.get('conversation_id') == item['conversation_id'] for row in items) != 1:
        raise CollectorError('分析任务范围不一致，请在 ERP 核对')
    updated = [item if row.get('conversation_id') == item['conversation_id'] else row for row in items]
    states = {row.get('status') for row in updated}
    local_status = 'COMPLETE' if not states or states <= {'COMPLETE', 'SKIPPED'} else 'RUNNING' if states & {'PENDING', 'RUNNING', 'SYNTHESIZING'} else 'PARTIAL'
    if local_status != status:
        # 其他客户端可能同时处理了分项；重新读取完整状态，避免遗漏失败或重复执行。
        return refresh()
    return {**previous, 'status': status, 'items': updated}


def _drive(client, task, on_progress, retry_failed, automatic=False):
    task_id = task.get('id')
    if not isinstance(task_id, int) or task_id <= 0:
        raise CollectorError('批量分析任务标识无效')
    for _ in range(10000):
        if on_progress:
            on_progress(task)
        status = task.get('status')
        failed = any(x.get('status') == 'FAILED' for x in task.get('items', []))
        if status == 'COMPLETE' or (status in ('PARTIAL', 'FAILED') and not (retry_failed and failed)):
            return task
        if status not in ('PENDING', 'RUNNING', 'PARTIAL', 'FAILED'):
            raise CollectorError(f'分析任务 {task_id} 状态异常，请在 ERP 查看')
        previous = task
        try:
            payload = {'retry_failed': True} if retry_failed else {}
            if automatic:
                response = client.request(f'/wechat/batch-analyses/{task_id}/process?compact=true', payload, extra_headers={'X-Wechat-Automatic':'true'})
            else:
                response = client.request(f'/wechat/batch-analyses/{task_id}/process?compact=true', payload)
            task = _merge_progress(client, previous, response)
        except CollectorError as exc:
            raise CollectorError(f'分析任务 {task_id} 中断，请在 ERP 查看并重试') from exc
        if task == previous:
            raise CollectorError(f'分析任务 {task_id} 无进展，请在 ERP 查看')
    raise CollectorError(f'分析任务 {task_id} 未结束，请在 ERP 继续')


def run_batch_analysis(client, conversation_ids, on_progress=None, draft_store=None):
    if not conversation_ids or not client.get('/wechat/analysis-settings').get('auto_enabled'):
        return None
    ids = list(dict.fromkeys(conversation_ids))
    key = draft_store.prepare(ids) if draft_store else None
    task_id = draft_store.task_id(ids) if draft_store else None
    if task_id:
        task = client.get(f'/wechat/batch-analyses/{task_id}')
    else:
        try:
            headers = {'X-Wechat-Automatic':'true'}
            if key: headers['Idempotency-Key'] = key
            task = client.request('/wechat/batch-analyses', {'conversation_ids': ids}, extra_headers=headers)
        except CollectorError as exc:
            if exc.code == 'analysis_in_progress':
                if draft_store: draft_store.finish(ids, key)
                raise
            raise CollectorError('分析任务可能已创建，请勿重复启动，使用恢复未完成分析检查') from exc
        if isinstance(task, dict) and task.get('status') == 'UP_TO_DATE' and task.get('id') is None:
            items = task.get('items')
            if items != []:
                raise CollectorError('自动分析结果无法确认，请在 ERP 核对')
            if draft_store: draft_store.finish(ids, key)
            return task
        if draft_store:
            if not isinstance(task.get('id'), int) or task['id'] <= 0:
                raise CollectorError('分析任务响应缺少标识，保留草稿以便重试')
            draft_store.mark_task(ids, key, task['id'])
    result = _drive(client, task, on_progress, False, automatic=True)
    if draft_store and (result.get('status') == 'COMPLETE' or _only_stale_terminal_items(result)):
        draft_store.finish(ids, key)
    return result


def resume_batch_analysis(client, task_id, on_progress=None, draft_store=None):
    result = _drive(client, client.get(f'/wechat/batch-analyses/{task_id}'), on_progress, True)
    if draft_store and _only_stale_terminal_items(result):
        # 已失效任务不会继续调用模型；解除本机草稿，后续周期按新内容创建任务。
        draft_store.finish_task(task_id)
    if draft_store and result.get('status') == 'COMPLETE':
        # 只能清除已记录同一任务 ID 的草稿；未知响应不可通过创建接口探测，
        # 以免把一次人工恢复意外变成新建分析任务。
        draft_store.finish_task(task_id)
    return result
