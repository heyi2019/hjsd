"""微信业务会话和消息归档模型。"""
from datetime import datetime
from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.domain.base import TeamOwnershipMixin
from app.domain.base import AuditMixin, Base
from app.core.time import now_second


class WechatConversation(Base, AuditMixin):
    __tablename__ = "wechat_conversations"
    __table_args__ = (UniqueConstraint("team_id", "owner_id", "account", "source_id", name="uq_wechat_conversation_source", postgresql_nulls_not_distinct=True),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False)
    account: Mapped[str] = mapped_column(String(128), nullable=False)
    source_id: Mapped[str] = mapped_column(String(128), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)


class WechatMessage(Base, TeamOwnershipMixin):
    __tablename__ = "wechat_messages"
    __table_args__ = (UniqueConstraint("conversation_id", "source_id", name="uq_wechat_message_source"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("wechat_conversations.id", ondelete="CASCADE"), nullable=False, index=True)
    source_id: Mapped[str] = mapped_column(String(128), nullable=False)
    sent_at: Mapped[int] = mapped_column(BigInteger, nullable=False)
    sender: Mapped[str] = mapped_column(String(128), nullable=False)
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)


class WechatConversationCustomer(Base, TeamOwnershipMixin):
    __tablename__ = "wechat_conversation_customers"
    __table_args__ = (UniqueConstraint("conversation_id", "customer_id", name="uq_wechat_conversation_customer"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("wechat_conversations.id", ondelete="CASCADE"), nullable=False, index=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id", ondelete="RESTRICT"), nullable=False)


class WechatFollowup(Base, TeamOwnershipMixin):
    """人工跟进追加记录，客户为空表示会话级记录。"""
    __tablename__ = "wechat_followups"
    __table_args__ = (Index("ix_wechat_followups_scope_latest", "conversation_id", "customer_id", "id"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("wechat_conversations.id", ondelete="RESTRICT"), nullable=False)
    customer_id: Mapped[int | None] = mapped_column(ForeignKey("customers.id", ondelete="RESTRICT"), nullable=True)
    status_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status_label_snapshot: Mapped[str | None] = mapped_column(String(128), nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    actor_user_id: Mapped[int] = mapped_column(Integer, nullable=False)
    created_by: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_second, server_default=func.now())


class WechatSyncTask(Base, AuditMixin):
    """一次助手同步，记录来源及幂等标识，不保存聊天正文或密钥。"""
    __tablename__ = 'wechat_sync_tasks'
    __table_args__ = (UniqueConstraint("team_id", 'owner_id', 'request_key', name="uq_wechat_sync_task_request", postgresql_nulls_not_distinct=True),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    request_key: Mapped[str] = mapped_column(String(128), nullable=False)
    device_id: Mapped[str] = mapped_column(String(128), nullable=False)
    account: Mapped[str] = mapped_column(String(128), nullable=False)


class WechatSyncTaskItem(Base, TeamOwnershipMixin):
    """单个业务会话的同步范围和结果。"""
    __tablename__ = 'wechat_sync_task_items'
    __table_args__ = (UniqueConstraint('task_id', 'source_id', name='uq_wechat_sync_task_source'),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey('wechat_sync_tasks.id', ondelete='CASCADE'), nullable=False, index=True)
    source_id: Mapped[str] = mapped_column(String(128), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    requested_since: Mapped[str] = mapped_column(String(10), nullable=False)
    requested_until: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default='PENDING')
    submitted_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    first_message_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    last_message_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
