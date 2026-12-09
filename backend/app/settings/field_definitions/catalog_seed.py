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
Vw==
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
