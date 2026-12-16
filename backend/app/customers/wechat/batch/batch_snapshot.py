"""流式读取自动分析实际输入，不加载语音或图片二进制。"""
from itertools import groupby
from sqlalchemy import select

from app.customers.wechat.analysis.analysis_input import select_content
from app.customers.wechat.batch.input_fingerprint import build_snapshot
from app.domain.wechat import WechatMessage
from app.domain.wechat_ai import WechatImage, WechatVoice


def conversation_snapshots(db, conversation_ids, *, max_message_id=None):
    ids = list(dict.fromkeys(conversation_ids))
    if not ids:
        return {}
    statement = (select(WechatMessage.conversation_id, WechatMessage.id, WechatMessage.sender, WechatMessage.sent_at, WechatMessage.content,
                        WechatVoice.status, WechatVoice.transcript, WechatImage.status, WechatImage.recognition_text)
                 .outerjoin(WechatVoice, WechatVoice.message_id == WechatMessage.id)
                 .outerjoin(WechatImage, WechatImage.message_id == WechatMessage.id)
                 .where(WechatMessage.conversation_id.in_(ids))
                 .order_by(WechatMessage.conversation_id, WechatMessage.id)
                 .execution_options(yield_per=500))

    if max_message_id is not None:
        statement = statement.where(WechatMessage.id <= max_message_id)

    def rows(group):
        for _cid, mid, sender, sent_at, original, voice_status, transcript, image_status, recognition in group:
            content = select_content(original, voice_status, transcript, image_status, recognition)
            yield {'id': mid, 'sender': sender, 'sent_at': sent_at, 'content': content}

    snapshots = {cid: build_snapshot(rows(group)) for cid, group in groupby(db.execute(statement), key=lambda row: row[0])}
    for cid in ids:
        if cid not in snapshots:
            snapshots[cid] = build_snapshot(())
    return snapshots


def conversation_snapshot(db, conversation_id, *, max_message_id=None):
    return conversation_snapshots(db, [conversation_id], max_message_id=max_message_id)[conversation_id]
