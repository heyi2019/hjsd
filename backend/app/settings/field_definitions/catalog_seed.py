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
    "SYSGAME": [("game_type_name", "游戏类型", "TEXT", True), ("channel_regions", "渠道／区服", "MULTI_SELECT", False), ("is_default", "默认类型", "BOOLEAN", False)],
    "SYSDICT": [("option", "字典项", "TEXT", True)],
    "SYSFIELD": [("field_key", "字段键", "TEXT", True), ("label", "标签", "TEXT", True), ("field_type", "类型", "SELECT", False), ("section", "归属板块", "SELECT", False), ("flow_direction", "资金流向性质", "SELECT", False), ("options", "选项（值 / 展示名）", "MULTI_SELECT", False), ("required", "必填", "BOOLEAN", False), ("cond_field", "条件必填·依赖字段", "SELECT", False), ("cond_op", "条件", "SELECT", False), ("cond_values", "触发值", "MULTI_SELECT", False), ("sort_order", "排序", "NUMBER", False)],
    "SYSORDER": [("name", "名称", "TEXT", True), ("is_zero_principal", "零本金", "BOOLEAN", False), ("description", "说明", "TEXT", False)],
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
# 不参与建单表单渲染。override_allowed 默认值：仅售出默认允许覆盖。
ALLOCATION_OVERRIDE_FIELD_SEEDS = (
    ("business_responsible_ids", "入库操作人", False),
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
        "BUSINESS_PERIOD", "GAME_REFERENCE_ARCHIVE", "OPTION_ITEM_ARCHIVE", CUSTOM_DICTIONARY_REGISTRY,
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
    for scope in ("INSTPAY", "INSTSETTLE"):
        if (scope, "pool_id") not in existing_fields:
            session.add(OrderFormField(order_type_code=scope, field_key="pool_id", label="本次收款账户",
                field_type="SELECT", required=True, is_active=True, locked=True, is_custom=False,
                sort_order=10, section="FINANCE", created_by=actor, updated_by=actor))
    for rank, (key, label, kind) in enumerate((("result", "跟进结果", "SELECT"), ("note", "沟通备注", "TEXT")), 1):
        if ("INSTFOLLOW", key) not in existing_fields:
            session.add(OrderFormField(order_type_code="INSTFOLLOW", field_key=key, label=label,
                field_type=kind, required=True, is_active=True, locked=True, is_custom=False,
                sort_order=rank * 10, section="OPERATION", created_by=actor, updated_by=actor))
    for scope, label in (("INSTDEFAULT", "违约原因"), ("INSTWAIVE", "减免原因"), ("INSTEXTEND", "延期原因"), ("INSTCANCEL", "取消原因")):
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
