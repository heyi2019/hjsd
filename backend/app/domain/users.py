"""Users and role assignments for the first-class login module."""
from __future__ import annotations

from datetime import date

from sqlalchemy import (
    Boolean, CheckConstraint, Date, ForeignKey, Index, Integer, JSON, String, Text, UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.security import ALL_ROLES, OWNER_SCOPE_ORDER
from app.domain.base import Base
from app.domain.base import TimestampMixin


class Team(Base, TimestampMixin):
    __tablename__ = "teams"
    __table_args__ = (UniqueConstraint("code", name="uq_teams_code"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    team_type: Mapped[str] = mapped_column(String(16), default="SELF", server_default="SELF")
    contact_name: Mapped[str | None] = mapped_column(String(64))
    contact_phone: Mapped[str | None] = mapped_column(String(32))
    member_limit: Mapped[int | None] = mapped_column(Integer)
    enabled_modules: Mapped[list[str] | None] = mapped_column(JSON(none_as_null=True))
    expires_on: Mapped[date | None] = mapped_column(Date)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class CustomRole(Base, TimestampMixin):
    __tablename__ = "custom_roles"

    code: Mapped[str] = mapped_column(String(32), primary_key=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    permissions: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    is_deleted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")


class User(Base, TimestampMixin):
    __tablename__ = "users"
    __table_args__ = (
        Index("ix_users_handover_user_id", "handover_user_id"),
        UniqueConstraint("username", name="uq_users_username"),
        UniqueConstraint("phone", name="uq_users_phone"),
        # CHECK 从 core 的角色/范围闭集生成，避免与 security.py 形成双份事实源；
        # tuple 的 repr 天然是 ('A', 'B') 形式，生成的 SQL 字符串与迁移基线逐字一致。
        CheckConstraint(f"role IN {ALL_ROLES!r} OR role LIKE 'CUSTOM_%'", name="role_valid"),
        CheckConstraint(f"owner_scope IN {OWNER_SCOPE_ORDER!r}", name="owner_scope_valid"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(64), nullable=False)
    display_name: Mapped[str] = mapped_column(String(128), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(256), nullable=False)
    role: Mapped[str] = mapped_column(String(32), nullable=False, default="VIEWER")
    owner_scope: Mapped[str] = mapped_column(String(16), nullable=False, default="SELF")
    pool_ids: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    team_ids: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    hired_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    deactivated_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    handover_user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    handover_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    must_change_password: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)

    @property
    def employee_code(self) -> str:
        return f"yy{self.id:03d}"


class RevokedToken(Base):
    __tablename__ = "revoked_tokens"
    __table_args__ = (
        CheckConstraint("expires_at > 0", name="expires_at_positive"),
    )

    jti: Mapped[str] = mapped_column(String(64), primary_key=True)
    expires_at: Mapped[int] = mapped_column(Integer, nullable=False)
