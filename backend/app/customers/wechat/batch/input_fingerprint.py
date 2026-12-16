"""自动分析使用的可流式、无聊天原文的输入快照。"""
from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Iterable, Mapping
from typing import Any

from app.customers.wechat.analysis.analysis_input import MAX_SEGMENT_CHARACTERS, MAX_SEGMENT_MESSAGES, starts_new_segment

SNAPSHOT_VERSION = 1
_MAX_INTEGER = (1 << 63) - 1
_DIGEST = re.compile(r'^[0-9a-f]{64}$')
_SEGMENT_DOMAIN = b'wechat-analysis-segment-v1\0'
_FINGERPRINT_DOMAIN = b'wechat-analysis-input-v1\0'


class FingerprintInputError(ValueError):
    """输入不满足快照要求；错误不包含聊天内容或凭据。"""


def _encoded_row(row: Mapping[str, Any], previous_id: int) -> tuple[int, int, bytes]:
    if not isinstance(row, Mapping):
        raise FingerprintInputError('分析输入格式无效')
    message_id, sender, sent_at, content = (row.get(name) for name in ('id', 'sender', 'sent_at', 'content'))
    if (type(message_id) is not int or not previous_id < message_id <= _MAX_INTEGER
            or type(sent_at) is not int or not 0 < sent_at <= _MAX_INTEGER
            or not isinstance(sender, str) or not sender or len(sender) > 128 or not isinstance(content, str)):
        raise FingerprintInputError('分析输入的消息标识、时间或内容无效')
    size = len(content)
    if size > MAX_SEGMENT_CHARACTERS:
        raise FingerprintInputError('单条消息过长，无法分析')
    try:
        data = json.dumps([message_id, sender, sent_at, content], ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    except (UnicodeError, ValueError) as exc:
        raise FingerprintInputError('分析输入包含无法编码的内容') from exc
    return message_id, size, len(data).to_bytes(8, 'big') + data


def build_snapshot(rows: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    """单次遍历升序消息，结果仅保留分段边界与摘要，不保留原文。"""
    segments: list[dict[str, Any]] = []
    fingerprint = hashlib.sha256(_FINGERPRINT_DOMAIN)
    segment = hashlib.sha256(_SEGMENT_DOMAIN)
    count = chars = previous_id = total = 0

    def flush() -> None:
        nonlocal segment, count, chars
        digest = segment.digest()
        segments.append({'end_id': previous_id, 'count': count, 'digest': digest.hex()})
        fingerprint.update(previous_id.to_bytes(8, 'big'))
        fingerprint.update(count.to_bytes(4, 'big'))
        fingerprint.update(digest)
        segment = hashlib.sha256(_SEGMENT_DOMAIN)
        count = chars = 0

    for row in rows:
        message_id, size, encoded = _encoded_row(row, previous_id)
        if starts_new_segment(count, chars, size):
            flush()
        segment.update(encoded)
        count += 1
        chars += size
        total += 1
        previous_id = message_id
    if count:
        flush()
    return {'version': SNAPSHOT_VERSION, 'total': total, 'max_message_id': previous_id,
            'segments': segments, 'fingerprint': fingerprint.hexdigest()}


def _valid_segment(value: Any, previous_id: int = 0) -> bool:
    return (isinstance(value, dict) and set(value) == {'end_id', 'count', 'digest'}
            and type(value['end_id']) is int and previous_id < value['end_id'] <= _MAX_INTEGER
            and type(value['count']) is int and 0 < value['count'] <= MAX_SEGMENT_MESSAGES
            and isinstance(value['digest'], str) and bool(_DIGEST.fullmatch(value['digest'])))


def _valid_snapshot(value: Any) -> bool:
    if not isinstance(value, dict) or set(value) != {'version', 'total', 'max_message_id', 'segments', 'fingerprint'}:
        return False
    if (type(value['version']) is not int or value['version'] != SNAPSHOT_VERSION
            or type(value['total']) is not int or value['total'] < 0
            or type(value['max_message_id']) is not int or not 0 <= value['max_message_id'] <= _MAX_INTEGER
            or not isinstance(value['segments'], list) or not isinstance(value['fingerprint'], str)
            or not _DIGEST.fullmatch(value['fingerprint'])):
        return False
    previous_id = total = 0
    for segment in value['segments']:
        if not _valid_segment(segment, previous_id):
            return False
        previous_id = segment['end_id']
        total += segment['count']
    return total == value['total'] and previous_id == value['max_message_id']


def snapshot_matches(rows: Iterable[Mapping[str, Any]], snapshot: Any) -> bool:
    """旧版、损坏或输入变化均不匹配，不能用于跳过分析。"""
    if not _valid_snapshot(snapshot):
        return False
    try:
        return build_snapshot(rows) == snapshot
    except FingerprintInputError:
        return False


def segment_matches(rows: Iterable[Mapping[str, Any]], segment: Any) -> bool:
    """校验即将送模型的单段与创建任务时的对应分段完全一致。"""
    if not _valid_segment(segment):
        return False
    try:
        candidate = build_snapshot(rows)['segments']
    except FingerprintInputError:
        return False
    return len(candidate) == 1 and candidate[0] == segment
