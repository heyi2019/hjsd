from .types import ListColumn, ListScope


LEDGER = ListScope(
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
)

INVENTORY = ListScope(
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
)

INSTALLMENT = ListScope(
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
)

REBATE_DETAIL = ListScope(
    code="REBATE_DETAIL",
    label="返点明细",
    columns=(
        ListColumn("rebate_no", "返点编号"),
        ListColumn("rebate_type", "类型"),
        ListColumn("amount", "金额"),
        ListColumn("proof_files", "支付凭证"),
        ListColumn("collected_on", "返点时间"),
        ListColumn("operator", "操作人"),
        ListColumn("actions", "操作", default_fixed="right"),
    ),
)
