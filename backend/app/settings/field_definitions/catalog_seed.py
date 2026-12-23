"""内置系统配置种子：选项词典与表单字段。"""
from __future__ import annotations

import base64
from functools import lru_cache
import json
import zlib

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import AccountingAttribute, AuditAction
from app.domain.form_scopes import RETIRED_FORM_SCOPES
from app.domain.options import CUSTOM_DICTIONARY_REGISTRY, OptionSet
from app.domain.trade_models.form_config import OrderFormField
from app.settings.field_definitions.option_sequences import RETIRED_SEQUENCE_KEYS, sync_editable_option_sequences
from app.settings.field_definitions.value_labels import CASHFLOW_VALUE_LABELS, NESTED_VALUE_LABELS, PARTY_STATUS_LABELS
from app.shared.options.fixed_option_codes import WECHAT_FOLLOWUP_STATUS_CODE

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
    "SYSPOOL": [("name", "名称", "TEXT", True), ("is_default", "默认账户", "BOOLEAN", False), ("note", "备注", "TEXT", False)],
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


_CATALOG_BLOB = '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'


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
    return builtins, fixed - {"LEAD_TYPE", "COUNTERPARTY_TYPE"}


def accounting_attribute_options() -> list[dict[str, str]]:
    """核算属性展示与导出复用前端统一文案对应表；取值由领域枚举约束。"""
    labels = CASHFLOW_VALUE_LABELS["accounting_attribute"]
    return [{"value": code, "label": label} for code, label in labels.items() if code in AccountingAttribute.values()]


def _normalized_option_set(values: dict) -> dict:
    """Return the current option dictionary without retired business concepts."""
    if values.get("code") in {"LEAD_TYPE", "COUNTERPARTY_TYPE"}:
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
    session.flush()
    _, fixed = builtin_option_set_policy()
    sync_editable_option_sequences(session, existing_options, fixed=fixed)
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
    for scope in ("HS", "TH", "DG", "SALEREC", "SALETH", "SALEDG"):
        if (scope, "business_proof_images") not in existing_fields:
            ranks = [field.sort_order or 0 for (code, _), field in existing_fields.items()
                     if code == scope and field.section == "EXTRA"]
            session.add(OrderFormField(order_type_code=scope, field_key="business_proof_images", label="业务凭证",
                field_type="TEXT", required=False, is_active=True, locked=True, is_custom=False,
                sort_order=max([0, *ranks]) + 10, section="EXTRA", created_by=actor, updated_by=actor))
    proof_labels = {
        "INVREBATE": "返点凭证",
        "FUNDDEPOSIT": "押金凭证",
        "FUNDRELEASE": "释放凭证",
        "FUNDLOSS": "损失凭证",
        "FUNDTRANSFER": "划转凭证",
        "FUNDRECON": "对账凭证",
        "INSTPAY": "支付凭证",
        "INSTSETTLE": "支付凭证",
        "INSTCANCEL": "支付凭证",
        "INVCANCEL": "支付凭证",
        "ORDERCANC": "退款凭证",
        "INVREFUND": "退回凭证",
        "FUNDPAYROLL": "发放凭证",
    }
    baselines = {"HS": 3050, "TH": 3060, "SALEREC": 2140, "SALETH": 2140, "SALEDG": 2140,
                 "REFUND": 40, "STUDIOEXP": 60, "INSTPAY": 10, "INSTSETTLE": 10, "INSTCANCEL": 20, "INVCANCEL": 20}
    for scope in sorted(baselines.keys() | proof_labels.keys()):
        baseline = baselines.get(scope, 0)
        if (scope, "proof_images") not in existing_fields:
            ranks = [field.sort_order or 0 for (code, _), field in existing_fields.items()
                     if code == scope and field.section == "FINANCE"]
            session.add(OrderFormField(order_type_code=scope, field_key="proof_images", label=proof_labels.get(scope, "支付凭证"),
                field_type="TEXT", required=False, is_active=True, locked=True, is_custom=False,
                sort_order=max([baseline, *ranks]) + 10, section="FINANCE", created_by=actor, updated_by=actor))
        if scope in ("HS", "TH") and (scope, "expense_proof_images") not in existing_fields:
            ranks = [field.sort_order or 0 for (code, key), field in existing_fields.items()
                     if code == scope and field.section == "FINANCE" and key != "proof_images"]
            session.add(OrderFormField(order_type_code=scope, field_key="expense_proof_images", label="支出凭证",
                field_type="TEXT", required=False, is_active=True, locked=True, is_custom=False,
                sort_order=max([baseline, *ranks]) + 20, section="FINANCE", created_by=actor, updated_by=actor))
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
