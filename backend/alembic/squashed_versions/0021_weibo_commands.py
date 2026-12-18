"""工作台微博铺货命令：ERP 下发动作到本机执行器，带租约防重复领取。

基线 0001 已随 ORM 用 create_all 建立该表；本迁移只服务于已有库的增量升级。
"""
from alembic import op

from app.domain.weibo import WeiboCommand

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade() -> None:
    WeiboCommand.__table__.create(op.get_bind(), checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("0021 不能自动降级，请恢复升级前备份，保留微博铺货命令记录")
