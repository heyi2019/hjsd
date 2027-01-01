"""订单主档、订单关联、订单事件（ORD-01/02）。"""

from __future__ import annotations

from app.domain.base import Base
from app.core.money import Amount
from app.domain.base import (
    AuditMixin,
)
from app.domain.enums import (
    EventType,
    OrderStatus,
    OrderType,
    Portion,
)
from datetime import (
    date,
    datetime,
)
from sqlalchemy import (
    false,
    or_,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    literal_column,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import (
    Mapped,
    mapped_column,
)

class Order(Base, AuditMixin):
    """订单主表：编号按业务前缀分配（HS/TH/DG）。"""

    __tablename__ = "orders"
    __table_args__ = (
        Index("ix_orders_form_extra_gin", "form_extra", postgresql_using="gin", postgresql_ops={"form_extra": "jsonb_path_ops"}),
        # 订单号与库存编号是一一对应：一个库存账号只能作为一个订单的账号主档。
        # 多个 NULL 仍允许（不含账号资料的非库存类订单）。
        UniqueConstraint("account_id", name="uq_orders_account_id"),
        CheckConstraint(
            f"status IN {OrderStatus.values()!r}".replace("[", "(").replace("]", ")"),
            name="order_status_valid",
        ),
        UniqueConstraint("team_id", "order_no", name="uq_orders_no", postgresql_nulls_not_distinct=True),
        Index("ix_orders_type_date", "order_type", "trade_date"),
        Index("ix_orders_trade_date", "trade_date"),
        Index("ix_orders_profit_rule_id", "profit_rule_id"),
        # 库存台账 join 后按 status IN (ACTIVE, INSTALLMENT) 过滤，选择性 ~12%，缺索引时逐行 Filter。
        Index("ix_orders_status", "status"),
        # 订单号模糊搜（ilike %kw%）走 pg_trgm GIN；等值/唯一走 uq_orders_no。
        Index(
            "ix_orders_order_no_trgm",
            "order_no",
            postgresql_using="gin",
            postgresql_ops={"order_no": "gin_trgm_ops"},
        ),
        # 中文标签模糊搜（ilike %kw%）：game_type_label / channel_region_label 是
        # 建单时写入 account_snapshot 的中文名（如「王者荣耀」「iOS QQ」），账号/游戏/渠道
        # 的编码（game_type=game_01、channel_region=channel_01）本身不含中文，中文关键词
        # 只能命中这两个标签字段。对 JSONB 提取表达式建 pg_trgm GIN，使 ilike 命中索引，
        # 避免数据量增长后退化 JSONB 全行提取 + Seq Scan。
        Index(
            "ix_orders_snapshot_game_type_label_trgm",
            literal_column("(account_snapshot ->> 'game_type_label')").label("game_type_label"),
            postgresql_using="gin",
            postgresql_ops={"game_type_label": "gin_trgm_ops"},
        ),
        Index(
            "ix_orders_snapshot_channel_region_label_trgm",
            literal_column("(account_snapshot ->> 'channel_region_label')").label("channel_region_label"),
            postgresql_using="gin",
            postgresql_ops={"channel_region_label": "gin_trgm_ops"},
        ),
        # 游戏账号模糊搜（ilike %kw%）：台账搜索把 coalesce 拆成两分支后，
        # 快照 game_account 分支命中本索引（Account.game_account 分支命中 stocks 侧索引）。
        Index(
            "ix_orders_snapshot_game_account_trgm",
            literal_column("(account_snapshot ->> 'game_account')").label("game_account"),
            postgresql_using="gin",
            postgresql_ops={"game_account": "gin_trgm_ops"},
        ),
        CheckConstraint(
            "account_snapshot IS NULL OR CAST(account_snapshot AS TEXT) = 'null' "
            f"OR order_type IN {OrderType.values()!r}",
            name="order_account_snapshot_type_valid",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    order_no: Mapped[str] = mapped_column(String(32), nullable=False)
    order_type: Mapped[str] = mapped_column(String(16), nullable=False)
    trade_date: Mapped[date] = mapped_column(Date, nullable=False)
    profit_rule_id: Mapped[int | None] = mapped_column(
        ForeignKey("profit_allocation_rules.id", ondelete="RESTRICT"), nullable=True
    )
    # listing_price / service_fee / expected_settlement_date 已删除（0024）：
    # ORM 有定义但 schema 从未暴露、前端零引用、486 行全 NULL 的死列；
    # 分期场景的 service_fee 走 installments.service_fee（活列），勿混淆。
    # HS/TH/DG 建单时的账号文本快照统一存于 account_snapshot。
    # jsonb：台账按快照字段（game_type/business_mode/game_account/channel_region）
    # 高频提取，json 类型每次 -> 都重解析整文档；jsonb 预解析后直接读，且可建 GIN。
    account_snapshot: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    account_id: Mapped[int | None] = mapped_column(
        ForeignKey("stocks.id", ondelete="SET NULL"), nullable=True
    )
    # 2026-10-28 去冗余：HS/TH/DG 账号资料统一存 account_snapshot（单一事实源），
    # 原平铺列（game_type/game_account/game_password/channel_region/bound_phone/
    # has_secondary/account_note）已由迁移 0008 删除；展示与筛选统一从快照取。
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default=OrderStatus.ACTIVE.value
    )
    @property
    def business_operator_ids(self) -> list[int]:
        ids = (self.form_extra or {}).get("business_responsible_ids")
        return [uid for uid in ids if type(uid) is int and uid > 0] if isinstance(ids, list) else []

    @classmethod
    def has_any_operator(cls, ids):
        """任一入库操作人匹配即可，不展开数组，避免多人重复计账。"""
        return or_(false(), *(cls.form_extra.contains({"business_responsible_ids": [uid]}) for uid in ids))

    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 建单表单「自定义字段」值存放处（与统一表单字段配置解耦，不违反治理约束）。
    # key 为 OrderFormField.field_key，value 为按 field_type 归一化后的值。
    form_extra: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    option_label_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class OrderEvent(Base, AuditMixin):
    """业务事件：登记后原子派生现金流，已登记事件不可改，只能冲销。"""

    __tablename__ = "order_events"
    __table_args__ = (
        Index("ix_order_events_pool_id", "pool_id"),
        Index("ix_order_events_offset_event_id", "offset_event_id"),
        CheckConstraint(
            f"event_type IN {EventType.values()!r}".replace("[", "(").replace("]", ")"),
            name="event_type_valid",
        ),
        CheckConstraint(
            f"portion IN {Portion.values()!r}".replace("[", "(").replace("]", ")"),
            name="portion_valid",
        ),
        UniqueConstraint("team_id", "event_no", name="uq_order_events_no", postgresql_nulls_not_distinct=True),
        Index("ix_order_events_order", "order_id", "event_type", "occurred_on"),
        CheckConstraint("amount >= 0", name="amount_nonneg"),
        Index("ix_order_events_occurred_on", "occurred_on"),
        Index("ix_order_events_source", "source_type", "source_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    operator_user_ids: Mapped[list[int] | None] = mapped_column(JSON, nullable=True)
    event_no: Mapped[str] = mapped_column(String(32), nullable=False)
    order_id: Mapped[int] = mapped_column(
        ForeignKey("orders.id", ondelete="RESTRICT"), nullable=False
    )
    event_type: Mapped[str] = mapped_column(String(16), nullable=False)
    amount: Mapped[object] = mapped_column(Amount, nullable=False, default=0)
    portion: Mapped[str] = mapped_column(
        String(16), nullable=False, default=Portion.GROSS.value
    )
    occurred_on: Mapped[date] = mapped_column(Date, nullable=False)
    pool_id: Mapped[int | None] = mapped_column(
        ForeignKey("pools.id", ondelete="RESTRICT"), nullable=True
    )
    offset_event_id: Mapped[int | None] = mapped_column(
        ForeignKey("order_events.id", ondelete="SET NULL"), nullable=True
    )
    is_posted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    posted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 显式业务来源：source_type/source_id 配对，与 Cashflow 同构；
    # 返点事件以 source_type=REBATE + source_id=rebate_no 回指返点记录。
    source_type: Mapped[str | None] = mapped_column(String(24), nullable=True)
    source_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # 表单字段配置体系：订单操作类作用域（ORDERCANC/REFUND/INVREFUND/INVOID 等）
    # 的自定义字段值（与 Order.form_extra 同构）。
    form_extra: Mapped[dict | None] = mapped_column(JSON, nullable=True)
