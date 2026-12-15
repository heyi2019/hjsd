"""微信消息的模型输入选择。"""
import re

MAX_SEGMENT_MESSAGES = 200
MAX_SEGMENT_CHARACTERS = 50000


def starts_new_segment(count: int, chars: int, size: int) -> bool:
    """快照、手动分析和批量分析按相同的条数和字符数切段。"""
    return count > 0 and (count >= MAX_SEGMENT_MESSAGES or chars + size > MAX_SEGMENT_CHARACTERS)


def select_content(original, voice_status=None, transcript=None, image_status=None, recognition=None):
    """只有识别已完成的文本才能替换消息原文。"""
    if voice_status == 'COMPLETE' and transcript:
        return transcript
    if image_status == 'COMPLETE' and recognition:
        return recognition
    return original


def model_content(message, voice=None, image=None):
    return select_content(message.content, getattr(voice, 'status', None), getattr(voice, 'transcript', None),
                          getattr(image, 'status', None), getattr(image, 'recognition_text', None))


def annotate_senders(rows, conversation):
    """只按明确的来源标识区分身份，不把群成员或未知发送人认定为客户。"""
    account = re.fullmatch(r'(wxid_[A-Za-z0-9]+)_[0-9a-fA-F]{4}', conversation.account or '')
    own_id = account.group(1) if account else None
    kind = conversation.kind if conversation.kind in ('PRIVATE', 'GROUP') else 'UNKNOWN'
    result = []
    for row in rows:
        sender = row.get('sender')
        if sender == 'SYSTEM': role = 'SYSTEM'
        elif own_id and sender == own_id: role = 'SELF'
        elif kind == 'PRIVATE' and conversation.source_id and sender == conversation.source_id: role = 'COUNTERPARTY'
        elif kind == 'GROUP' and sender: role = 'GROUP_MEMBER'
        else: role = 'UNKNOWN'
        result.append({**row, 'sender_role': role, 'conversation_kind': kind})
    return result
