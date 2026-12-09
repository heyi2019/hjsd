"""中文标签模糊搜 GIN 索引：orders.account_snapshot 的 game_type_label / channel_region_label。

ilike %kw% 前后通配无法走 btree。这两个 JSONB 字段承载游戏/渠道的**中文名**
（如「王者荣耀」「iOS QQ」「模拟一区」）；账号/游戏/渠道的编码本身不含中文
（game_type=game_01、channel_region=channel_01），中文关键词只能命中这两个标签字段。
对 JSONB 提取表达式建 pg_trgm GIN（pg_trgm 扩展已由 0014 幂等安装），使 ilike 命中索引，
避免数据量增长后退化 JSONB 全行提取 + Seq Scan。

全新库由基线 0001 的 create_all 直接建出（扩展已在 create_all 前安装），
本迁移对已有库幂等补建。
"""
import sqlalchemy as sa

from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index(
        "ix_orders_snapshot_game_type_label_trgm",
        "orders",
        [sa.literal_column("(account_snapshot ->> 'game_type_label')").label("game_type_label")],
        postgresql_using="gin",
        postgresql_ops={"game_type_label": "gin_trgm_ops"},
        if_not_exists=True,
    )
    op.create_index(
        "ix_orders_snapshot_channel_region_label_trgm",
        "orders",
        [sa.literal_column("(account_snapshot ->> 'channel_region_label')").label("channel_region_label")],
        postgresql_using="gin",
        postgresql_ops={"channel_region_label": "gin_trgm_ops"},
        if_not_exists=True,
    )


def downgrade() -> None:
    raise RuntimeError("不能自动降级；回退需恢复迁移前备份")
