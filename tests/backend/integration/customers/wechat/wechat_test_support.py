"""使用正式任务批次接口准备微信业务测试数据。"""
from uuid import uuid4


def post_wechat_import(client, *, json, headers=None):
    scope = {'device_id': 'test-device', 'account': json.get('account', ''), 'items': [{
        'source_id': json.get('conversation', ''), 'name': json.get('name', ''), 'kind': json.get('kind', ''),
        'requested_since': '1970-01-01', 'requested_until': '2100-01-01T00:00:00Z'}]}
    task_headers = {**(headers or {}), 'Idempotency-Key': uuid4().hex}
    task = client.post('/api/wechat/sync-tasks', json=scope, headers=task_headers)
    if task.status_code != 201:
        return task
    data = task.json()
    return client.post(f"/api/wechat/sync-tasks/{data['id']}/items/{data['items'][0]['id']}/batches", json=json, headers=headers)
