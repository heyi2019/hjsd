from .types import ListColumn, ListScope


CUSTOMER = ListScope(
    code="CUSTOMER",
    label="客户",
    columns=(
        ListColumn("customer_no", "客户编号"),
        ListColumn("display_name", "名字"),
        ListColumn("phone", "手机"),
        ListColumn("wechat", "微信"),
        ListColumn("qq", "QQ"),
        ListColumn("cumulative_profit", "累计利润"),
        ListColumn("status", "状态", value_set="CUSTOMER_STATUS"),
        ListColumn("created_at", "建立时间"),
        ListColumn("created_by", "创建操作人"),
        ListColumn("extra_values", "扩展字段"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

COUNTERPARTY = ListScope(
    code="COUNTERPARTY",
    label="合作方",
    columns=(
        ListColumn("counterparty_no", "编号"),
        ListColumn("display_name", "名称"),
        ListColumn("type", "类型"),
        ListColumn("cumulative_profit", "累计利润"),
        ListColumn("status", "状态", value_set="COUNTERPARTY_STATUS"),
        ListColumn("created_by", "创建操作人"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

LEAD = ListScope(
    code="LEAD",
    label="客户需求",
    columns=(
        ListColumn("lead_no", "需求编号"),
        ListColumn("customer_display_name", "客户"),
        ListColumn("request_type", "需求类型", value_set="LEAD_TYPE"),
        ListColumn("budget", "预算"),
        ListColumn("target", "目标"),
        ListColumn("status", "状态", value_set="LEAD_STATUS"),
        ListColumn("followup_user_name", "跟进人"),
        ListColumn("next_followup_date", "下次跟进日期"),
        ListColumn("created_by", "创建操作人"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

WECHAT_CONVERSATIONS = ListScope(
    code="WECHAT_CONVERSATIONS",
    label="AI获客分析·会话管理",
    desktop_only=True,
    columns=(
        ListColumn("select", "选择"),
        ListColumn("name", "会话与客户"),
        ListColumn("intention", "意向与跟进"),
        ListColumn("summary", "AI 分析"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)
