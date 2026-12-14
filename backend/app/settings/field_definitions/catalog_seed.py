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
from app.settings.field_definitions.value_labels import CASHFLOW_VALUE_LABELS, NESTED_VALUE_LABELS, PARTY_STATUS_LABELS
from app.shared.fixed_option_codes import WECHAT_FOLLOWUP_STATUS_CODE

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

# 订单分润（ALLOCATION）作用域的三档操作人覆盖开关字段：作为「分润保存时是否回写覆盖」
# 的配置载体。字段键与 write.py 回写键、candidates.py 取数键一致；这里只承载开关配置，
# 不参与建单表单渲染。override_allowed 默认值：入库/售出允许覆盖，运营不允许覆盖。
ALLOCATION_OVERRIDE_FIELD_SEEDS = (
    ("business_responsible_ids", "入库操作人", True),
    ("sell_responsible_ids", "售出操作人", True),
    ("operation_responsible_ids", "运营操作人", False),
)


def seed_allocation_override_fields(session: Session, *, actor: str = "system", existing_fields: dict[tuple[str, str], OrderFormField] | None = None) -> None:
    """注册订单分润三档覆盖开关字段；重复执行不覆盖管理员已保存的开关配置。"""
    if existing_fields is None:
        existing_fields = {(row.order_type_code, row.field_key): row for row in session.scalars(select(OrderFormField)).all()}
    for index, (field_key, label, override_allowed) in enumerate(ALLOCATION_OVERRIDE_FIELD_SEEDS):
        key = ("ALLOCATION", field_key)
        if key in existing_fields:
            continue
        field = OrderFormField(
            order_type_code="ALLOCATION",
            field_key=field_key,
            label=label,
            field_type="MULTI_SELECT",
            options=None,
            flow_direction=None,
            required=False,
            required_when=None,
            is_active=True,
            sort_order=50 + index * 10,
            locked=True,
            is_custom=False,
            section="OPERATOR",
            override_allowed=override_allowed,
            note="分润保存时是否回写覆盖该操作人",
            created_by=actor,
            updated_by=actor,
        )
        session.add(field)
        existing_fields[key] = field


_CATALOG_BLOB = """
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
0HJK1QKb5ZQqYfb9z/8fHCoxZQ==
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
    builtins = frozenset(row["code"] for row in data["option_sets"]) | {"BUSINESS_PERIOD", "STUDIO_INCOME_ITEM", "GAME_REFERENCE_ARCHIVE", "OPTION_ITEM_ARCHIVE", CUSTOM_DICTIONARY_REGISTRY, WECHAT_FOLLOWUP_STATUS_CODE}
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
    if values.get("code") in {"CUSTOMER_STATUS", "COUNTERPARTY_STATUS"}:
        return {**values, "options": [{"value": key, "label": label} for key, label in PARTY_STATUS_LABELS.items()]}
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
    if WECHAT_FOLLOWUP_STATUS_CODE not in existing_options:
        followup = OptionSet(code=WECHAT_FOLLOWUP_STATUS_CODE, label="微信跟进状态", group="CUSTOMER", editable=True,
                             options=[], created_by=actor, updated_by=actor)
        session.add(followup)
        existing_options[followup.code] = followup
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
            # 审计动作和档案状态是只读系统字典，产品文案变更时要修正已有 dev/本地库，
            # 不能只在首次建库时写入，否则旧库会持续覆盖前端固定口径。
            if values["code"] in {"AUDIT_ACTION", "CUSTOMER_STATUS", "COUNTERPARTY_STATUS"} and existing.options != values["options"]:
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
    seed_allocation_override_fields(session, actor=actor, existing_fields=existing_fields)
    for scope in ("INSTPAY", "INSTSETTLE"):
        if (scope, "pool_id") not in existing_fields:
            session.add(OrderFormField(order_type_code=scope, field_key="pool_id", label="本次收款账户",
                field_type="SELECT", required=True, is_active=True, locked=True, is_custom=False,
                sort_order=10, section="FINANCE", created_by=actor, updated_by=actor))
    for scope, label in (("INSTDEFAULT", "违约原因"), ("INSTWAIVE", "减免原因"), ("INSTEXTEND", "展期原因"), ("INSTCANCEL", "取消原因")):
        if (scope, "reason") not in existing_fields:
            session.add(OrderFormField(order_type_code=scope, field_key="reason", label=label,
                field_type="TEXT", required=True, is_active=True, locked=True, is_custom=False,
                sort_order=10, section="OPERATION", created_by=actor, updated_by=actor))
    for scope in ("INSTCANCEL", "INVCANCEL"):
        for key, label, kind, required in (("refund_amount", "实际退款金额", "NUMBER", True), ("refund_pool_id", "退款账户", "SELECT", False)):
            if (scope, key) not in existing_fields:
                session.add(OrderFormField(order_type_code=scope, field_key=key, label=label, field_type=kind,
                    required=required, is_active=True, locked=True, is_custom=False, sort_order=20,
                    section="FINANCE", created_by=actor, updated_by=actor))
    for scope in ("HS", "DG"):
        if (scope, "customer_id") not in existing_fields:
            session.add(OrderFormField(order_type_code=scope, field_key="customer_id", label="客户", field_type="SELECT",
                required=True, is_active=True, locked=False, is_custom=False, sort_order=10,
                section="PARTICIPANT", created_by=actor, updated_by=actor))
    session.flush()
