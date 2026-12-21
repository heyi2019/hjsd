"""交易账号：库存账号主档（ACC-01）。"""

from __future__ import annotations

from app.domain.base import Base
from app.core.money import Amount
from app.domain.base import AuditMixin
from app.domain.enums import (
    AccountStatus,
    BusinessMode,
    InventoryType,
    InventoryStatus,
)
from datetime import date, datetime
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    event,
    Index,
    Integer,
    JSON,
    String,
    Text,
    text,
    UniqueConstraint,
)
from sqlalchemy.orm import (
    Mapped,
    mapped_column,
)
from app.core.time import now_second

class Account(Base, AuditMixin):
    """游戏账号台账：每行就是一个可独立交易的产品实体。

    ``game_account`` 是产品标识，``game_type`` 是产品类型；同一标识可因复购
    产生多条独立库存记录，彼此拥有独立成本、状态和执行流水。
    """

    __tablename__ = "stocks"
    __table_args__ = (
        CheckConstraint(
            f"status IN {AccountStatus.values()!r}".replace("[", "(").replace("]", ")"),
            name="account_status_valid",
        ),
        UniqueConstraint("team_id", "stock_no", name="uq_accounts_stock_no"),
        Index("ix_accounts_status", "status"),
        # 库存台账/工作台提醒/在途成本的第一步过滤都是 inventory_status，选择性极高（在库 ~8%）；
        # 缺索引时全部 Seq Scan stocks，数据量增长后是慢查询主因。
        Index("ix_accounts_inventory_status", "inventory_status"),
        # 在途成本按入库日期汇总、库龄按 inventory_entry_at 过滤。
        Index("ix_accounts_inventory_entry_at", "inventory_entry_at"),
        # 编号模糊搜（ilike %kw%）走 pg_trgm GIN；等值/唯一走 uq_accounts_stock_no。
        Index(
            "ix_accounts_stock_no_trgm",
            "stock_no",
            postgresql_using="gin",
            postgresql_ops={"stock_no": "gin_trgm_ops"},
        ),
        # 游戏账号模糊搜（ilike %kw%）：台账搜索把 coalesce 拆成两分支后，
        # Account.game_account 分支命中本索引，避免逐行 ilike 顺序扫描。
        Index(
            "ix_accounts_game_account_trgm",
            "game_account",
            postgresql_using="gin",
            postgresql_ops={"game_account": "gin_trgm_ops"},
        ),
        CheckConstraint("cost_amount >= 0", name="cost_nonneg"),
        CheckConstraint(
            f"business_mode IS NULL OR business_mode IN {BusinessMode.values()!r}",
            name="account_business_mode_valid",
        ),
        CheckConstraint(
            f"inventory_type IS NULL OR inventory_type IN {InventoryType.values()!r}",
            name="account_inventory_type_valid",
        ),
        CheckConstraint(
            "business_mode IS NULL OR inventory_type IS NULL OR "
            "(business_mode = 'SELF' AND inventory_type = 'RECOVERY') OR "
            "(business_mode = 'DISTRIBUTION' AND inventory_type IN "
            "('PICKUP', 'CONSIGNMENT'))",
            name="account_inventory_context_valid",
        ),
        CheckConstraint(
            f"inventory_status IN {InventoryStatus.values()!r}"
            .replace("[", "(").replace("]", ")"),
            name="account_inventory_status_valid",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    game_type: Mapped[str | None] = mapped_column(String(64), nullable=True)
    business_mode: Mapped[str | None] = mapped_column(String(24), nullable=True)
    inventory_type: Mapped[str | None] = mapped_column(String(24), nullable=True)
    # 账号维度的增值服务标识（与分期合约类型 installment.contract_type 是两个独立字段）。
    value_added_service: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # 库存编号：台账唯一编码 KU + 四位流水（系统生成，不可手改）。
    stock_no: Mapped[str | None] = mapped_column(String(32), nullable=True)
    game_account: Mapped[str | None] = mapped_column(String(128), nullable=True)
    # 营地账号：网易营地等官方社区账号，与游戏账号绑定但不参与核算的自描述信息。
    camp_account: Mapped[str | None] = mapped_column(String(128), nullable=True)
    game_password: Mapped[str | None] = mapped_column(String(256), nullable=True)
    channel_region: Mapped[str | None] = mapped_column(String(128), nullable=True)
    bound_phone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    has_secondary: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # 二次验证佐证图（data URL 数组，最多 3 张）；只作交付资料，不参与核算。
    secondary_images: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # 钱包实名状态（已注销 / 未注销）：账号能否安全交付的前置信息，源表为空时留空。
    wallet_realname: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # 钱包实名已注销的佐证图（data URL 数组，最多 3 张）；只作交付资料，不参与核算。
    wallet_realname_images: Mapped[list | None] = mapped_column(JSON, nullable=True)
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default=AccountStatus.WAITING.value
    )
    # 独立库存口径：只表达在库/出库；status 保留账号生命周期原因，订单和分期另有各自状态。
    inventory_status: Mapped[str] = mapped_column(
        String(16), nullable=False, default=InventoryStatus.IN_STOCK.value
    )
    # 统一库存口径：所有业务类型都从进入库存的时间开始计算未售时长。
    inventory_entry_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=now_second,
        # 必须用 text() 而非裸字符串：裸字符串会渲染成 DEFAULT 'CURRENT_TIMESTAMP'，
        # SQLite 容忍（当字符串落下），PostgreSQL 会当 timestamp 字面量解析并报
        # InvalidDatetimeFormat，建表即失败。
        server_default=text("CURRENT_TIMESTAMP"),
    )
    buy_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    cost_amount: Mapped[object] = mapped_column(Amount, nullable=False, default=0)
    account_description: Mapped[str | None] = mapped_column(Text, nullable=True)
    account_images: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 表单字段配置体系：INVEDIT 等作用域自定义字段值（与 Order.form_extra 同构）。
    form_extra: Mapped[dict | None] = mapped_column(JSON, nullable=True)


def _inventory_status_for_account_status(status: object) -> str:
    return (
        InventoryStatus.IN_STOCK.value
        if status == AccountStatus.WAITING.value
        else InventoryStatus.OUT_OF_STOCK.value
    )


@event.listens_for(Account.status, "set", retval=False)
def _sync_inventory_status(target: Account, value: object, _old_value: object, _initiator: object) -> object:
    """账号生命周期变化时同步物理库存口径，避免 INSTALLMENT 被当作在库。"""
    if value is not None:
        target.inventory_status = _inventory_status_for_account_status(value)
    return value
