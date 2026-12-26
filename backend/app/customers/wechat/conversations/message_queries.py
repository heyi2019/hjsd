"""微信会话消息的有序分页读取。"""
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.domain.wechat import WechatMessage


def message_page(db: Session, conversation_id: int, limit: int, offset: int, order: Literal["asc", "desc"]) -> dict:
    scope = WechatMessage.conversation_id == conversation_id
    keys = (WechatMessage.sent_at, WechatMessage.id)
    ordering = tuple(key.desc() if order == "desc" else key.asc() for key in keys)
    # 仅对编号和时间排序计数，避免长消息正文参与窗口计算。
    page = (select(WechatMessage.id, func.count().over().label("total"))
            .where(scope).order_by(*ordering).offset(offset).limit(limit).subquery())
    rows = db.execute(
        select(WechatMessage.id, WechatMessage.source_id, WechatMessage.sent_at, WechatMessage.sender,
               WechatMessage.kind, WechatMessage.content, page.c.total)
        .join(page, page.c.id == WechatMessage.id).order_by(*ordering)
    ).mappings().all()
    if rows:
        total = rows[0]["total"]
    elif offset:
        total = db.scalar(select(func.count()).select_from(WechatMessage).where(scope))
    else:
        total = 0
    items = [{key: value for key, value in row.items() if key != "total"} for row in rows]
    return {"items": items, "total": total, "limit": limit, "offset": offset}
