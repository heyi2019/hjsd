"""微信分析按需读取识别文本和汇总时间，避免加载媒体二进制。"""
from collections.abc import Iterator, Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.customers.wechat.analysis.analysis_input import MAX_SEGMENT_CHARACTERS, model_content, starts_new_segment
from app.domain.wechat import WechatConversation, WechatMessage
from app.domain.wechat_ai import WechatAnalysis, WechatImage, WechatVoice


def message_segments(db: Session, messages: Sequence[WechatMessage]) -> Iterator[list[dict]]:
    """按调用方的消息顺序产出分段，批量任务每次只消费首段。"""
    ids = [message.id for message in messages]
    voice_rows = select(WechatVoice.message_id, WechatVoice.status, WechatVoice.transcript)
    image_rows = select(WechatImage.message_id, WechatImage.status, WechatImage.recognition_text)
    voices = {row.message_id: row for row in db.execute(voice_rows.where(WechatVoice.message_id.in_(ids)))}
    images = {row.message_id: row for row in db.execute(image_rows.where(WechatImage.message_id.in_(ids)))}
    segment = []
    chars = 0
    for message in messages:
        content = model_content(message, voices.get(message.id), images.get(message.id))
        size = len(content)
        if starts_new_segment(len(segment), chars, size):
            yield segment
            segment = []
            chars = 0
        if size > MAX_SEGMENT_CHARACTERS:
            raise Validation("单条消息过长，无法分析")
        segment.append({"id": message.id, "sender": message.sender, "sent_at": message.sent_at, "content": content})
        chars += size
    if segment:
        yield segment


def synthesis_inputs(
    db: Session, conversation: WechatConversation, parts: Sequence[WechatAnalysis], max_message_id: int,
) -> list[dict]:
    """一次读取任务范围内的发送时间，按各段真实消息归并，避免超长 IN 列表。"""
    statement = select(WechatMessage.id, WechatMessage.sent_at).where(
        WechatMessage.conversation_id == conversation.id, WechatMessage.id <= max_message_id,
    ).execution_options(yield_per=1000)
    timestamps = {mid: sent_at for mid, sent_at in db.execute(statement)}
    inputs = []
    for part in parts:
        times = [timestamps[mid] for mid in part.message_ids if mid in timestamps]
        inputs.append({
            "summary": part.summary, "evidence_ids": part.evidence_ids, "lead_data": part.lead_data,
            "start_time": min(times, default=None), "end_time": max(times, default=None),
            "conversation_kind": conversation.kind,
        })
    inputs.sort(key=lambda part: (part["end_time"] or 0, part["start_time"] or 0))
    return inputs
