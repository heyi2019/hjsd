"""在本机将微信标题与已同步会话比对，不把 OCR 文本当成身份凭证。"""
import re
import unicodedata
from typing import NamedTuple


def title_key(name):
    return ''.join(unicodedata.normalize('NFKC', name).split())


def contact_uid(row):
    """仅使用已确认私信的对方标识，账号目录名可能带四位后缀。"""
    source, account = row.get('source_id'), row.get('account')
    if (row.get('kind') == 'PRIVATE' and isinstance(account, str) and account
            and isinstance(source, str) and re.fullmatch(r'wxid_[a-zA-Z0-9]+', source)
            and source != re.sub(r'_[a-fA-F0-9]{4}$', '', account) and source != account):
        return source
    return None


def candidates(title, rows):
    key = title_key(title)
    group = re.fullmatch(r'(.+)\([0-9]+\)', key)
    return [row for row in rows if key and (title_key(row['name']) == key or
            (group and row['kind'] == 'GROUP' and title_key(row['name']) == group[1]))]


class ChatMatch(NamedTuple):
    rows: list
    uid: str | None = None
    ambiguous: bool = False
    account: str | None = None
    group: bool = False
    contact_name: str | None = None


def resolve_chat(title, rows, directories):
    """先用本机已加载的私信核对来源账号和 UID，重名时保留人工选择。"""
    named = candidates(title, rows)
    key = title_key(title)
    sources = {(account, item.get('username'), bool(item.get('is_group'))): item['display_name']
               for account, sessions in directories if account
               for item in sessions if key and title_key(item.get('display_name') or '') == key}
    if len(sources) > 1:
        return ChatMatch(named, ambiguous=True)
    if not sources:
        return ChatMatch(named)
    (account, source, group), contact_name = sources.popitem()
    uid = contact_uid(dict(account=account, source_id=source, kind='GROUP' if group else 'PRIVATE'))
    if not uid:
        return ChatMatch([row for row in named if (row['kind'] == 'GROUP') == group], group=group)
    exact = [row for row in rows if row.get('account') == account and contact_uid(row) == uid]
    return ChatMatch(exact, uid, len(named) > 1 or any(row not in exact for row in named),
                     account, contact_name=contact_name)


def title_directory(client):
    """分批加载有权查看的会话，分页期间列表变化时不推断唯一性。"""
    rows = {}
    total = None
    while True:
        page = client.get(f'/wechat/conversations?limit=500&offset={len(rows)}')
        if total is None:
            total = page['total']
        start = len(rows)
        rows.update((row['id'], row) for row in page['items'])
        if total != page['total'] or len(rows) - start != len(page['items']) or not page['items'] or len(rows) >= total:
            break
    return {'items': list(rows.values()), 'total': total if total == page['total'] else -1}


def pasted_matches(client, rows, text) -> tuple[list, bool]:
    """粘贴完整 UID 时仅匹配私信标识。其余文字先按名称判重，未命中才查正文。"""
    text = text.strip()
    if not text or len(text) > 2048:
        return [], False
    uid = re.fullmatch(r'wxid_[a-zA-Z0-9]+', text)
    named = ([row for row in rows if contact_uid(row) == text] if uid
             else candidates(text, rows) if text.isprintable() else [])
    if uid or named:
        allowed = [row for row in named if row['can_manage']]
        return allowed, len(named) == len(allowed) == 1
    matches = message_matches(client, rows, text)
    return matches, len(matches) == 1


def message_matches(client, rows, text):
    """仅由用户主动匹配触发。只从 ERP 取最近会话，剪贴板内容不进请求和日志。"""
    needle = text.strip()
    if not 8 <= len(needle) <= 2048:
        return []
    recent = sorted((row for row in rows if row['can_manage']),
                    key=lambda row: row.get('last_message_at') or 0, reverse=True)
    matches = []
    for row in recent[:5]:
        page = client.get(f"/wechat/conversations/{row['id']}/messages?order=desc&limit=20")
        if any(msg['kind'] == 'text' and (msg.get('content') or '').strip() == needle
               for msg in page['items']):
            matches.append(row)
    return matches


def header_title(frame):
    """Adapted from Jev's extract_chat_title (MIT, see licenses/JEV_CHAT_NOTICE.txt).

    Swift 返回窗口内的点坐标。只合并左上同一行的相邻文本，群人数留给 candidates 处理。
    """
    width = frame['width']
    blocks = [b for b in frame['blocks'] if b['text'].strip()
              and b['text'].strip() not in ('搜索', 'Search', '折叠聊天', '折叠的群聊')
              # 微信标题栏右上角的“…”菜单是独立 UI 块，紧邻标题时会被并入导致整帧判为不完整。
              # 纯省略号块不是标题内容；真正被截断的标题是“业务群…”这种文字+省略号同块，仍由完整性判断拦住。
              and not re.fullmatch(r'[\.…·]{2,}', b['text'].strip())
              and not re.fullmatch(r'\d{1,2}:\d{2}(:\d{2})?', b['text'].strip())]
    starts = [b for b in blocks if b['x'] < width * 0.66 and b['y'] < 34]
    if not starts:
        return '', 0
    top = min(b['y'] for b in starts)
    band = sorted((b for b in blocks if abs(b['y'] - top) < 8), key=lambda b: b['x'])
    keep = [band[0]]
    for b in band[1:]:
        prev = keep[-1]
        if b['x'] - prev['x'] - prev['width'] > 1.5 * max(prev['height'], b['height']):
            if b['x'] < width * 0.75:
                return '', 0
            break
        keep.append(b)
    if any(b.get('clipped') for b in keep):
        return '', 0
    return ' '.join(b['text'].strip() for b in keep), min(b['confidence'] for b in keep)
