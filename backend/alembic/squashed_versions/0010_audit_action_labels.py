"""统一只读审计动作字典的现行文案，保留未知动作。"""
import json
from alembic import op
import sqlalchemy as sa

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

LABELS = {
    'POOL_CREATE': '新建资金账户',
    'POOL_UPDATE': '编辑资金账户',
    'POOL_DISABLE': '停用资金账户',
    'POOL_DELETE': '删除资金账户',
    'ORDER_TYPE_CREATE': '新建业务类型',
    'ORDER_TYPE_UPDATE': '编辑业务类型',
    'ORDER_TYPE_DISABLE': '停用业务类型',
    'GAME_TYPE_CREATE': '新建游戏类型',
    'GAME_TYPE_UPDATE': '编辑游戏类型',
    'GAME_TYPE_DISABLE': '停用游戏类型',
    'GAME_TYPE_DEFAULT': '设置默认游戏类型',
    'GAME_TYPE_DELETE': '删除游戏类型',
    'LIST_COLUMNS_UPDATE': '列表列显示配置变更',
    'LIST_COLUMNS_RESET': '列表列配置恢复默认',
    'LIST_COLUMN_ADD': '列表新增自定义列',
    'LIST_COLUMN_REMOVE': '列表删除自定义列',
    'CUSTOMER_CREATE': '新建客户',
    'CUSTOMER_UPDATE': '编辑客户',
    'CONTACT_WRITE': '维护联系人',
    'CUSTOMER_MERGE': '合并客户',
    'LEAD_CREATE': '新建需求',
    'LEAD_UPDATE': '编辑需求',
    'LEAD_CONVERT': '需求转化',
    'LEAD_CLOSE': '关闭需求',
    'ACCOUNT_CREATE': '新建账号',
    'ACCOUNT_UPDATE': '编辑账号',
    'ACCOUNT_DELETE': '删除',
    'ORDER_DELETE': '删除',
    'ORDER_CREATE': '新建订单',
    'ORDER_UPDATE': '编辑订单',
    'ORDER_CANCEL': '取消',
    'ORDER_IMPORT': '导入订单',
    'ORDER_IMPORT_REVERT': '撤回订单导入',
    'LIST_EXPORT': '导出列表',
    'EVENT_CREATE': '登记订单事件',
    'EVENT_POST': '过账订单事件',
    'DEPOSIT_CREATE': '登记押金占用',
    'DEPOSIT_UPDATE': '编辑押金占用',
    'DEPOSIT_DELETE': '删除押金占用',
    'DEPOSIT_RELEASE': '释放押金',
    'DEPOSIT_LOSS': '登记押金损失',
    'DEPOSIT_CANCEL': '取消押金',
    'INSTALLMENT_CREATE': '新建分期合约',
    'INSTALLMENT_CANCEL': '取消分期合约',
    'INSTALLMENT_PAYMENT': '分期收款',
    'INSTALLMENT_EARLY_SETTLE': '提前结清',
    'INSTALLMENT_OVERDUE': '标记逾期',
    'INSTALLMENT_DEFAULT': '登记违约',
    'INSTALLMENT_WAIVE': '期次减免',
    'INSTALLMENT_EXTEND': '期次展期',
    'INSTALLMENT_RECOVER': '回收账号',
    'INSTALLMENT_RESELL': '回收转售',
    'DELIVER_CREATE': '登记交付',
    'REBATE_CREATE': '登记返点',
    'REBATE_UPDATE': '编辑返点',
    'REBATE_DELETE': '删除返点',
    'REBATE_SETTLE': '返点结算',
    'REBATE_REVERSE': '冲销返点',
    'REBATE_VOID': '取消返点',
    'RECONCILIATION_CREATE': '登记对账',
    'RECONCILIATION_RESOLVE': '处置对账差异',
    'CASHFLOW_CREATE': '登记资金流水',
    'CASHFLOW_REVERSE': '冲销流水',
    'TRANSFER_CREATE': '发起资金划转',
    'TRANSFER_REPAIR': '修复单边划转',
    'USER_CREATE': '新建用户',
    'USER_UPDATE': '编辑用户',
    'USER_DEACTIVATE': '停用用户',
    'USER_HANDOVER': '交接用户权限',
    'PASSWORD_CHANGE': '修改密码',
    'PASSWORD_RESET': '重置密码',
    'TEAM_CREATE': '新建团队',
    'TEAM_UPDATE': '编辑团队',
    'FIELD_DEFINITION_CHANGE': '变更表单字段配置',
    'ORDER_FORM_FIELD_CHANGE': '变更订单表单字段',
    'POLICY_CHANGE': '变更经营规则',
    'PROFIT_ALLOCATION_SET': '设置利润分润',
    'EXCEPTION_APPROVE': '审批异常',
    'REPORT_EXPORT': '导出报表',
    'ATTACHMENT_UPLOAD': '上传附件',
    'ATTACHMENT_DELETE': '删除附件',
    'OPTION_SET_CREATE': '新建选项词典',
    'OPTION_SET_UPDATE': '编辑选项词典',
    'OPTION_SET_DELETE': '删除选项词典',
}


def upgrade() -> None:
    bind = op.get_bind()
    row = bind.execute(sa.text("SELECT options FROM option_sets WHERE code='AUDIT_ACTION' FOR UPDATE")).first()
    if row is None or row.options is None:
        return
    if not isinstance(row.options, list) or any(not isinstance(item, dict) or not isinstance(item.get("value"), str) for item in row.options):
        raise ValueError("审计动作字典格式异常，请核查后迁移")
    options = [{**item, "label": LABELS[item["value"]]} if item["value"] in LABELS else item for item in row.options]
    if options != row.options:
        bind.execute(sa.text("UPDATE option_sets SET options=CAST(:options AS json) WHERE code='AUDIT_ACTION'"), {"options": json.dumps(options, ensure_ascii=False)})


def downgrade() -> None:
    raise RuntimeError("审计动作字典迁移不能自动降级；回退需恢复迁移前备份")
