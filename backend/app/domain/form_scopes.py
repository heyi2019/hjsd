"""表单作用域注册表（全站单一事实源，2026-11-18 从 orders 归位 domain 层）。

设置页「表单字段」的作用域清单由此定义，经 GET /order-form-fields/scopes 下发；
前端只消费接口返回的作用域，不再维护第二份清单。
每个作用域对应一个可配置字段的业务表单（弹窗/面板），种子字段见各迁移。

归位原因：lists 域（列表字段标签映射）也引用本清单，属共享领域主数据；
放在 orders 下会让 lists -> orders 形成跨域依赖，参与 stocks 间接环。
"""
from __future__ import annotations

from dataclasses import dataclass

# 这些字段由业务接口契约强制要求，设置只能改展示名称和排序。
REQUIRED_CORE_FIELDS: dict[str, frozenset[str]] = {
    "HS": frozenset({"payment_pool_id", "business_responsible_ids"}),
    "TH": frozenset({"payment_pool_id", "business_responsible_ids"}),
    "DG": frozenset({"business_responsible_ids"}),
    "INSTCANCEL": frozenset({"refund_amount"}),
    "INVCANCEL": frozenset({"refund_amount"}),
    "INSTFOLLOW": frozenset({"result", "note"}),
    "INSTPAY": frozenset({"pool_id"}),
    "INSTSETTLE": frozenset({"pool_id"}),
    "FUNDTRANSFER": frozenset({"source_pool_id", "target_pool_id", "amount", "occurred_on"}),
    "FUNDDEPOSIT": frozenset({"pool_id", "amount", "paid_on"}),
    "FUNDRELEASE": frozenset({"amount", "released_on"}),
    "FUNDLOSS": frozenset({"amount", "lost_on", "category", "reason"}),
    "FUNDRECON": frozenset({"pool_id", "reconciled_on", "statement_balance"}),
    "FUNDCLEAR": frozenset({"reason"}),
    "STUDIOEXP": frozenset({"pool_id", "occurred_on", "direction", "category", "amount"}),
}


@dataclass(frozen=True)
class FormScope:
    code: str
    label: str
    group: str


# 分组展示顺序即清单顺序；group code 由各前端映射为中文分组名。
GROUP_ORDER = "ORDER"
GROUP_ORDER_OP = "ORDEROP"
GROUP_INVENTORY = "INVENTORY"
GROUP_CUSTOMER = "CUSTOMER"
GROUP_PARTY = "PARTY"
GROUP_INSTALLMENT = "INSTALLMENT"
GROUP_FUND = "FUND"
GROUP_STUDIO = "STUDIO"
GROUP_SYSTEM = "SYSTEM"

FORM_SCOPES: list[FormScope] = [
    FormScope("SYSREMIND", "业务提醒设置", GROUP_SYSTEM),
    FormScope("SYSGAME", "游戏类型设置", GROUP_SYSTEM),
    FormScope("SYSDICT", "中介业务字典", GROUP_SYSTEM),
    FormScope("SYSFIELD", "表单字段编辑", GROUP_SYSTEM),
    FormScope("SYSORDER", "业务类型设置", GROUP_SYSTEM),
    FormScope("SYSPOOL", "资金账户设置", GROUP_SYSTEM),
    FormScope("SYSPERIOD", "当期设置", GROUP_SYSTEM),
    # -- 订单表单 --
    FormScope("HS", "回收建单", GROUP_ORDER),
    FormScope("TH", "提号建单", GROUP_ORDER),
    FormScope("DG", "代挂建单", GROUP_ORDER),
    # -- 订单操作 --
    FormScope("ORDERCANC", "取消", GROUP_ORDER_OP),
    FormScope("ALLOCATION", "订单分润", GROUP_ORDER_OP),
    FormScope("REFUND", "资金收支", GROUP_ORDER_OP),
    # -- 库存操作 --
    FormScope("SALEREC", "回收售出", GROUP_INVENTORY),
    FormScope("SALETH", "提号售出", GROUP_INVENTORY),
    FormScope("SALEDG", "代挂售出", GROUP_INVENTORY),
    FormScope("CONSIGN", "寄售", GROUP_INVENTORY),
    FormScope("INVREBATE", "返点", GROUP_INVENTORY),
    FormScope("INVREFUND", "取消", GROUP_INVENTORY),
    FormScope("INVEDIT", "编辑", GROUP_INVENTORY),
    FormScope("INVOID", "下架", GROUP_INVENTORY),
    # -- 客户 --
    FormScope("LEAD", "客户需求池", GROUP_CUSTOMER),
    FormScope("LEADCLOSE", "关闭需求", GROUP_CUSTOMER),
    FormScope("LEADCONVERT", "需求转单", GROUP_CUSTOMER),
    # -- 建档 --
    FormScope("CUSTOMER", "客户建档", GROUP_PARTY),
    FormScope("COUNTERPARTY", "合作方建档", GROUP_PARTY),
    # -- 分期 --
    FormScope("INSTPAY", "分期收款", GROUP_INSTALLMENT),
    FormScope("INSTRECOVER", "分期回收", GROUP_INSTALLMENT),
    FormScope("INSTDELIVER", "交付换绑", GROUP_INSTALLMENT),
    FormScope("INVCANCEL", "取消", GROUP_INSTALLMENT),
    FormScope("INSTCANCEL", "取消退款", GROUP_INSTALLMENT),
    FormScope("INSTSETTLE", "提前结清", GROUP_INSTALLMENT),
    FormScope("INSTDEFAULT", "违约登记", GROUP_INSTALLMENT),
    FormScope("INSTWAIVE", "减免", GROUP_INSTALLMENT),
    FormScope("INSTFOLLOW", "催收跟进", GROUP_INSTALLMENT),
    FormScope("INSTEXTEND", "延期", GROUP_INSTALLMENT),
    # -- 资金 --
    FormScope("FUNDDEPOSIT", "押金占用", GROUP_FUND),
    FormScope("FUNDTRANSFER", "资金划转", GROUP_FUND),
    FormScope("FUNDPAYROLL", "工资发放", GROUP_FUND),
    FormScope("FUNDRECON", "对账", GROUP_FUND),
    FormScope("FUNDCLEAR", "核销", GROUP_FUND),
    FormScope("FUNDRELEASE", "释放", GROUP_FUND),
    FormScope("FUNDLOSS", "损失", GROUP_FUND),
    # -- 工作室 --
    FormScope("STUDIOEXP", "工作室收支登记", GROUP_STUDIO),
]

RETIRED_FORM_SCOPES = frozenset({
    "ORDDELETE", "INVDELETE", "ORDERLINK", "FUNDREJECT", "STUDIOREJ",
    "FUNDLOCK", "INSTRESALE", "REBATE",
    "FUNDCANCEL", "STUDIOREV", "ORDEREDIT", "FUNDFLOW", "FUNDREVERSE", "FUNDREPAIR",
})
SCOPE_CODES: frozenset[str] = frozenset(scope.code for scope in FORM_SCOPES)


def list_scopes() -> list[dict[str, str]]:
    """按分组聚合的清单，供响应模型直接使用。"""
    return [{"code": s.code, "label": s.label, "group": s.group} for s in FORM_SCOPES]


__all__ = ["FORM_SCOPES", "FormScope", "SCOPE_CODES", "list_scopes"]
