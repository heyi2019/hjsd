from .types import ListColumn, ListScope


AUDIT_LOG = ListScope(
    code="AUDIT_LOG",
    label="审计记录",
    columns=(
        ListColumn("occurred_at", "时间"),
        ListColumn("actor", "操作人"),
        ListColumn("config_item", "配置项"),
        ListColumn("action", "动作"),
        ListColumn("entity_type", "对象类型"),
        ListColumn("entity_id", "对象编号"),
        ListColumn("reason", "原因"),
        ListColumn("recovery", "处理"),
    ),
)

USERS = ListScope(
    code="USERS",
    label="人员与团队·人员",
    desktop_only=True,
    columns=(
        ListColumn("employee_code", "员工代码"),
        ListColumn("username", "用户名"),
        ListColumn("display_name", "姓名"),
        ListColumn("phone", "手机号"),
        ListColumn("role", "角色"),
        ListColumn("owner_scope", "数据范围"),
        ListColumn("team_ids", "团队"),
        ListColumn("pool_ids", "资金账户"),
        ListColumn("is_active", "状态"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

GAME_TYPES = ListScope(
    code="GAME_TYPES",
    label="游戏知识库",
    desktop_only=True,
    columns=(
        ListColumn("name", "名称"),
        ListColumn("sort_order", "排序"),
        ListColumn("channel_regions", "渠道／区服"),
        ListColumn("is_default", "默认"),
        ListColumn("is_active", "状态"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

ORDER_IMPORT_HISTORY = ListScope(
    code="ORDER_IMPORT_HISTORY",
    label="订单导入·历史记录",
    desktop_only=True,
    columns=(
        ListColumn("imported_at", "导入时间"),
        ListColumn("file_name", "文件"),
        ListColumn("actor", "操作人"),
        ListColumn("result", "处理结果"),
        ListColumn("status", "状态"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

# 四个样本页签为卡片列表，只共享每页条数，没有可调整的表格列。
AI_FINDER_TRAINING = ListScope(code="AI_FINDER_TRAINING", label="找号训练", desktop_only=True, columns=())

AI_ARTWORK_TRAINING = ListScope(code="AI_ARTWORK_TRAINING", label="作图训练", desktop_only=True, columns=())

AI_DESCRIPTION_TRAINING = ListScope(code="AI_DESCRIPTION_TRAINING", label="描述训练", desktop_only=True, columns=())

AI_ACQUISITION_TRAINING = ListScope(code="AI_ACQUISITION_TRAINING", label="获客训练", desktop_only=True, columns=())

AI_USAGE = ListScope(
    code="AI_USAGE",
    label="AI用量·调用明细",
    desktop_only=True,
    columns=(
        ListColumn("project", "项目", default_fixed="left"),
        ListColumn("actor", "操作人"),
        ListColumn("time", "操作时间"),
        ListColumn("task", "任务"),
        ListColumn("model", "模型"),
        ListColumn("calls", "调用次数"),
        ListColumn("input", "输入 Token"),
        ListColumn("output", "输出 Token"),
        ListColumn("total", "合计 Token"),
        ListColumn("cached", "缓存命中"),
        ListColumn("cost", "预估费用"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

TEAMS = ListScope(
    code="TEAMS",
    label="人员与团队·团队",
    desktop_only=True,
    columns=(
        ListColumn("name", "团队名称"),
        ListColumn("team_type", "团队类型"),
        ListColumn("contact_name", "负责人"),
        ListColumn("member_count", "在职人数 / 上限"),
        ListColumn("expires_on", "有效期"),
        ListColumn("description", "说明"),
        ListColumn("is_active", "状态"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

CONFIG_POOLS = ListScope(
    code="CONFIG_POOLS",
    label="配置中心·资金账户",
    desktop_only=True,
    columns=(
        ListColumn("name", "名称"),
        ListColumn("sort_order", "排序"),
        ListColumn("is_default", "默认"),
        ListColumn("status", "状态"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

ORDER_TYPES = ListScope(
    code="ORDER_TYPES",
    label="配置中心·业务类型",
    desktop_only=True,
    columns=(
        ListColumn("sort_order", "排序"),
        ListColumn("name", "名称"),
        ListColumn("is_zero_principal", "零本金"),
        ListColumn("is_active", "状态"),
        ListColumn("move", "调整顺序"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

GAME_CATALOG = ListScope(
    code="GAME_CATALOG",
    label="游戏知识库·游戏资料",
    desktop_only=True,
    columns=(
        ListColumn("name", "名称／标准词"),
        ListColumn("hero", "所属英雄"),
        ListColumn("aliases", "简称／别名"),
        ListColumn("grade", "稀有属性 / 价值等级"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

OPTION_DICTIONARY = ListScope(
    code="OPTION_DICTIONARY",
    label="配置中心·字典选项",
    desktop_only=True,
    columns=(
        ListColumn("label", "名称"),
        ListColumn("sort_order", "排序"),
        ListColumn("default", "默认"),
        ListColumn("status", "状态"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)
