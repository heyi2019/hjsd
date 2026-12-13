"""新增游戏资料，不修改找号词库。"""
from alembic import op

from app.domain.foundation import GameCatalogEntry

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None


def upgrade() -> None:
    GameCatalogEntry.__table__.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("0016 不能自动降级，请恢复升级前备份，禁止删除游戏资料")
