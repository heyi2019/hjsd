"""将游戏渠道空值统一为空数组并约束数据类型。"""
from alembic import op
import sqlalchemy as sa

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("UPDATE game_type_options SET channel_regions = '[]'::json WHERE channel_regions IS NULL OR json_typeof(channel_regions) = 'null'"))
    invalid = bind.scalar(sa.text("SELECT count(*) FROM game_type_options WHERE json_typeof(channel_regions) <> 'array'"))
    if invalid:
        raise ValueError(f"游戏渠道配置有 {invalid} 条非数组数据，请核查后迁移")
    op.alter_column("game_type_options", "channel_regions", existing_type=sa.JSON(), nullable=False, server_default=sa.text("'[]'::json"))
    constraints = {item['name'] for item in sa.inspect(bind).get_check_constraints('game_type_options')}
    if 'ck_game_type_options_channel_regions_array' not in constraints:
        op.create_check_constraint('channel_regions_array', 'game_type_options', "json_typeof(channel_regions) = 'array'")


def downgrade() -> None:
    raise RuntimeError("游戏渠道空值迁移不能自动降级；回退需恢复迁移前备份")
