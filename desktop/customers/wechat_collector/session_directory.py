"""合并本机微信会话及联系人，供员工手动选择。"""
from desktop.customers.wechat_collector.collector import CollectorError

SYSTEM_SESSIONS = {
    'brandsessionholder', 'brandservicesessionholder', '@placeholder_foldgroup',
    'filehelper', 'weixin', 'fmessage', 'newsapp', 'medianote', 'floatbottle',
    'qmessage', 'tmessage', 'qqmail', 'mphelper', 'cmb4008205555',
}


def is_unsupported_group(item):
    username = item.get('username', '')
    return isinstance(username, str) and username.lower().endswith('@qy_g')


def is_business_session(item):
    username = item.get('username', '')
    return (isinstance(username, str) and bool(username) and not username.lower().startswith('gh_')
            and username.lower() not in SYSTEM_SESSIONS
            and item.get('kind') not in {'official', 'system'} and not is_unsupported_group(item))


def session_directory(account, sessions, runner, page_size=2000):
    if not 1 <= page_size <= 2000:
        raise ValueError('分页大小无效')
    result = [item for item in sessions if is_business_session(item)]
    existing = {item.get('username') for item in result}
    labels, seen, offset = {}, set(), 0
    while True:
        page = runner(['contacts', 'list', '--wxid', account, '--limit', str(page_size), '--offset', str(offset), '--json'])
        if not isinstance(page, list) or len(page) > page_size:
            raise CollectorError('微信联系人标签返回格式异常')
        for item in page:
            if not isinstance(item, dict) or not isinstance(item.get('username'), str) or not item['username'] or not isinstance(item.get('labels'), list) or any(not isinstance(label, str) for label in item['labels']):
                raise CollectorError('微信联系人标签返回格式异常')
            username = item['username']
            if not is_business_session(item):
                continue
            if username in seen:
                raise CollectorError('微信联系人标签分页重复，请重试')
            seen.add(username)
            if username in existing:
                labels[username] = item['labels']
            elif item.get('kind') in ('person', 'group'):
                result.append({'username': username, 'display_name': item.get('display_name') or username,
                               'is_group': item['kind'] == 'group', 'contact_only': True})
                existing.add(username)
                labels[username] = item['labels']
        offset += len(page)
        # 兼容将请求限制为 500 条的旧版 wxkit，满 500 条时再探测下一页。
        if len(page) < page_size and len(page) != 500:
            return result, labels
        if offset >= 100000:
            raise CollectorError('微信联系人数量超过标签读取上限')
