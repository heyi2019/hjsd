"""工作台微博铺货状态后端化：队列、商品档案、采集、配图、设置及乐观锁版本。

基线 0001 已随 ORM 用 create_all 建立这些表；本迁移只服务于已有库的增量升级。
"""
from alembic import op

from app.domain.weibo import (
    WeiboAsset, WeiboCapture, WeiboJob, WeiboProductArchive,
    WeiboSetting, WeiboStateRevision,
)

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    for model in (WeiboJob, WeiboProductArchive, WeiboCapture, WeiboAsset, WeiboSetting, WeiboStateRevision):
        model.__table__.create(bind, checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("0020 不能自动降级，请恢复升级前备份，保留微博铺货工作台状态")
