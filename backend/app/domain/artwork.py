"""AI作图文件、任务和执行配置。输入与识别证据按任务版本保存。"""
from datetime import datetime

from sqlalchemy import ForeignKey, Index, LargeBinary, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.domain.base import AuditMixin, Base


class ArtworkAsset(Base, AuditMixin):
    __tablename__ = "artwork_assets"
    id: Mapped[int] = mapped_column(primary_key=True)
    owner_id: Mapped[int]
    purpose: Mapped[str]
    storage_key: Mapped[str] = mapped_column(unique=True)
    digest: Mapped[str]
    mime: Mapped[str]
    width: Mapped[int]
    height: Mapped[int]
    size: Mapped[int]
    shared: Mapped[bool] = mapped_column(default=False)


class ArtworkDevice(Base, AuditMixin):
    __tablename__ = "artwork_devices"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    token_hash: Mapped[str] = mapped_column(unique=True)
    pair_until: Mapped[datetime | None]
    seen_at: Mapped[datetime | None]
    revoked: Mapped[bool] = mapped_column(default=False)


class ArtworkConfig(Base, AuditMixin):
    __tablename__ = "artwork_configs"
    id: Mapped[int] = mapped_column(primary_key=True)
    mode: Mapped[str]
    endpoint: Mapped[str]
    model: Mapped[str]
    image_model: Mapped[str]
    secret: Mapped[bytes | None] = mapped_column(LargeBinary)
    device_id: Mapped[int | None] = mapped_column(ForeignKey("artwork_devices.id"))
    active: Mapped[bool] = mapped_column(default=False)


class ArtworkJob(Base, AuditMixin):
    __tablename__ = "artwork_jobs"
    __table_args__ = (
        Index("ix_artwork_queue", "status", "config_id", "id"),
        Index("ix_artwork_library", "kind", "id"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    actor_id: Mapped[int]
    kind: Mapped[str]
    status: Mapped[str]
    game_id: Mapped[int | None] = mapped_column(ForeignKey("game_type_options.id"))
    config_id: Mapped[int | None] = mapped_column(ForeignKey("artwork_configs.id"))
    source_id: Mapped[int | None] = mapped_column(ForeignKey("artwork_jobs.id"))
    series_id: Mapped[int | None] = mapped_column(index=True)
    inputs: Mapped[list[int]] = mapped_column(JSONB)
    previous_inputs: Mapped[list] = mapped_column(JSONB, default=list)
    instructions: Mapped[str]
    revision: Mapped[int] = mapped_column(default=1)
    step: Mapped[str] = mapped_column(default="")
    result: Mapped[dict] = mapped_column(JSONB, default=dict)
    output_id: Mapped[int | None] = mapped_column(ForeignKey("artwork_assets.id"))
    error: Mapped[str] = mapped_column(default="")
    recovery: Mapped[str] = mapped_column(default="")
    attempt: Mapped[int] = mapped_column(default=0)
    lease_hash: Mapped[str | None]
    lease_until: Mapped[datetime | None]


class ArtworkCall(Base, AuditMixin):
    __tablename__ = "artwork_calls"
    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("artwork_jobs.id"), index=True)
    attempt: Mapped[int]
    key: Mapped[str] = mapped_column(unique=True)
    model: Mapped[str]
    stage: Mapped[str]
    status: Mapped[str]
    usage: Mapped[dict] = mapped_column(JSONB, default=dict)


class ArtworkValue(Base, AuditMixin):
    __tablename__ = "artwork_skin_values"
    __table_args__ = (UniqueConstraint("game_id", "name", "revision"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    game_id: Mapped[int] = mapped_column(ForeignKey("game_type_options.id"))
    name: Mapped[str]
    quality: Mapped[str]
    priority: Mapped[int]
    source: Mapped[str]
    revision: Mapped[int]
