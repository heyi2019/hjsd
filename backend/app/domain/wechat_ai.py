"""微信业务分析历史和语音归档。"""
from sqlalchemy import DateTime, ForeignKey, Integer, JSON, LargeBinary, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column
from app.domain.base import AuditMixin, Base
from app.core.time import now_second
from datetime import datetime
from decimal import Decimal


class WechatAnalysis(Base, AuditMixin):
    __tablename__ = 'wechat_analyses'
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey('wechat_conversations.id', ondelete='CASCADE'), index=True, nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    evidence_ids: Mapped[list] = mapped_column(JSON, nullable=False)
    message_ids: Mapped[list] = mapped_column(JSON, nullable=False)
    manual_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    lead_data: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default='COMPLETE')
    kind: Mapped[str] = mapped_column(String(24), nullable=False, default='SINGLE')


class WechatVoice(Base, AuditMixin):
    __tablename__ = 'wechat_voices'
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    message_id: Mapped[int] = mapped_column(ForeignKey('wechat_messages.id', ondelete='CASCADE'), unique=True, nullable=False)
    audio_wav: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    transcript: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default='PENDING')


class WechatImage(Base, AuditMixin):
    __tablename__ = 'wechat_images'
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    message_id: Mapped[int] = mapped_column(ForeignKey('wechat_messages.id', ondelete='CASCADE'), unique=True, nullable=False)
    image_data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    mime: Mapped[str] = mapped_column(String(32), nullable=False)
    recognition_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default='PENDING')


class WechatAttachment(Base, AuditMixin):
    __tablename__ = 'wechat_attachments'
    __table_args__ = (UniqueConstraint('message_id', 'sha256', 'filename', name='uq_wechat_attachment_source'),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    message_id: Mapped[int] = mapped_column(ForeignKey('wechat_messages.id', ondelete='CASCADE'), index=True, nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)


class WechatBatchAnalysis(Base, AuditMixin):
    __tablename__ = 'wechat_batch_analyses'
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    rule_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class WechatBatchAnalysisItem(Base):
    __tablename__ = 'wechat_batch_analysis_items'
    __table_args__ = (UniqueConstraint('batch_id', 'conversation_id', name='uq_wechat_batch_conversation'),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    batch_id: Mapped[int] = mapped_column(ForeignKey('wechat_batch_analyses.id', ondelete='CASCADE'), index=True, nullable=False)
    conversation_id: Mapped[int] = mapped_column(ForeignKey('wechat_conversations.id', ondelete='RESTRICT'), nullable=False)
    max_message_id: Mapped[int] = mapped_column(Integer, nullable=False)
    cursor: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    part_ids: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    total: Mapped[int] = mapped_column(Integer, nullable=False)
    processed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default='PENDING')
    input_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    summary_analysis_id: Mapped[int | None] = mapped_column(ForeignKey('wechat_analyses.id', ondelete='SET NULL'), nullable=True)
    analysis_model: Mapped[str | None] = mapped_column(Text, nullable=True)


class WechatAiUsage(Base):
    """每次外部调用独立记录，未知用量不可当成零。"""
    __tablename__ = 'wechat_ai_usage'
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    actor_id: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    conversation_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    batch_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    operation: Mapped[str] = mapped_column(String(24), nullable=False)
    operation_group: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)
    model: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    token_data: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    estimated_yuan: Mapped[Decimal | None] = mapped_column(Numeric(20, 8), nullable=True)
    price_version: Mapped[str | None] = mapped_column(String(32), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, default=now_second, index=True)
