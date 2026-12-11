"""wxkit 会话读取及范围受控的 ERP 同步。"""
from datetime import date, datetime
from urllib.parse import urlsplit


class CollectorError(Exception):
    """采集、授权范围或同步失败。"""
    def __init__(self, message, code=None, submitted_count=0):
        super().__init__(message)
        self.code = code
        self.submitted_count = submitted_count


class PartialSyncError(CollectorError):
    """消息已归档，但部分附件未完成；调用方仍可分析已归档消息。"""

    def __init__(self, message_count, failures):
        self.message_count = message_count
        super().__init__(f"已提交 {message_count} 条消息，{len(failures)} 个附件未完成：" + '；'.join(failures))


def validate_server_url(url):
    value = url.strip().rstrip('/')
    parts = urlsplit(value)
    if parts.username or parts.password or parts.query or parts.fragment or parts.path or not parts.hostname:
        raise CollectorError('请输入 ERP 服务器地址，不要包含路径或凭据')
    if parts.scheme != 'https' and not (parts.scheme == 'http' and parts.hostname in ('localhost', '127.0.0.1', '::1')):
        raise CollectorError('ERP 地址必须使用 HTTPS')
    return value


class Collector:
    def __init__(self, runner, post, page_size=2000, voice_handler=None, image_handler=None, attachment_handler=None, attachment_ledger=None, on_read_progress=None):
        if not 1 <= page_size <= 2000:
            raise ValueError('分页大小必须为 1 至 2000')
        self.runner = runner
        self.post = post
        self.page_size = page_size
        self.voice_handler = voice_handler
        self.image_handler = image_handler
        self.attachment_handler = attachment_handler
        self.attachment_ledger = attachment_ledger
        self.on_read_progress = on_read_progress
        self.conversation_id = None
        self.last_snapshot = None

    def _handler(self, kind):
        return self.voice_handler if kind == 'voice' else self.image_handler if kind == 'image' else self.attachment_handler

    def retry_attachment(self, entry):
        account, chat, source, kind, target = (entry.get(k) for k in ('account', 'chat', 'source_id', 'kind', 'target_id'))
        if entry.get('status') != 'FAILED' or not isinstance(target, int) or isinstance(target, bool) or target <= 0:
            raise CollectorError('缺少 ERP 消息映射，请重新同步该会话')
        handler = self._handler(kind)
        if not handler: raise CollectorError('缺少附件处理组件')
        try:
            handler(account, chat, source, target)
        except Exception as exc:
            if self.attachment_ledger:
                self.attachment_ledger.failed(account, chat, source, kind, target, exc.code if getattr(exc, 'code', None) in ('resource_missing', 'resource_database') else 'handler_failed')
            raise
        if self.attachment_ledger:
            self.attachment_ledger.resolved(account, chat, source, kind)
        return True

    def preview(self, account, conversation, since, *, until=None):
        return self.sync(account, conversation, since, until=until, _preview=True)

    def sync(self, account, conversation, since, *, until=None, _preview=False):
        self.conversation_id = None
        self.last_snapshot = None
        date.fromisoformat(since)
        chat = conversation.get('username')
        if not account or not isinstance(chat, str) or not chat:
            raise CollectorError('请先选择账号和业务会话')
        if until is None:
            end = datetime.now().astimezone().isoformat(timespec='seconds')
        else:
            try:
                parsed_end = datetime.fromisoformat(until)
                if parsed_end.tzinfo is None or parsed_end.utcoffset() is None:
                    raise ValueError
            except (ValueError, TypeError) as exc:
                raise CollectorError('同步截止时间无效') from exc
            end = until

        def read_snapshot(phase):
            messages = []
            seen = set()
            offset = 0
            while True:
                try:
                    result = self.runner(['messages', 'list', '--wxid', account, '--chat', chat, '--since', since, '--until', end, '--tz', '+08:00', '--limit', str(self.page_size), '--offset', str(offset), '--json'])
                except CollectorError as exc:
                    raise CollectorError(str(exc), code='read_failed') from exc
                if not isinstance(result, dict) or not isinstance(result.get('messages'), list):
                    raise CollectorError('微信消息返回格式异常', code='read_failed')
                if result.get('skipped_shards'):
                    raise CollectorError('有微信数据库分片无法读取，本次停止同步', code='read_failed')
                page = result['messages']
                for item in page:
                    source = str(item.get('server_id') or '')
                    if source in ('', '0') or source in seen:
                        raise CollectorError('消息标识缺失或重复，本次停止同步', code='read_failed')
                    if item.get('chat_username') != chat:
                        raise CollectorError('消息不属于所选会话，本次停止同步', code='read_failed')
                    sender = item.get('sender_username') or ('SYSTEM' if item.get('msg_type') == 'system' else None)
                    if not isinstance(item.get('create_time'), int) or not sender:
                        raise CollectorError('消息时间或发送人缺失，本次停止同步', code='read_failed')
                    seen.add(source)
                    messages.append({'server_id': source, 'sent_at': item['create_time'], 'sender': sender, 'kind': str(item.get('msg_type') or 'other'), 'content': str(item.get('content') or '')})
                offset += len(page)
                if self.on_read_progress:
                    self.on_read_progress(phase, len(messages))
                # 旧版 wxkit 会将请求上限截断为 500，满 500 时必须继续探测下一页。
                if len(page) < self.page_size and len(page) != 500:
                    return messages

        messages = read_snapshot('读取')
        if messages != read_snapshot('复核'):
            raise CollectorError('同步期间消息发生变化，请重新同步', code='read_failed')
        timestamps = [message['sent_at'] for message in messages]
        self.last_snapshot = {'count': len(messages), 'first': min(timestamps, default=None), 'last': max(timestamps, default=None)}
        if _preview:
            return self.last_snapshot
        base = {'account': account, 'conversation': chat, 'name': conversation.get('display_name') or chat, 'kind': 'GROUP' if conversation.get('is_group') else 'PRIVATE'}
        failures = []
        for index in range(0, max(len(messages), 1), 500):
            batch = messages[index:index + 500]
            try:
                response = self.post({**base, 'messages': batch})
            except Exception as exc:
                raise CollectorError(f'同步中断，已确认提交 {index} 条；重新同步会重试，请检查服务端状态', code='upload_failed', submitted_count=index) from exc
            result_id = response.get('id') if isinstance(response, dict) else None
            mapping = response.get('message_ids') if isinstance(response, dict) else None
            expected_ids = {msg['server_id'] for msg in batch}
            if (type(result_id) is not int or result_id <= 0
                    or (self.conversation_id is not None and self.conversation_id != result_id)
                    or not isinstance(mapping, dict) or set(mapping) != expected_ids
                    or any(type(value) is not int or value <= 0 for value in mapping.values())
                    or len(set(mapping.values())) != len(mapping)):
                raise CollectorError(f'ERP 回执不完整或不一致，已确认提交 {index} 条；请重新同步并检查服务端状态',
                                     code='upload_failed', submitted_count=index)
            self.conversation_id = result_id
            for msg in batch:
                if msg['kind'] not in ('voice', 'image', 'video', 'file'):
                    continue
                target = mapping.get(msg['server_id'])
                handler = self._handler(msg['kind'])
                if not handler or not target:
                    if self.attachment_ledger:
                        self.attachment_ledger.failed(account, chat, msg['server_id'], msg['kind'], None, 'missing_mapping')
                    failures.append(f"{msg['server_id']}（{msg['kind']}：缺少组件或映射）")
                    continue
                try:
                    handler(account, chat, msg['server_id'], target)
                except Exception as exc:
                    if self.attachment_ledger:
                        self.attachment_ledger.failed(account, chat, msg['server_id'], msg['kind'], target, exc.code if getattr(exc, 'code', None) in ('resource_missing', 'resource_database') else 'handler_failed')
                    failures.append(f"{msg['server_id']}（{msg['kind']}：{str(exc)}）")
                else:
                    if self.attachment_ledger:
                        self.attachment_ledger.resolved(account, chat, msg['server_id'], msg['kind'])
        if failures:
            raise PartialSyncError(len(messages), failures)
        return len(messages)
