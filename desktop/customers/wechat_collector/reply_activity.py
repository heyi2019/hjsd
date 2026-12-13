"""展示已同步会话及其关联客户，不推断微信当前焦点。"""


def identity(row):
    return row['id'], row.get('owner_id'), row['account'], row.get('source_id')


def recent_activity(previous, rows, synced_ids, since):
    stamps = {identity(row): row.get('last_message_at') or 0 for row in previous}
    changed = []
    for row in rows:
        if not row['can_manage'] or row['id'] not in synced_ids or not row.get('source_id'):
            continue
        stamp = row.get('last_message_at') or 0
        if stamp > max(since, stamps.get(identity(row), 0)):
            changed.append(row)
    return sorted(changed, key=lambda row: row['last_message_at'], reverse=True)


def preview_key(row):
    if not row['can_manage'] or not row.get('customer_ids'):
        return None
    return identity(row), row['kind'], row['name'], tuple(sorted(row['customer_ids']))


def customer_summary(cards, limit=10):
    if cards['items']:
        card = cards['items'][0]
        name = ' '.join(card['name'].split())
        short = name if len(name) <= limit else name[:limit - 1] + '…'
        summary = f"{card['customer_no']} {short}"
        if len(cards['items']) > 1:
            summary += f" 等{len(cards['items'])}位"
        return summary
    return '已关联' if cards['linked'] else '待关联'


def recent_label(row, cards=None, *, compact=False):
    kind = '群' if row['kind'] == 'GROUP' else '私'
    name = ' '.join(row['name'].split())
    short = name if len(name) <= 6 else name[:5] + '…'
    label = f"{kind} {short} #{row['id']}"
    if compact or not row['can_manage'] or 'customer_ids' not in row:
        return label
    if not row['customer_ids']:
        return label + ' · 待关联'
    return label + ' · ' + (customer_summary(cards, limit=5) if cards else '已关联')


def activity_label(row, cards):
    kind = '群' if row['kind'] == 'GROUP' else '私'
    name = row['name'][:12]
    summary = customer_summary(cards) if cards else '查看会话'
    return f"新消息 · {kind} {name} #{row['id']}\n{summary}"
