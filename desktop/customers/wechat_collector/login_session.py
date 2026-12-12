"""采集助手登录恢复；凭据由系统安全存储持有。"""
import hashlib

from desktop.customers.wechat_collector.collector import CollectorError, validate_server_url


def remember_login(vault, client, username):
    username = username.strip()
    if not username or not isinstance(client.token, str) or not client.token:
        raise CollectorError('登录信息不完整')
    vault.save({'server': validate_server_url(client.server), 'username': username, 'token': client.token})


def restore_login(vault, client_factory):
    value = vault.load()
    if value is None:
        return None
    if (not isinstance(value, dict) or set(value) != {'server', 'username', 'token'}
            or not all(isinstance(value[key], str) and value[key].strip() for key in ('server', 'username'))
            or not isinstance(value['token'], str)):
        raise CollectorError('保存的登录信息无效，请重新登录')
    server = validate_server_url(value['server'])
    username = value['username'].strip()
    if not value['token']:
        return None
    client = client_factory(server)
    client.token = value['token']
    try:
        result = client.get('/auth/me')
    except CollectorError as exc:
        if exc.code == 'auth_expired':
            vault.save({**value, 'token': ''})
            raise CollectorError('登录已过期，请重新登录', code='auth_expired') from exc
        raise
    if not isinstance(result, dict) or result.get('username') != username:
        vault.save({**value, 'token': ''})
        raise CollectorError('保存的登录账号与 ERP 不一致，请重新登录')
    client.draft_scope = hashlib.sha256((client.server + '\0' + username).encode()).hexdigest()
    return client, username


def server_from_launch(arguments):
    """仅接收网页传来的服务器地址，不接收账号、令牌或聊天内容。"""
    from urllib.parse import parse_qs, urlsplit
    candidates = [value for value in arguments if isinstance(value, str) and value.startswith('yiyouxuan-wechat:')]
    if len(candidates) != 1 or len(candidates[0]) > 2048: return None
    try:
        link = urlsplit(candidates[0])
        params = parse_qs(link.query, strict_parsing=True, max_num_fields=1)
        if link.scheme != 'yiyouxuan-wechat' or link.netloc != 'open' or link.path not in ('', '/') or link.fragment or set(params) != {'server'} or len(params['server']) != 1:
            return None
        return validate_server_url(params['server'][0])
    except (CollectorError, ValueError):
        return None
