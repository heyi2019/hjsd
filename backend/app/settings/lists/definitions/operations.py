from .types import ListColumn, ListScope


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


RPT_PAYROLL_EXPENSES = ListScope(
    code="RPT_PAYROLL_EXPENSES",
    label="报表·人员薪资",
    columns=(
        ListColumn("employee_name", "员工"),
        ListColumn("period_start", "核算周期"),
        ListColumn("paid_on", "发放日期"),
        ListColumn("recognized_on", "工资归属日"),
        ListColumn("gross", "工资支出"),
        ListColumn("deduction", "工资扣款"),
        ListColumn("net", "实发工资"),
    ),
)

RPT_INVESTMENT = ListScope(
    code="RPT_INVESTMENT",
    label="报表·投资与收益",
    columns=(
        ListColumn("month", "月份"),
        ListColumn("investment", "投资款"),
        ListColumn("operating_profit", "经营利润"),
        ListColumn("withdrawal", "利润提取"),
    ),
)

RPT_MONTHLY_PNL = ListScope(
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
        ListColumn("order_net_profit", "订单净利润"),
        ListColumn("studio_expense", "工作室支出"),
        ListColumn("studio_net", "工作室净收支"),
        ListColumn("rebate_income", "其中：返点"),
        ListColumn("operating_profit", "经营利润"),
    ),
)

RPT_COMMISSION = ListScope(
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
)

RPT_DAILY_PNL = ListScope(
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
        ListColumn("order_net_profit", "订单净利润"),
        ListColumn("studio_net", "工作室净收支"),
        ListColumn("new_customer_count", "新增客户数"),
        ListColumn("new_lead_count", "新增需求数"),
        ListColumn("recognized_income", "核算收入"),
        ListColumn("recognized_expense", "核算支出"),
        ListColumn("operating_profit", "经营利润"),
        ListColumn("net_profit", "净利润"),
    ),
)

RPT_BUSINESS_PNL = ListScope(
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
)

RPT_ORDER_PROFIT = ListScope(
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
        ListColumn("personnel_cost", "人员分润"), ListColumn("order_net_profit", "每单净利润"),
    ),
)

WEIBO_PRODUCTS = ListScope(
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
)
