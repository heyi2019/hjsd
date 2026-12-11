"""微信业务会话归档。"""
from alembic import op
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from app.domain.users import CustomRole
from app.domain.wechat import WechatConversation, WechatConversationCustomer, WechatMessage, WechatFollowup, WechatSyncTask, WechatSyncTaskItem
from app.domain.options import OptionSet
from app.shared.fixed_option_codes import WECHAT_FOLLOWUP_RESERVED_CODES, WECHAT_FOLLOWUP_STATUS_CODE
from app.domain.wechat_ai import WechatAnalysis, WechatVoice, WechatImage, WechatBatchAnalysis, WechatBatchAnalysisItem, WechatAiUsage
from app.customers.wechat.attachment_cleanup import remove_attachment_table

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    for model in (WechatConversation, WechatMessage, WechatConversationCustomer, WechatFollowup, WechatSyncTask, WechatSyncTaskItem, WechatAnalysis, WechatVoice, WechatImage, WechatBatchAnalysis, WechatBatchAnalysisItem, WechatAiUsage):
        model.__table__.create(bind, checkfirst=True)
    remove_attachment_table(bind)
    # 允许迁移前已存在旧版微信分析表的开发库保留历史摘要。
    op.execute('ALTER TABLE wechat_analyses ADD COLUMN IF NOT EXISTS lead_data JSON')
    op.execute('ALTER TABLE wechat_ai_usage ADD COLUMN IF NOT EXISTS operation_group VARCHAR(80)')
    op.execute('CREATE INDEX IF NOT EXISTS ix_wechat_ai_usage_operation_group ON wechat_ai_usage (operation_group)')
    op.execute('ALTER TABLE wechat_batch_analyses ADD COLUMN IF NOT EXISTS rule_snapshot JSON')
    op.execute('ALTER TABLE wechat_batch_analysis_items ADD COLUMN IF NOT EXISTS input_snapshot JSON')
    op.execute('ALTER TABLE wechat_batch_analysis_items ADD COLUMN IF NOT EXISTS summary_analysis_id INTEGER REFERENCES wechat_analyses(id) ON DELETE SET NULL')
    op.execute('ALTER TABLE wechat_batch_analysis_items ADD COLUMN IF NOT EXISTS analysis_model TEXT')
    # 既有岗位默认开放查看和导出，之后由管理员在角色配置中调整。
    with Session(bind=bind) as session:
        session.execute(insert(OptionSet).values(code=WECHAT_FOLLOWUP_STATUS_CODE, label='微信跟进状态', group='CUSTOMER',
            editable=True, options=[], created_by='system', updated_by='system').on_conflict_do_nothing(index_elements=['code']))
        followup_options = session.scalar(select(OptionSet.options).where(OptionSet.code == WECHAT_FOLLOWUP_STATUS_CODE)) or []
        if not isinstance(followup_options, list) or any(not isinstance(item, dict) for item in followup_options):
            raise RuntimeError('微信跟进状态字典格式异常，请先核对')
        if any(item.get('value') in WECHAT_FOLLOWUP_RESERVED_CODES for item in followup_options):
            raise RuntimeError('微信跟进状态包含保留编码，请先核对')
        for role in session.scalars(select(CustomRole)).all():
            permissions = list(role.permissions or [])
            for code in ("wechat.read", "wechat.export"):
                if code not in permissions:
                    permissions.append(code)
            if role.code in ("OPERATOR", "EMPLOYEE") and "wechat.manage" not in permissions:
                permissions.append("wechat.manage")
            role.permissions = permissions
        session.flush()


def downgrade():
    raise RuntimeError("微信归档不能自动降级，请恢复迁移前备份")
