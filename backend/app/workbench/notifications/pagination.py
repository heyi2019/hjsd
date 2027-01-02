"""工作台消息快照分页。游标中的分组名与旧版客户端保持兼容。"""
from __future__ import annotations

import base64
import json
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session, aliased

from app.core.errors import Validation
from app.domain.notifications import Notification
from .service import OVERVIEW_CATEGORIES

OVERVIEW_PHASES = ("pending", "pinned", "unread")
READ_PHASES = ("unread", "read")


@dataclass(frozen=True)
class InboxCursor:
    snapshot: datetime
    phase: str
    before_time: datetime | None = None
    before_id: int | None = None

    @classmethod
    def parse(cls, category: str, cursor: str | None) -> InboxCursor:
        phases = OVERVIEW_PHASES if category in OVERVIEW_CATEGORIES or category.startswith("todo:") else READ_PHASES
        phases = (*phases, "personal")
        if not cursor:
            return cls(datetime.now(), phases[0])
        try:
            payload = json.loads(base64.urlsafe_b64decode(cursor.encode()))
            if payload["category"] != category or payload["phase"] not in phases:
                raise ValueError
            snapshot = datetime.fromisoformat(payload["snapshot"])
            before_time = datetime.fromisoformat(payload["time"])
            before_id = int(payload["id"])
            if snapshot.tzinfo or before_time.tzinfo or before_id < 1:
                raise ValueError
            return cls(snapshot, payload["phase"], before_time, before_id)
        except (ValueError, KeyError, TypeError, OverflowError) as exc:
            raise Validation("通知分页游标无效") from exc

    def encode(self, category: str, phase: str, last: Notification, sequence: int = 0) -> str:
        data = {"category": category, "phase": phase, "time": last.created_at.isoformat(),
                "id": sequence if phase == "personal" else last.id, "snapshot": self.snapshot.isoformat()}
        return base64.urlsafe_b64encode(json.dumps(data).encode()).decode()


def older_than(created_at: datetime, notification_id: int, row=Notification):
    return or_(row.created_at < created_at,
               and_(row.created_at == created_at, row.id < notification_id))


def page_rows(session: Session, base, priority, position: InboxCursor, limit: int, *, overview: bool, personal):
    """分组升序，组内按时间和编号倒序。跨组翻页也只执行一次列表查询。"""
    groups = OVERVIEW_PHASES if overview else READ_PHASES
    rank = priority.label("inbox_rank")
    stmt = base.add_columns(rank, personal.label("pin_sequence"))
    row = Notification
    if position.before_time is not None and position.before_id is not None:
        ranked = stmt.subquery()
        row = aliased(Notification, ranked)
        rank = ranked.c.inbox_rank
        personal = ranked.c.pin_sequence
        current = -1 if position.phase == "personal" else groups.index(position.phase)
        older = older_than(position.before_time, position.before_id, row)
        if current == -1:
            older = personal < position.before_id
        stmt = select(row, rank, personal).where(or_(rank > current, and_(rank == current, older)))
    page = stmt.order_by(rank, personal.desc(), row.created_at.desc(), row.id.desc()).limit(limit + 1)
    return [("personal" if index == -1 else groups[index], item, sequence) for item, index, sequence in session.execute(page)]
