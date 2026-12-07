"""内置系统配置种子：选项词典与表单字段。"""
from __future__ import annotations

import base64
from functools import lru_cache
import json
import zlib

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import AuditAction
from app.domain.form_scopes import RETIRED_FORM_SCOPES
from app.domain.options import CUSTOM_DICTIONARY_REGISTRY, OptionSet
from app.domain.trade_models.form_config import OrderFormField
from app.settings.field_definitions.value_labels import CASHFLOW_VALUE_LABELS, NESTED_VALUE_LABELS

SALE_PAYMENT_METHOD_OPTIONS = [
    {"value": "FULL", "label": "全款"},
    {"value": "INSTALLMENT", "label": "分期付款"},
]

# 三类账号订单的业务负责人是建单核心字段：选项来自当前在职员工，不来自配置中心手工维护。
# 配置中心仍需要有字段行，用于统一展示、必填和启停配置。
BUSINESS_RESPONSIBLE_FIELD_SEEDS = (
    ("HS", "回收操作人"),
    ("TH", "提号操作人"),
    ("DG", "代挂操作人"),
)

# 系统表单的内置字段；配置编辑器自身也保留字段定义，关键控件由前端强制保留。
SYSTEM_FORM_FIELDS = {
    "SYSREMIND": [("inventoryAgingDays", "库存提醒", "NUMBER", True), ("profitNotificationsEnabled", "分润提醒", "BOOLEAN", False), ("overdueInstallmentsEnabled", "逾期提醒", "BOOLEAN", False)],
    "SYSGAME": [("game_type_name", "游戏类型", "TEXT", True), ("sort_order", "排序", "NUMBER", False), ("channel_regions", "渠道／区服", "MULTI_SELECT", False), ("is_default", "默认类型", "BOOLEAN", False)],
    "SYSDICT": [("option", "字典项", "TEXT", True)],
    "SYSFIELD": [("field_key", "字段键", "TEXT", True), ("label", "标签", "TEXT", True), ("field_type", "类型", "SELECT", False), ("section", "归属板块", "SELECT", False), ("flow_direction", "资金流向性质", "SELECT", False), ("options", "选项（值 / 展示名）", "MULTI_SELECT", False), ("required", "必填", "BOOLEAN", False), ("cond_field", "条件必填·依赖字段", "SELECT", False), ("cond_op", "条件", "SELECT", False), ("cond_values", "触发值", "MULTI_SELECT", False), ("sort_order", "排序", "NUMBER", False)],
    "SYSORDER": [("name", "名称", "TEXT", True), ("is_zero_principal", "零本金", "BOOLEAN", False), ("sort_order", "排序", "NUMBER", False), ("description", "说明", "TEXT", False)],
    "SYSPOOL": [("name", "名称", "TEXT", True), ("pool_type", "用途类型", "SELECT", True), ("is_default", "默认账户", "BOOLEAN", False), ("note", "备注", "TEXT", False)],
    "SYSPERIOD": [("start_day", "每月起始日", "NUMBER", True)],
}


def seed_system_form_fields(session: Session, *, actor: str = "system", existing_fields: dict[tuple[str, str], OrderFormField] | None = None) -> None:
    if existing_fields is None:
        existing_fields = {(row.order_type_code, row.field_key): row for row in session.scalars(select(OrderFormField)).all()}
    for code, fields in SYSTEM_FORM_FIELDS.items():
        for index, (key, label, field_type, required) in enumerate(fields):
            if (code, key) not in existing_fields:
                field = OrderFormField(order_type_code=code, field_key=key, label=label,
                    field_type=field_type, required=required, is_active=True, locked=required,
                    is_custom=False, sort_order=index * 10, section="EXTRA", created_by=actor, updated_by=actor)
                session.add(field)
                existing_fields[(code, key)] = field
    session.flush()


def seed_business_responsible_fields(session: Session, *, actor: str = "system", existing_fields: dict[tuple[str, str], OrderFormField] | None = None) -> None:
    """注册三类建单负责人字段；重复执行不覆盖管理员已保存的配置。"""
    if existing_fields is None:
        existing_fields = {(row.order_type_code, row.field_key): row for row in session.scalars(select(OrderFormField)).all()}
    for order_type_code, label in BUSINESS_RESPONSIBLE_FIELD_SEEDS:
        key = (order_type_code, "business_responsible_ids")
        if key in existing_fields:
            continue
        field = OrderFormField(
                order_type_code=order_type_code,
                field_key="business_responsible_ids",
                label=label,
                field_type="MULTI_SELECT",
                options=None,
                flow_direction=None,
                required=True,
                required_when=None,
                is_active=True,
                sort_order=1070,
                locked=True,
                is_custom=False,
                section="ACCOUNT_PRODUCT",
                note="默认当前员工，可多选",
                created_by=actor,
                updated_by=actor,
            )
        session.add(field)
        existing_fields[key] = field

_CATALOG_BLOB = """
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
0PJimUXQ8mLVA5vlxTr28/c//3+wLIlM
"""


_ORDER_EVENT_OPTIONS = [
    {"value": "BUY", "label": "买号"},
    {"value": "SELL", "label": "售出"},
    {"value": "DELIVER", "label": "交付"},
    {"value": "CANCEL", "label": "取消"},
    {"value": "OPERATE", "label": "运营"},
    {"value": "REBATE", "label": "返点"},
]

@lru_cache(maxsize=1)
def builtin_option_set_policy() -> tuple[frozenset[str], frozenset[str]]:
    """系统词典不可删除；后端固定取值的词典不受历史 editable 标记影响。"""
    data = json.loads(zlib.decompress(base64.b64decode(_CATALOG_BLOB)))
    builtins = frozenset(row["code"] for row in data["option_sets"]) | {"BUSINESS_PERIOD", "STUDIO_INCOME_ITEM", "GAME_REFERENCE_ARCHIVE", "OPTION_ITEM_ARCHIVE", CUSTOM_DICTIONARY_REGISTRY}
    fixed = frozenset(row["code"] for row in data["option_sets"] if not row.get("editable")) | {
        "ALLOCATION_TYPE", "BUSINESS_PERIOD", "GAME_REFERENCE_ARCHIVE", "OPTION_ITEM_ARCHIVE", CUSTOM_DICTIONARY_REGISTRY,
    }
    return builtins, fixed - {"LEAD_TYPE", "POOL_TYPE", "COUNTERPARTY_TYPE"}


def accounting_attribute_options() -> list[dict[str, str]]:
    """核算属性展示与导出复用前端统一文案对应表；取值由领域枚举约束。"""
    from app.domain.enums import AccountingAttribute

    labels = CASHFLOW_VALUE_LABELS["accounting_attribute"]
    return [{"value": code, "label": label} for code, label in labels.items() if code in AccountingAttribute.values()]


def _normalized_option_set(values: dict) -> dict:
    """Return the current option dictionary without retired business concepts."""
    if values.get("code") in {"LEAD_TYPE", "POOL_TYPE", "COUNTERPARTY_TYPE"}:
        return {**values, "editable": True}
    if values.get("code") == "POOL_STATUS":
        labels = {"ACTIVE": "启用", "DISABLED": "停用"}
        return {**values, "options": [
            {**item, "label": labels.get(item.get("value"), item.get("label"))}
            for item in (values.get("options") or [])
        ]}
    if values.get("code") == "LEAD_STATUS":
        return {**values, "options": [
            {**item, "label": "待跟进"} if item.get("value") == "OPEN" and item.get("label") == "未结算" else item
            for item in (values.get("options") or [])
        ]}
    if values.get("code") == "SEQUENCE_KEY":
        from app.settings.field_definitions.sequences import RETIRED_SEQUENCE_KEYS
        return {**values, "options": [item for item in (values.get("options") or []) if item.get("value") not in RETIRED_SEQUENCE_KEYS]}
    if values.get("code") == "FUND_FLOW_ACCOUNTING_ATTRIBUTE":
        return {**values, "editable": False, "options": accounting_attribute_options()}
    if values.get("code") != "ORDER_EVENT_TYPE":
        if values.get("code") != "AUDIT_ACTION":
            return values
        labels = NESTED_VALUE_LABELS["action"]
        existing = {item.get("value"): item for item in (values.get("options") or [])}
        options = []
        for action in AuditAction:
            item = existing.get(action.value, {"value": action.value, "label": action.value})
            options.append({**item, "label": labels.get(action.value, item["label"])})
        return {**values, "options": options}
    return {**values, "options": [*(_ORDER_EVENT_OPTIONS)]}


def seed_catalog(session: Session, *, actor: str = "system") -> None:
    session.flush()
    existing_options = {row.code: row for row in session.scalars(select(OptionSet)).all()}
    existing_fields = {(row.order_type_code, row.field_key): row for row in session.scalars(select(OrderFormField)).all()}
    if "STUDIO_INCOME_ITEM" not in existing_options:
        income = OptionSet(code="STUDIO_INCOME_ITEM", label="收入科目", group="FUND", editable=True,
                           options=[], created_by=actor, updated_by=actor)
        session.add(income)
        existing_options[income.code] = income
    if "BUSINESS_PERIOD" not in existing_options:
        period = OptionSet(code="BUSINESS_PERIOD", label="当期设置", group="BUSINESS", editable=False,
            options=[{"value": "start_day", "label": "16"}], description="每月周期起始日",
            created_by=actor, updated_by=actor)
        session.add(period)
        existing_options[period.code] = period
    data = json.loads(zlib.decompress(base64.b64decode(_CATALOG_BLOB)))
    for raw_values in data["option_sets"]:
        values = _normalized_option_set(raw_values)
        existing = existing_options.get(values["code"])
        if existing:
            if values["code"] == "SEQUENCE_KEY":
                normalized = _normalized_option_set({"code": existing.code, "options": existing.options})["options"]
                if existing.options != normalized:
                    existing.options = normalized
                    existing.updated_by = actor
            # 审计动作是只读系统字典，产品文案变更时要修正已有 dev/本地库，
            # 不能只在首次建库时写入，否则旧库会持续覆盖前端固定口径。
            if values["code"] == "AUDIT_ACTION" and existing.options != values["options"]:
                existing.options = values["options"]
                existing.updated_by = actor
            continue
        values = {**values, "created_by": actor, "updated_by": actor}
        item = OptionSet(**values)
        session.add(item)
        existing_options[item.code] = item
    from app.settings.field_definitions.sequences import initialize_editable_option_sequences
    initialize_editable_option_sequences(session)
    for values in data["order_form_fields"]:
        # 已下线配置不再由新库种子创建。
        if values["order_type_code"] in RETIRED_FORM_SCOPES:
            continue
        if (
            values["order_type_code"] == "ORDERCANC"
            and values["field_key"] == "cancel_amount"
        ):
            values = {**values, "flow_direction": "IN"}
        if (
            values["order_type_code"] in {"SALEREC", "SALETH"}
            and values["field_key"] == "payment_method"
            and not values.get("options")
        ):
            values = {**values, "options": SALE_PAYMENT_METHOD_OPTIONS}
        key = (values["order_type_code"], values["field_key"])
        exists = existing_fields.get(key)
        if exists:
            continue
        values = {**values, "created_by": actor, "updated_by": actor}
        item = OrderFormField(**values)
        session.add(item)
        existing_fields[key] = item
    seed_business_responsible_fields(session, actor=actor, existing_fields=existing_fields)
    seed_system_form_fields(session, actor=actor, existing_fields=existing_fields)
    session.flush()
