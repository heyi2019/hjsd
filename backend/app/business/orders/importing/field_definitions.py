"""订单导入主表的字段、分组和资金凭证映射；供模板、解析和预检共用。"""
from dataclasses import dataclass


@dataclass(frozen=True)
class PostingField:
    amount: str
    timestamp: str
    operator: str
    direction: str = "IN"
    rebate_type: str | None = None


POSTING_FIELDS = (
    PostingField("收入", "收入时间", "收入操作人"),
    PostingField("支出", "支出时间", "支出操作人", direction="OUT"),
    PostingField("买号返点", "买号返点时间", "买号返点操作人", rebate_type="BUY"),
    PostingField("卖号返点", "卖号返点时间", "卖号返点操作人", rebate_type="SELL"),
)
POSTING_OPERATOR_COLUMNS = tuple(field.operator for field in POSTING_FIELDS)
PRICE_BY_ORDER_TYPE = {"HS": "回收价", "TH": "提号价"}
PRICE_COLUMNS = frozenset(PRICE_BY_ORDER_TYPE.values())

# 每项同时定义存储键、表头和参考说明，不用列号推断业务分组。
FIELD_GROUPS = (
    ("基础信息", (
        ('inventory_type', '业务类型', '下拉选择：回收 / 提号 / 代挂'),
        ('account_game_type', '游戏类型', '{game}'),
        ('account_game_account', '游戏账号/产品', '00123456'),
    )),
    ("入库", (
        ('recovery_price', '回收价', '回收必填，其他留空'),
        ('pickup_price', '提号价', '提号必填，其他留空'),
        ('inventory_entry_at', '入库时间', '2026-10-01 10:00'),
        ('inventory_operator', '入库操作人', '{operator}'),
    )),
    ("出库", (
        ('sale_amount', '售出金额', '回收/提号必填；代挂选填'),
        ('profit_base', '代挂利润', '代挂已售必填（可为0），其他留空'),
        ('sale_at', '售卖时间', '2026-10-03 14:00'),
        ('sale_operator', '售卖操作人', '{operator}'),
    )),
    ("资金收支", (
        ('income', '收入', '无则留空'),
        ('income_at', '收入时间', '有金额时填写时间'),
        ('income_operator', '收入操作人', '下拉选择，留空沿用入库操作人'),
        ('expense', '支出', '无则留空'),
        ('expense_at', '支出时间', '有金额时填写时间'),
        ('expense_operator', '支出操作人', '下拉选择，留空沿用入库操作人'),
    )),
    ("返点", (
        ('buy_rebate', '买号返点', '无则留空'),
        ('buy_rebate_at', '买号返点时间', '有金额时填写时间'),
        ('buy_rebate_operator', '买号返点操作人', '下拉选择，留空沿用入库操作人'),
        ('sell_rebate', '卖号返点', '无则留空'),
        ('sell_rebate_at', '卖号返点时间', '有金额时填写时间'),
        ('sell_rebate_operator', '卖号返点操作人', '下拉选择，留空沿用入库操作人'),
    )),
)
MAIN_FIELDS = tuple((key, label) for _, fields in FIELD_GROUPS for key, label, _ in fields)
MAIN_FIELD_GROUPS = {key: group for group, fields in FIELD_GROUPS for key, _, _ in fields}
MAIN_FIELD_EXAMPLES = {label: example for _, fields in FIELD_GROUPS for _, label, example in fields}
OPERATOR_COLUMNS = tuple(label for _, label in MAIN_FIELDS if label.endswith("操作人"))
