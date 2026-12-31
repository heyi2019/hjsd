"""工作台消息快照分页。游标中的分组名与旧版客户端保持兼容。"""
from __future__ import annotations

import base64
import json
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import and_, case, or_
from sqlalchemy.orm import Session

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
        phases = OVERVIEW_PHASES if category in OVERVIEW_CATEGORIES else READ_PHASES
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

    def encode(self, category: str, phase: str, last: Notification) -> str:
        data = {"category": category, "phase": phase, "time": last.created_at.isoformat(),
                "id": last.id, "snapshot": self.snapshot.isoformat()}
        return base64.urlsafe_b64encode(json.dumps(data).encode()).decode()


def older_than(created_at: datetime, notification_id: int):
    return or_(Notification.created_at < created_at,
               and_(Notification.created_at == created_at, Notification.id < notification_id))


def page_rows(session: Session, base, phases, position: InboxCursor, limit: int, *, combined: bool):
    order = (Notification.created_at.desc(), Notification.id.desc())
    # 最新与待办首页只执行一次权限与待办子查询。
    if combined:
        priority = case((phases["pending"], 0), (phases["pinned"], 1), else_=2)
        stmt = base.add_columns(priority).order_by(priority, *order).limit(limit + 1)
        return [(OVERVIEW_PHASES[rank], item) for item, rank in session.execute(stmt)]

    rows = []
    groups = list(phases)
    for current in groups[groups.index(position.phase):]:
        stmt = base.where(phases[current])
        if current == position.phase and position.before_time is not None and position.before_id is not None:
            stmt = stmt.where(older_than(position.before_time, position.before_id))
        page = session.scalars(stmt.order_by(*order).limit(limit + 1 - len(rows)))
        rows.extend((current, item) for item in page)
        if len(rows) > limit:
            break
    return rows
