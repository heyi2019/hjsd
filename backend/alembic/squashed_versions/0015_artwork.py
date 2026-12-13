"""新增共享作图资料与任务，不修改已有订单与配置。"""
from alembic import op

from app.domain.artwork import (
    ArtworkAsset, ArtworkCall, ArtworkConfig, ArtworkDevice, ArtworkJob, ArtworkValue,
)

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for model in (ArtworkAsset, ArtworkDevice, ArtworkConfig, ArtworkJob, ArtworkCall, ArtworkValue):
        model.__table__.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("0015 不能自动降级，请恢复升级前备份，禁止删除共享资料")
