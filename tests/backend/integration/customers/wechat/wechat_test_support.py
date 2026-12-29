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


def grant_viewer_conversation_access(client, admin, *, export=False):
    """跨归属读取的用例显式授权；仅导出用例再开启导出。"""
    permissions = ["wechat.read", "wechat.read.all"]
    if export:
        permissions.append("wechat.export")
    response = client.put("/api/roles/VIEWER", headers=admin,
                          json={"name": "微信查看测试", "permissions": permissions})
    assert response.status_code == 200, response.text
