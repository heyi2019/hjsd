"""订单回流导出所需的身份字段。"""
from app.core.errors import Validation


def import_identity_columns(config: dict, *, include_profit_rule: bool = False) -> list[tuple[str, str, bool]]:
    """回流导入所需的身份及规则核对字段；其余台账列遵循可见列配置。"""
    visible = [column for column in config["columns"] if column.get("is_visible")]
    keys = {column["key"] for column in visible}
    labels = {column["label"] for column in visible}
    result = []
    required = [("order_no", "订单号"), ("trade_date", "业务日期"), ("inventory_type", "业务类型")]
    if include_profit_rule:
        required.append(("profit_rule", "分润规则"))
    for key, label in required:
        if key in keys:
            continue
        if label in labels:
            raise Validation("自定义列名与导入必要字段重复", details={"column": label})
        result.append((key, label, True))
    # 未绑定库存的历史订单没有入库操作人，但仍可能有业务操作人。
    if "business_operator" not in keys:
        if "业务操作人" in labels:
            raise Validation("自定义列名与导入必要字段重复", details={"column": "业务操作人"})
        result.append(("business_operator", "业务操作人", True))
    return result
