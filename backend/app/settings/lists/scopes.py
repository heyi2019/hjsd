"""lists.scopes：列表列清单注册表（全站单一事实源）。

与 `domain.form_scopes` 同构：设置页「列表字段」的作用域与列中文名只在这里定义，
经 GET /list-columns 下发；前端不再维护第二份列名清单，避免三处文案漂移。

`locked` 字段保留备用，但**当前所有列均可隐藏与调序**（含身份列/操作列）；
隐藏操作列会失去行内操作入口，可通过「恢复默认」一键找回，属用户自主配置。

`value_set` 声明「这一列的取值是 option_sets 里哪组字典的代码值」（如 ORDER_STATUS）。
列注册表只声明归属，不复制字典文案：导出时由 lists.get_value_labels() 现查 option_sets
表组装「代码值 → 中文」，因此管理员改了可编辑字典，导出口径会跟着变。
没有 value_set 的列（金额/日期/文本）不做值翻译。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

UI_ONLY_KEYS = frozenset({"actions"})


@dataclass(frozen=True)
class ListColumn:
    key: str
    label: str
    locked: bool = False
    value_set: str | None = None
    default_fixed: Literal["left", "right"] | None = None


@dataclass(frozen=True)
class ListScope:
    code: str
    label: str
    columns: tuple[ListColumn, ...]
    desktop_only: bool = False


_INVENTORY_METRICS = (
    ListColumn("count", "在库数"), ListColumn("cost", "在库占用"),
    ListColumn("days", "平均库龄（天）"), ListColumn("overdue", "超过 30 天"),
)
_PROFIT_METRICS = (
    ListColumn("count", "订单数"), ListColumn("income", "收入"), ListColumn("cost", "支出"),
    ListColumn("profit", "订单利润"), ListColumn("average", "单均利润"), ListColumn("losses", "亏损单数"),
)
_MARGIN_METRICS = (*_PROFIT_METRICS, ListColumn("rate", "利润率"))
_EFFICIENCY_METRICS = (*_PROFIT_METRICS, ListColumn("rate", "成本回报率"), ListColumn("days", "平均周期（天）"))

_RANK_METRICS = (ListColumn("profit", "个人业绩"), ListColumn("count", "参与订单数"), ListColumn("average", "单均业绩"))
_PERFORMANCE_METRICS = (*_RANK_METRICS, ListColumn("income", "分摊收入"), ListColumn("cost", "分摊支出"),
                        ListColumn("losses", "亏损单数"), ListColumn("rate", "利润率"))
_LOSS_METRICS = (ListColumn("count", "亏损单数"), ListColumn("profit", "亏损总额"), ListColumn("average", "单均亏损"))

# 分析表共享指标定义，各维度独立保存列偏好。
ANALYSIS_SCOPES = {
    dimension: ListScope(f"RPT_ANALYSIS_{dimension.upper()}", f"报表·{title}",
                         (ListColumn("name", heading), *metrics), desktop_only=True)
    for dimension, title, heading, metrics in (
        ("customer", "客户分析", "购买频次", (ListColumn("buyer_count", "买家数"), *_MARGIN_METRICS)),
        ("game", "游戏分析", "游戏", _MARGIN_METRICS),
        ("channel", "渠道分析", "渠道区服", _MARGIN_METRICS),
        ("efficiency", "资金效率", "业务类型", _EFFICIENCY_METRICS),
        ("stock", "库存分析", "游戏", _INVENTORY_METRICS),
        ("age", "库龄分析", "库龄", _INVENTORY_METRICS),
        ("risk", "亏损分析", "亏损业务", _LOSS_METRICS),
        ("ranking", "业绩排行榜", "分润人员", _RANK_METRICS),
        ("performance", "业绩明细", "分润人员 / 业务", _PERFORMANCE_METRICS),
    )
}


LIST_SCOPES: tuple[ListScope, ...] = (
    ListScope(
        code="LEDGER",
        label="订单台账",
        columns=(
            ListColumn("order_no", "订单号"),
            ListColumn("customers", "客户"),
            ListColumn("account_game_type", "游戏/产品类型"),
            ListColumn("inventory_entry_at", "入库时间"),
            ListColumn("cost_amount", "成本"),
            ListColumn("sale_amount", "售出金额"),
            ListColumn("profit_base", "利润"),
            ListColumn("status", "订单状态", value_set="ORDER_STATUS"),
            ListColumn("allocation_status", "分润状态"),
            ListColumn("actions", "操作", default_fixed="right"),
            ListColumn("stock_no", "库存编号"),
            ListColumn("inventory_operator", "入库操作人"),
            ListColumn("account_game_account", "游戏账号/产品"),
            ListColumn("business_mode", "业务模式"),
            ListColumn("inventory_type", "业务类型"),
            ListColumn("outbound_at", "出库时间"),
            ListColumn("sale_at", "售卖时间"),
            ListColumn("sale_operator", "售卖操作人"),
            ListColumn("operation_operator", "运营操作人"),
            ListColumn("in_hand_time", "在手时间"),
            ListColumn("account_status", "库存状态"),
        ),
    ),
    ListScope(
        code="INVENTORY",
        label="库存中心",
        columns=(
            ListColumn("stock_no", "库存编号"),
            # 库存中心以订单为列表行；键名必须与 InventoryPanel 的订单级列一致，
            # 否则服务端配置加载后这三列会被当作未知列排到末尾。
            ListColumn("order_no", "订单号"),
            ListColumn("customers", "客户"),
            ListColumn("inventory_entry_at", "入库时间"),
            ListColumn("inventory_operator", "入库操作人"),
            ListColumn("cost_amount", "成本"),
            ListColumn("account_game_type", "游戏/产品类型"),
            ListColumn("inventory_age", "库龄"),
            ListColumn("account_game_account", "游戏账号/产品"),
            ListColumn("business_mode", "业务模式"),
            ListColumn("inventory_type", "业务类型"),
            ListColumn("status", "状态", value_set="INVENTORY_STATUS"),
            ListColumn("actions", "操作", default_fixed="right"),
        ),
    ),
    ListScope(
        code="INSTALLMENT",
        label="分期与回款",
        columns=(
            ListColumn("inst_no", "合约号"),
            ListColumn("party", "还款客户"),
            ListColumn("product", "产品"),
            ListColumn("receivable", "总应收"),
            ListColumn("paid_amount", "已收"),
            ListColumn("remaining", "剩余"),
            ListColumn("status", "状态"),
            ListColumn("actions", "操作", default_fixed="right"),
            ListColumn("order", "订单"),
            ListColumn("business", "业务模式"),
            ListColumn("order_type", "业务类型"),
            ListColumn("service_fee", "服务费"),
            ListColumn("per_period_service_fee", "每期服务费"),
            ListColumn("bad_debt", "坏账"),
            ListColumn("operator", "操作人"),
        ),
    ),
    ListScope(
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
    ),
    ListScope(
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
    ),
    ListScope(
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
    ),
    ListScope(
        code="REBATE_DETAIL",
        label="返点明细",
        columns=(
            ListColumn("rebate_no", "返点编号"),
            ListColumn("rebate_type", "类型"),
            ListColumn("amount", "金额"),
            ListColumn("collected_on", "返点时间"),
            ListColumn("operator", "操作人"),
            ListColumn("actions", "操作", default_fixed="right"),
        ),
    ),
    ListScope(
        code="CASHFLOW",
        label="资金流水",
        columns=(
            ListColumn("ledger_type", "账簿"),
            ListColumn("pool_name", "资金账户"),
            ListColumn("order_no", "订单号"),
            ListColumn("flow_no", "流水号"),
            ListColumn("occurred_on", "日期"),
            ListColumn("occurred_at", "建立时间"),
            ListColumn("category", "类别"),
            ListColumn("accounting_attribute", "核算属性"),
            ListColumn("direction", "收支"),
            ListColumn("amount", "金额"),
            ListColumn("source", "来源", value_set="FUND_FLOW_SOURCE"),
            ListColumn("operator", "操作人"),
            ListColumn("note", "备注"),
        ),
    ),
    ListScope(
        code="FUND_POOLS",
        label="资金中心·资金账户",
        columns=(
            ListColumn("pool_code", "资金账户"),
            ListColumn("status", "状态", value_set="POOL_STATUS"),
            ListColumn("income", "收入"),
            ListColumn("expense", "支出"),
            ListColumn("deposit_held", "押金"),
            ListColumn("available", "可用余额"),
        ),
    ),
    ListScope(
        code="DEPOSITS",
        label="资金中心·押金占用",
        columns=(
            ListColumn("ledger_type", "押金性质"),
            ListColumn("paid_amount", "占用金额"),
            ListColumn("counterparty", "合作方"),
            ListColumn("customer", "客户"),
            ListColumn("source_order", "来源订单"),
            ListColumn("expected_release_on", "预计释放"),
            ListColumn("returned_amount", "已释放"),
            ListColumn("lost_amount", "已损失"),
            ListColumn("remaining", "剩余"),
            ListColumn("status", "状态", value_set="DEPOSIT_STATUS"),
            ListColumn("operator", "登记人"),
            ListColumn("operation_operators", "操作记录"),
            ListColumn("actions", "操作", default_fixed="right"),
        ),
    ),
    ListScope(
        code="RECONCILIATIONS",
        label="资金中心·资金对账",
        columns=(
            ListColumn("pool", "资金账户"),
            ListColumn("reconciled_on", "对账日期"),
            ListColumn("system_balance", "系统余额"),
            ListColumn("statement_balance", "账面余额"),
            ListColumn("difference", "差异"),
            ListColumn("status", "状态", value_set="RECONCILIATION_STATUS"),
            ListColumn("operator", "操作人"),
            ListColumn("operation_operators", "动作操作人"),
            ListColumn("actions", "操作", default_fixed="right"),
        ),
    ),
    ListScope(
        code="RPT_INVESTMENT",
        label="报表·投资与收益",
        columns=(
            ListColumn("month", "月份"),
            ListColumn("investment", "投资款"),
            ListColumn("operating_profit", "经营利润"),
            ListColumn("withdrawal", "利润提取"),
        ),
    ),
    ListScope(
        code="RPT_MONTHLY_PNL",
        label="报表·月度损益",
        columns=(
            ListColumn("month", "月份"),
            ListColumn("recognized_income", "核算收入"),
            ListColumn("recognized_expense", "核算支出"),
            ListColumn("net_profit", "当期净利润"),
            ListColumn("sales_income", "订单收入"),
            ListColumn("studio_other_income", "工作室收入"),
            ListColumn("cost", "订单支出"),
            ListColumn("order_profit", "订单利润"),
            ListColumn("studio_expense", "工作室支出"),
            ListColumn("studio_net", "工作室净额"),
            ListColumn("rebate_income", "其中：返点"),
            ListColumn("operating_profit", "经营利润"),
        ),
    ),
    ListScope(
        code="RPT_COMMISSION",
        label="报表·分润对账",
        columns=(
            ListColumn("order_no", "订单号"),
            ListColumn("inventory_date", "入库日期"),
            ListColumn("outbound_date", "出库日期"),
            ListColumn("user_id", "人员 ID"),
            ListColumn("user_name", "分润人员"),
            ListColumn("profit_base", "分润金额"),
            ListColumn("rate", "分润比例"),
        ),
    ),
    *ANALYSIS_SCOPES.values(),
    ListScope(
        code="RPT_DAILY_PNL",
        label="报表·每日经营",
        desktop_only=True,
        columns=(
            ListColumn("date", "日期"),
            ListColumn("inbound_order_count", "入库订单"),
            ListColumn("inbound_occupied", "入库资金占用"),
            ListColumn("outbound_order_count", "出库订单"),
            ListColumn("recognized_order_count", "已核算订单数"),
            ListColumn("outbound_profit", "已核算订单利润"),
            ListColumn("new_customer_count", "新增客户数"),
            ListColumn("new_lead_count", "新增需求数"),
            ListColumn("recognized_income", "核算收入"),
            ListColumn("recognized_expense", "核算支出"),
            ListColumn("operating_profit", "经营利润"),
            ListColumn("net_profit", "净利润"),
        ),
    ),
    ListScope(
        code="RPT_BUSINESS_PNL",
        label="报表·业务损益",
        columns=(
            ListColumn("business_mode", "业务模式"),
            ListColumn("order_type", "业务类型", value_set="ORDER_BUSINESS"),
            ListColumn("order_count", "已核算订单数"),
            ListColumn("main_income", "订单收入"),
            ListColumn("cost", "订单支出"),
            ListColumn("main_profit", "订单利润"),
        ),
    ),
    ListScope(
        code="RPT_ORDER_PROFIT",
        label="报表·订单利润明细",
        columns=(
            ListColumn("order_no", "订单号"),
            ListColumn("order_type", "业务类型", value_set="ORDER_BUSINESS"),
            ListColumn("trade_date", "核算日期"),
            ListColumn("status", "状态", value_set="ORDER_STATUS"),
            ListColumn("income", "收入"),
            ListColumn("cost", "订单支出"),
            ListColumn("rebate", "其中：返点"),
            ListColumn("net_profit", "订单利润"),
        ),
    ),
    ListScope(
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
    ),
    ListScope(
        code="STUDIO_COMPARISON",
        label="工作室科目收支对比",
        columns=(
            ListColumn("category", "科目"), ListColumn("direction", "收支"),
            ListColumn("current", "本期"), ListColumn("previous", "上期"), ListColumn("change", "差额"),
        ),
    ),
    ListScope(
        code="STUDIO_CASHFLOW",
        label="工作室运营",
        desktop_only=True,
        columns=(
            ListColumn("flow_no", "流水号"),
            ListColumn("occurred_on", "日期"),
            ListColumn("pool_name", "资金账户"),
            ListColumn("direction", "收支"),
            ListColumn("category", "科目"),
            ListColumn("amount", "金额"),
            ListColumn("source", "来源"),
            ListColumn("occurred_at", "建立时间"),
            ListColumn("operator_user_ids", "操作人"),
            ListColumn("note", "备注"),
            ListColumn("actions", "操作", default_fixed="right"),
        ),
    ),
    ListScope(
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
    ),
    ListScope(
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
    ),
    ListScope(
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
    ),
    ListScope(
        code="PAYROLL",
        label="资金中心·工资发放",
        desktop_only=True,
        columns=(
            ListColumn("user_name", "员工", default_fixed="left"),
            ListColumn("profit", "分润"),
            ListColumn("bonus", "奖金"),
            ListColumn("deduction", "扣款"),
            ListColumn("carry", "上期结转"),
            ListColumn("gross", "扣款前工资"),
            ListColumn("payable", "应付实发"),
            ListColumn("paid", "已发"),
            ListColumn("remaining", "待发"),
            ListColumn("status", "状态"),
            ListColumn("actions", "操作", default_fixed="right"),
        ),
    ),
    ListScope(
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
    ),
    # 四个样本页签为卡片列表，只共享每页条数，没有可调整的表格列。
    ListScope(code="AI_FINDER_TRAINING", label="找号训练", desktop_only=True, columns=()),
    ListScope(code="AI_ARTWORK_TRAINING", label="作图训练", desktop_only=True, columns=()),
    ListScope(code="AI_DESCRIPTION_TRAINING", label="描述训练", desktop_only=True, columns=()),
    ListScope(code="AI_ACQUISITION_TRAINING", label="获客训练", desktop_only=True, columns=()),
    ListScope(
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
    ),
    ListScope(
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
    ),
    ListScope(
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
    ),
    ListScope(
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
    ),
    ListScope(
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
    ),
    ListScope(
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
    ),
    ListScope(
        code="WEIBO_PRODUCTS",
        label="微博铺货·商品管理",
        desktop_only=True,
        columns=(
            ListColumn("code", "我方编码"),
            ListColumn("shelfStatus", "货源状态"),
            ListColumn("priceAlert", "价格变动"),
            ListColumn("latestPrice", "最新价格"),
            ListColumn("priceUpdatedAt", "价格更新时间"),
            ListColumn("cost", "折后提货价"),
            ListColumn("original", "原价"),
            ListColumn("display", "展示价"),
            ListColumn("privatePrice", "挂售价"),
            ListColumn("price", "微博售价"),
            ListColumn("camp", "营地"),
            ListColumn("system", "系统"),
            ListColumn("peerCode", "同行原编码"),
            ListColumn("peer", "同行名称"),
            ListColumn("crab", "螃蟹编码"),
            ListColumn("platform", "发布平台"),
            ListColumn("game", "游戏"),
            ListColumn("listedAt", "上架时间"),
            ListColumn("capturedAt", "采集时间"),
            ListColumn("actions", "操作", default_fixed="right"),
        ),
    ),
)

SCOPE_MAP: dict[str, ListScope] = {scope.code: scope for scope in LIST_SCOPES}


def get_scope(code: str) -> ListScope | None:
    return SCOPE_MAP.get(code)


# 报表导出（GET /reports/{name}/export.csv）与列配置的桥：报表名 → 列作用域。
# 导出据此只导「当前可见列」，并沿用注册表里的中文表头与顺序，
# 使「界面看到的列」与「导出的列」是同一份口径。
REPORT_COLUMN_SCOPES: dict[str, str] = {
    "daily-pnl": "RPT_DAILY_PNL",
    "monthly-pnl": "RPT_MONTHLY_PNL",
    "commission": "RPT_COMMISSION",
    "business-pnl": "RPT_BUSINESS_PNL",
    "order-profit": "RPT_ORDER_PROFIT",
}


def report_scope(report_name: str) -> ListScope | None:
    """报表名对应的列作用域（大小写/空白不敏感）；未登记返回 None。"""
    return get_scope(REPORT_COLUMN_SCOPES.get(report_name.strip().lower(), ""))


__all__ = [
    "ANALYSIS_SCOPES",
    "LIST_SCOPES",
    "REPORT_COLUMN_SCOPES",
    "SCOPE_MAP",
    "ListColumn",
    "ListScope",
    "get_scope",
    "report_scope",
]
