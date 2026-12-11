"""持久化后上报同步任务，响应丢失时复用原任务和结果。"""
from desktop.customers.wechat_collector.collector import CollectorError


def ensure_task(client, draft, account, items):
    entry = draft.prepare(account, items)
    response = client.request('/wechat/sync-tasks', entry['payload'], extra_headers={'Idempotency-Key': entry['key']})
    if not isinstance(response, dict) or not isinstance(response.get('id'), int) or isinstance(response.get('id'), bool) or response['id'] <= 0:
        raise CollectorError('ERP 同步任务响应无效，请重试')
    if response.get('account') != account or response.get('device_id') != entry['payload']['device_id']:
        raise CollectorError('ERP 同步任务来源不一致，请核对')
    rows = response.get('items')
    if not isinstance(rows, list) or any(not isinstance(row, dict) or not isinstance(row.get('source_id'), str)
            or not isinstance(row.get('id'), int) or isinstance(row.get('id'), bool) or row['id'] <= 0 for row in rows):
        raise CollectorError('ERP 同步任务范围无效，请核对')
    mapping = {row['source_id']: row['id'] for row in rows}
    if len(mapping) != len(rows) or len(set(mapping.values())) != len(rows) or set(mapping) != {item['source_id'] for item in entry['payload']['items']}:
        raise CollectorError('ERP 同步任务范围不一致，请核对')
    draft.mark_task(entry['key'], response['id'])
    return {'id': response['id'], 'key': entry['key'], 'items': mapping,
            'server_items': {row['source_id']: row for row in rows}}


def report_item(client, draft, task, source, result):
    item_id = task['items'].get(source)
    if item_id is None:
        raise CollectorError('同步结果不属于任务范围')
    draft.stage(task['key'], source, result)
    response = client.request(f"/wechat/sync-tasks/{task['id']}/items/{item_id}?compact=true", result, method='PUT')
    rows = None
    if isinstance(response, dict) and type(response.get('id')) is int and response['id'] == task['id']:
        rows = [response['item']] if 'item' in response else response.get('items')
    matches = [row for row in rows if isinstance(row, dict) and row.get('id') == item_id and row.get('source_id') == source] if isinstance(rows, list) else []
    fields = ('status', 'submitted_count', 'first_message_at', 'last_message_at', 'error_code')
    if len(matches) != 1 or any(matches[0].get(field) != result[field] for field in fields):
        raise CollectorError('ERP 同步结果未确认，请重试')
    draft.ack(task['key'], source, result)
