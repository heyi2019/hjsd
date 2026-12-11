"""安全定位选中消息的原始图片。"""
from pathlib import Path, PurePosixPath, PureWindowsPath
import tempfile
import time
from desktop.customers.wechat_collector.collector import CollectorError


def image_original(account, chat, source_id, runner):
    return attachment_bytes(account, chat, source_id, runner)


def recognized_image(data):
    valid = data.startswith((b'\x89PNG\r\n\x1a\n', b'\xff\xd8\xff', b'GIF87a', b'GIF89a')) or (data.startswith(b'RIFF') and data[8:12] == b'WEBP')
    if not valid or len(data) > 8 * 1024 * 1024:
        raise CollectorError('图片仍为加密格式、不支持或超过 8 MiB')
    return data


def image_bytes(account, chat, source_id, runner):
    return recognized_image(image_original(account, chat, source_id, runner)[1])


def attachment_bytes(account, chat, source_id, runner, confirm=None):
    args = ['messages', 'attachments', '--wxid', account, '--chat', chat, '--server-id', str(source_id)]
    report = runner([*args, '--json'])
    attachment = (report.get('attachment') or {}) if isinstance(report, dict) else {}
    if attachment.get('status') == 'unavailable' and attachment.get('reason') == 'resource_database':
        try:
            runner(['keys', 'sync', '--wxid', account, '--db', 'message/message_resource.db', '--reuse-local', '--no-interactive', '--json'])
            for attempt in range(3):
                if attempt:
                    time.sleep(0.25)
                report = runner([*args, '--json'])
                attachment = (report.get('attachment') or {}) if isinstance(report, dict) else {}
                if attachment.get('status') != 'unavailable' or attachment.get('reason') != 'resource_database':
                    break
        except CollectorError as exc:
            raise CollectorError('图片资源数据库不可读取，请检查媒体密钥', code='resource_database') from exc
        if attachment.get('status') == 'unavailable' and attachment.get('reason') == 'resource_database':
            raise CollectorError('图片资源数据库不可读取，请检查媒体密钥', code='resource_database')
    files = [x for x in attachment.get('files', []) if x.get('role') == 'original']
    status = attachment.get('status')
    if status not in ('located', 'candidate') or len(files) != 1:
        if status == 'missing' and attachment.get('reason') == 'resource_record':
            raise CollectorError('本地资源索引未找到该消息，附件未获取', code='resource_missing')
        raise CollectorError('附件无法唯一定位')
    path = files[0].get('relative_path')
    if not isinstance(path, str) or not path or PurePosixPath(path).is_absolute() or PureWindowsPath(path).is_absolute() or '..' in PurePosixPath(path.replace('\\', '/')).parts:
        raise CollectorError('附件路径无效')
    name = PurePosixPath(path.replace('\\', '/')).name
    if status == 'candidate' and (confirm is None or not confirm(name)):
        raise CollectorError('附件归属待人工确认')
    with tempfile.TemporaryDirectory(prefix='heijin-attachment-') as folder:
        target = Path(folder) / 'attachment'
        runner([*args, '--file', path, '--out', str(target), '--json'])
        if not target.is_file() or target.stat().st_size > 64 * 1024 * 1024:
            raise CollectorError('附件不存在或超过 64 MiB')
        return name, target.read_bytes()
