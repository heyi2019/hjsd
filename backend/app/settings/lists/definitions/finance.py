from .types import ListColumn, ListScope


CASHFLOW = ListScope(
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
        ListColumn("proof_files", "支付凭证"),
        ListColumn("source", "来源", value_set="FUND_FLOW_SOURCE"),
        ListColumn("operator", "操作人"),
        ListColumn("note", "备注"),
    ),
)

FUND_POOLS = ListScope(
    code="FUND_POOLS",
    label="资金中心·资金账户",
    columns=(
        ListColumn("pool_code", "资金账户"),
        ListColumn("status", "状态", value_set="POOL_STATUS"),
        ListColumn("income", "收入"),
        ListColumn("expense", "支出"),
        ListColumn("deposit_held", "押金"),
        ListColumn("available", "可用余额"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

DEPOSITS = ListScope(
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
)

PROOF_CHECKS = ListScope(
    code="PROOF_CHECKS",
    label="资金中心·凭证核对",
    desktop_only=True,
    columns=(
        ListColumn("order_no", "订单号"),
        ListColumn("flow_no", "流水号"),
        ListColumn("occurred_on", "日期"),
        ListColumn("pool_name", "资金账户"),
        ListColumn("amount", "流水金额"),
        ListColumn("proof_amount", "凭证金额"),
        ListColumn("difference", "差额"),
        ListColumn("issues", "异常类型"),
        ListColumn("proof_files", "凭证"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

RECONCILIATIONS = ListScope(
    code="RECONCILIATIONS",
    label="资金中心·资金对账",
    columns=(
        ListColumn("pool", "资金账户"),
        ListColumn("reconciled_on", "对账日期"),
        ListColumn("proof_files", "对账凭证"),
        ListColumn("system_balance", "系统余额"),
        ListColumn("statement_balance", "账面余额"),
        ListColumn("difference", "差异"),
        ListColumn("status", "状态", value_set="RECONCILIATION_STATUS"),
        ListColumn("operator", "操作人"),
        ListColumn("operation_operators", "动作操作人"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

STUDIO_COMPARISON = ListScope(
    code="STUDIO_COMPARISON",
    label="工作室科目收支对比",
    columns=(
        ListColumn("category", "科目"), ListColumn("direction", "收支"),
        ListColumn("current", "本期"), ListColumn("previous", "上期"), ListColumn("change", "差额"),
    ),
)

STUDIO_CASHFLOW = ListScope(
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
        ListColumn("proof_files", "支付凭证"),
        ListColumn("source", "来源"),
        ListColumn("occurred_at", "建立时间"),
        ListColumn("operator_user_ids", "操作人"),
        ListColumn("note", "备注"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)

PAYROLL = ListScope(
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
)
