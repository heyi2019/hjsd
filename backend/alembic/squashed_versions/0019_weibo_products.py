"""工作台微博商品共享资料及每个账号的变价提醒已读记录。"""
from alembic import op

from app.domain.weibo import (
    WeiboAsset, WeiboCapture, WeiboCommand, WeiboJob, WeiboProduct, WeiboProductArchive,
    WeiboProductRead, WeiboSetting, WeiboStateRevision,
)

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    for model in (WeiboProduct, WeiboProductRead, WeiboJob, WeiboProductArchive, WeiboCapture,
                  WeiboAsset, WeiboSetting, WeiboStateRevision, WeiboCommand):
        model.__table__.create(bind, checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("0019 不能自动降级，请恢复升级前备份，保留微博商品资料和账号已读记录")
