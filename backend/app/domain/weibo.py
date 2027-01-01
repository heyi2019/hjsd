"""工作台微博商品共享资料和账号各自的最近已读版本。"""
from __future__ import annotations

from datetime import datetime
from decimal import Decimal

from sqlalchemy import BigInteger, DateTime, ForeignKey, ForeignKeyConstraint, Identity, Index, String, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.money import Amount
from app.core.time import now_second
from app.domain.base import AuditMixin, Base, TeamOwnershipMixin, team_column


class WeiboProduct(Base, AuditMixin):
    __tablename__ = "weibo_products"
    __table_args__ = (UniqueConstraint("team_id", "goods", name="uq_weibo_products_team_goods",
                                       postgresql_nulls_not_distinct=True),)

    row_id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    goods: Mapped[str] = mapped_column(String(18), nullable=False)
    # 两个来源各自携带版本。金额独立使用定点列，资料只保存接口白名单内的非金额字段。
    capture: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    original: Mapped[Decimal | None] = mapped_column(Amount())
    cost: Mapped[Decimal | None] = mapped_column(Amount())
    display: Mapped[Decimal | None] = mapped_column(Amount())
    product: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    floor_price: Mapped[Decimal | None] = mapped_column(Amount())
    private_price: Mapped[Decimal | None] = mapped_column(Amount())
    price: Mapped[Decimal | None] = mapped_column(Amount())
    price_alert: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))


class WeiboProductRead(Base, TeamOwnershipMixin):
    __tablename__ = "weibo_product_reads"
    __table_args__ = (
        UniqueConstraint("team_id", "goods", "user_id", name="uq_weibo_product_reads_team_goods_user",
                         postgresql_nulls_not_distinct=True),
        ForeignKeyConstraint(["team_id", "goods"], ["weibo_products.team_id", "weibo_products.goods"],
                             ondelete="CASCADE", name="fk_weibo_product_reads_team_goods"),
    )

    row_id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("weibo_products.row_id", ondelete="CASCADE"), nullable=False)
    goods: Mapped[str] = mapped_column(String(18), nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, info={"personal_actor": True})
    alert_id: Mapped[str] = mapped_column(String(36), nullable=False)
    read_at: Mapped[datetime] = mapped_column(DateTime, default=now_second, server_default=func.now())


# ── 铺货工作台本机数据后端化 ──────────────────────────────────────────────
# 数据结构随扩展演进而变化，身份/状态/金额用独立列（可索引、可校验），
# 其余字段原样保存在 payload JSONB，导入导出零损。所有行按 user_id 隔离。


class WeiboJob(Base, AuditMixin):
    """发布队列任务（含已发记录，status 区分）。"""
    __tablename__ = "weibo_jobs"
    __table_args__ = (
        UniqueConstraint("team_id", "id", name="uq_weibo_jobs_team_id", postgresql_nulls_not_distinct=True),
        Index("ix_weibo_jobs_user_status", "user_id", "status"),
        Index("ix_weibo_jobs_user_goods", "user_id", "goods"),
    )

    row_id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    id: Mapped[str] = mapped_column(String(36), nullable=False)  # 扩展生成的 uuid
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, info={"personal_actor": True})
    goods: Mapped[str] = mapped_column(String(18), nullable=False)
    code: Mapped[str] = mapped_column(String(24), nullable=False)  # 我方编号 YYWxxx
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    batch: Mapped[str] = mapped_column(String(36), nullable=False)  # 批次 key，配图按批共享
    price: Mapped[Decimal | None] = mapped_column(Amount())
    payload: Mapped[dict] = mapped_column(JSONB(none_as_null=True), nullable=False)


class WeiboProductArchive(Base, AuditMixin):
    """本机商品档案（区别于 weibo_products 的共享清单）。"""
    __tablename__ = "weibo_product_archives"
    __table_args__ = (UniqueConstraint("team_id", "goods", "user_id", name="uq_weibo_archives_team_goods_user", postgresql_nulls_not_distinct=True),)

    row_id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    goods: Mapped[str] = mapped_column(String(18), nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, info={"personal_actor": True})
    code: Mapped[str] = mapped_column(String(24), nullable=False)
    revision: Mapped[str] = mapped_column(String(36), nullable=False)  # 扩展乐观锁
    count: Mapped[int] = mapped_column(nullable=False, default=0)
    payload: Mapped[dict] = mapped_column(JSONB(none_as_null=True), nullable=False)


class WeiboCapture(Base, AuditMixin):
    """氪金联盟采集记录。"""
    __tablename__ = "weibo_captures"
    __table_args__ = (UniqueConstraint("team_id", "goods", "user_id", name="uq_weibo_captures_team_goods_user", postgresql_nulls_not_distinct=True),)

    row_id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    goods: Mapped[str] = mapped_column(String(18), nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, info={"personal_actor": True})
    synced_at: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    payload: Mapped[dict] = mapped_column(JSONB(none_as_null=True), nullable=False)


class WeiboAsset(Base, AuditMixin):
    """配图存档。key = 批次 uuid 或 productImages:<goods>，值为 base64 图片数组。"""
    __tablename__ = "weibo_assets"
    __table_args__ = (UniqueConstraint("team_id", "storage_key", "user_id", name="uq_weibo_assets_team_key_user", postgresql_nulls_not_distinct=True),)

    row_id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    storage_key: Mapped[str] = mapped_column(String(64), nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, info={"personal_actor": True})
    images: Mapped[list] = mapped_column(JSONB(none_as_null=True), nullable=False)


class WeiboSetting(Base, AuditMixin):
    """每个 ERP 账号一份发布设置/定价/采集计划/编号序列。"""
    __tablename__ = "weibo_settings"
    __table_args__ = (UniqueConstraint("team_id", "user_id", name="uq_weibo_settings_team_user", postgresql_nulls_not_distinct=True),)

    team_id: Mapped[int | None] = team_column(index=False)
    row_id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, info={"personal_actor": True})
    interval: Mapped[str] = mapped_column(String(8), nullable=False, default="60")
    daily: Mapped[str] = mapped_column(String(8), nullable=False, default="10")
    topics: Mapped[str] = mapped_column(Text, nullable=False, default="")
    next_code: Mapped[str] = mapped_column(String(24), nullable=False, default="YYW001")
    markup: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    collection_plan: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    collection_report: Mapped[str] = mapped_column(Text, nullable=False, default="")


class WeiboStateRevision(Base, TeamOwnershipMixin):
    """整份工作台状态的乐观锁版本，防止两个窗口互相覆盖。"""
    __tablename__ = "weibo_state_revisions"
    __table_args__ = (UniqueConstraint("team_id", "user_id", name="uq_weibo_revisions_team_user", postgresql_nulls_not_distinct=True),)

    team_id: Mapped[int | None] = team_column(index=False)
    row_id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, info={"personal_actor": True})
    revision: Mapped[str] = mapped_column(String(36), nullable=False)


class WeiboCommand(Base, AuditMixin):
    """ERP 铺货任务及结果。

    状态：QUEUED → RUNNING → SUCCEEDED / FAILED / CANCELLED。
    保留历史租约列。中断的任务不自动重发。
    """
    __tablename__ = "weibo_commands"
    __table_args__ = (
        Index("ix_weibo_commands_user_status", "user_id", "status"),
    )

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), nullable=False, info={"personal_actor": True})
    action: Mapped[str] = mapped_column(String(32), nullable=False)  # collect/syncPrice/publish/lookup/...
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="QUEUED")
    payload: Mapped[dict] = mapped_column(JSONB(none_as_null=True), nullable=False)
    progress: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    result: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    error: Mapped[str] = mapped_column(Text, nullable=False, default="")
    attempt: Mapped[int] = mapped_column(nullable=False, default=0)
    lease_hash: Mapped[str | None] = mapped_column(String(64))
    lease_until: Mapped[datetime | None] = mapped_column(DateTime)
