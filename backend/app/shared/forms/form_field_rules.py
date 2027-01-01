"""shared.forms.form_field_rules：表单字段的枚举常量、键格式校验与 form_extra 规则校验。"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

import re
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.enums import OrderType
from app.domain.trade_models.form_config import OrderFormField
from app.domain.users import User
from app.domain.form_scopes import RETIRED_FORM_SCOPES, SCOPE_CODES
from app.domain.options import OptionSet
from app.shared.forms.form_field_value import field_is_required, has_field_value, validate_field_value, validate_field_value_for_edit
from app.shared.options.option_archive import archived_option_values

FIELD_TYPES = ("TEXT", "NUMBER", "DATE", "BOOLEAN", "SELECT", "MULTI_SELECT")


FIELD_SECTIONS = (
    "EXTRA",
    "ACCOUNT_PRODUCT",
    "PARTICIPANT",
    "FINANCE",
    "BUSINESS",
    "DELIVER",
    "OPERATION",
)


REQUIRED_WHEN_OPS = ("eq", "ne", "filled")


FIELD_KEY_PATTERN = re.compile(r"^[a-z][a-z0-9_]*$")


ORDER_TYPE_CODE_PATTERN = re.compile(r"^[A-Z0-9]{2,16}$")

BUSINESS_RESPONSIBLE_FIELD_KEY = "business_responsible_ids"
BUSINESS_RESPONSIBLE_ORDER_TYPES = set(OrderType.values())


SECTION_KEY_PATTERN = re.compile(r"^[A-Z][A-Z0-9_]{0,31}$")


_UNSET: Any = object()


def reject_retired_form_config_access(code: str, field_key: str | None = None) -> None:
    """拒绝访问已下线的表单配置。"""
    if code == "SYSPOOL" and field_key == "pool_type":
        raise Validation("资金账户用途类型已下线", details={"field": "field_key", "value": field_key})
    if code in RETIRED_FORM_SCOPES:
        raise Validation("该表单配置已停用", details={"field": "order_type_code", "value": code})


def normalize_form_scope(value: str) -> str:
    """把表单作用域归一化为注册表中的唯一编码。

    表单值是跨订单、库存、分期和资金的共享契约；未知编码必须立即失败，
    否则字段值会被静默存储或丢弃，导致前后端表单看似成功但无法回显。
    """
    code = str(value or "").strip().upper()
    if code not in SCOPE_CODES:
        raise Validation("表单作用域不存在", details={"field": "form_extra_scope", "value": value})
    return code


def _validate_section(section: str) -> None:
    if not isinstance(section, str) or not SECTION_KEY_PATTERN.fullmatch(section.strip()):
        raise Validation("字段归属板块键不合法", details={"field": "section", "value": section})


def _normalize_required_when(
    session: Session,
    *,
    order_type_code: str,
    field_key: str,
    required_when: Any,
) -> dict[str, Any] | None:
    """归一化「条件必填」条件：校验依赖字段存在、运算符合法、触发值匹配运算符。

    条件与 required 互斥，由调用方在 required=True 时不写入本字段。
    """
    if required_when is None:
        return None
    if not isinstance(required_when, Mapping):
        raise Validation("required_when 必须为对象", details={"field": "required_when"})
    dep = str(required_when.get("field") or "").strip()
    if not dep:
        raise Validation(
            "条件必填需指定依赖字段", details={"field": "required_when.field"}
        )
    if dep == field_key:
        raise Validation(
            "条件必填的依赖字段不能是自身", details={"field": "required_when.field", "value": dep}
        )
    op = str(required_when.get("op") or "eq").strip()
    if op not in REQUIRED_WHEN_OPS:
        raise Validation(
            f"条件运算符必须为 {REQUIRED_WHEN_OPS}",
            details={"field": "required_when.op", "value": op},
        )
    raw_values = required_when.get("values")
    if isinstance(raw_values, (str, bytes)):
        raise Validation("触发值必须为数组", details={"field": "required_when.values"})
    values = [str(v).strip() for v in (raw_values or []) if str(v).strip()]
    if op in ("eq", "ne") and not values:
        raise Validation(
            "等于/不等于条件需至少一个触发值", details={"field": "required_when.values"}
        )
    if op == "filled" and values:
        raise Validation(
            "「有值」条件不接受触发值", details={"field": "required_when.values"}
        )
    dep_row = session.scalar(
        select(OrderFormField).where(
            OrderFormField.order_type_code == order_type_code,
            OrderFormField.field_key == dep,
            OrderFormField.is_active.is_(True),
        )
    )
    if dep_row is None:
        # 依赖字段既不能不存在，也不能已停用：停用的字段不会被前端渲染，
        # 条件必填会静默失效。历史数据允许保留，但不得再新增悬空依赖。
        raise Validation(
            "条件必填的依赖字段不存在或已停用",
            details={"field": "required_when.field", "value": dep},
        )
    if any((dep_row.required_when or {}).get(key) for key in ("hide_when_unmet", "readonly_when_unmet")):
        raise Validation("不能依赖可能被隐藏或只读的字段", details={"field": "required_when.field"})
    result: dict[str, Any] = {"field": dep, "op": op, "values": values or None}
    if required_when.get("second") is not None:
        if order_type_code not in {"HS", "TH", "DG"}:
            raise Validation("组合条件仅适用于建单自定义字段")
        second = required_when["second"]
        if not isinstance(second, Mapping) or set(second) - {"field", "op", "values"}:
            raise Validation("第二条件格式错误")
        result["second"] = _normalize_required_when(
            session, order_type_code=order_type_code, field_key=field_key, required_when=second,
        )
        result["join"] = required_when.get("join", "all")
        if result["join"] not in ("all", "any"):
            raise Validation("组合方式必须为全部或任一")
    if required_when.get("hide_when_unmet") and required_when.get("readonly_when_unmet"):
        raise Validation("条件隐藏和只读不能同时启用")
    if required_when.get("readonly_when_unmet"):
        if order_type_code not in {"HS", "TH", "DG"}:
            raise Validation("条件只读仅适用于建单自定义字段")
        result["readonly_when_unmet"] = True
    if required_when.get("hide_when_unmet"):
        if order_type_code not in {"HS", "TH", "DG"}:
            raise Validation("条件隐藏仅适用于建单自定义字段")
        result["hide_when_unmet"] = True
    return result


def _normalize_field_options(
    field_type: str,
    options: Sequence[Any] | None,
) -> list[dict[str, str]]:
    """归一化为 [{value,label}] 对象数组。"""
    if options is None:
        raw: list[Any] = []
    elif isinstance(options, (str, bytes)):
        raise Validation("字段选项必须为数组", details={"field": "options"})
    else:
        raw = list(options)
    if field_type not in ("SELECT", "MULTI_SELECT"):
        if raw:
            raise Validation("非选择型字段不能配置选项", details={"field": "options"})
        return []
    normalized: list[dict[str, str]] = []
    seen: set[str] = set()
    for option in raw:
        if isinstance(option, Mapping) and "value" in option:
            v = str(option.get("value", "")).strip()
            l = str(option.get("label", v)).strip() or v
            if not v:
                raise Validation("字段选项 value 不能为空", details={"field": "options"})
            item = {"value": v, "label": l}
            if "disabled" in option:
                if not isinstance(option["disabled"], bool):
                    raise Validation("选项停用状态必须为布尔值", details={"field": "options"})
                item["disabled"] = option["disabled"]
            if "is_default" in option:
                if not isinstance(option["is_default"], bool):
                    raise Validation("选项默认状态必须为布尔值", details={"field": "options"})
                item["is_default"] = option["is_default"]
        else:
            raise Validation("字段选项须为对象", details={"field": "options"})
        if not item["value"]:
            raise Validation("字段选项不能为空", details={"field": "options"})
        if item["value"] in seen:
            raise Validation("字段选项不能重复", details={"field": "options"})
        seen.add(item["value"])
        normalized.append(item)
    defaults = [item for item in normalized if item.get("is_default")]
    if len(defaults) > 1 or any(item.get("disabled") for item in defaults):
        raise Validation("默认选项只能有一个，且须为启用状态", details={"field": "options"})
    if not normalized:
        raise Validation("选择型字段至少需要一个选项", details={"field": "options"})
    return normalized


def merge_form_extra_for_edit(
    session: Session,
    *,
    order_type_code: str,
    existing: Mapping[str, Any] | None,
    values: Mapping[str, Any] | None,
) -> dict[str, Any]:
    """替换当前表单可编辑字段，保留其他表单和停用字段的历史值。"""
    if values is None:
        return dict(existing or {})
    scope = normalize_form_scope(order_type_code)
    editable_keys = set(session.scalars(select(OrderFormField.field_key).where(
        OrderFormField.order_type_code == scope,
        OrderFormField.is_custom.is_(True),
        OrderFormField.is_active.is_(True),
    )))
    return {**{key: value for key, value in (existing or {}).items() if key not in editable_keys}, **values}


_DELIVERY_OPTIONS = {
    "intermediary_platform": "INTERMEDIARY_PLATFORM",
    "intermediary_type": "INTERMEDIARY_TYPE",
    "compensation_type": "COMPENSATION_TYPE",
}


def validate_delivery_options(
    session: Session,
    *,
    values: Mapping[str, Any],
    existing: Mapping[str, Any] | None = None,
) -> None:
    """新选项须可用，历史单未修改的交付信息及名称快照保持原样。"""
    old = existing or {}
    changed = {
        key: _DELIVERY_OPTIONS[key.removeprefix("sell_")] for key, value in values.items()
        if key.removeprefix("sell_") in _DELIVERY_OPTIONS and value != old.get(key)
    }
    if not changed:
        return
    # 持有共享锁至订单事务结束，防止校验通过后词典被同时删除或停用。
    groups = set(changed.values())
    rows = {row.code: row for row in session.scalars(
        select(OptionSet).where(OptionSet.code.in_(groups)).order_by(OptionSet.code)
        .with_for_update(read=True).execution_options(populate_existing=True)
    )}
    for key, group in changed.items():
        value = values[key]
        if value is None or value == "":
            continue
        row = rows.get(group)
        if row is None and not archived_option_values(session, group):
            # 从未配置过该词典的旧工作室兼容原有文本输入。
            continue
        options = row.options if row else []
        choice = next((item for item in options or [] if item.get("value") == value), None)
        if choice is None:
            raise Validation("选项已失效，请重新选择", details={"field": key})
        if choice.get("disabled"):
            raise Validation("选项已停用，请重新选择", details={"field": key})
    for prefix in ("", "sell_"):
        keys = ("intermediary_type", "compensation_type")
        if any(prefix + key in changed for key in keys):
            validate_compensation_required(session, values={
                key: values.get(prefix + key, old.get(prefix + key)) for key in keys
            })


def load_form_definitions(session: Session, scope: str) -> list[OrderFormField]:
    """一次读取当前表单，保留停用预置项，以区分配置停用与未配置。"""
    return list(session.scalars(select(OrderFormField).where(
        OrderFormField.order_type_code == normalize_form_scope(scope),
    ).order_by(OrderFormField.sort_order, OrderFormField.id)))


def validate_form_extra(
    session: Session,
    *,
    order_type_code: str,
    values: Mapping[str, Any] | None,
    context: Mapping[str, Any] | None = None,
    existing: Mapping[str, Any] | None = None,
    required_preset_keys: tuple[str, ...] = (),
    form_definitions: list[OrderFormField] | None = None,
) -> dict[str, Any]:
    """校验任意设置→表单字段作用域的扩展值。

    表单字段配置虽然历史上以 ``order_type_code`` 命名，但现在覆盖订单、
    库存操作、分期、资金、客户等全部作用域。值仍采用同一 JSON 约定；
    已删除/停用字段的历史键允许继续保留，以保证历史单据可读。
    """
    scope = normalize_form_scope(order_type_code)
    normalized = dict(values or {})
    if scope in {"ORDERCANC", "INVOID", "INVREFUND"} and BUSINESS_RESPONSIBLE_FIELD_KEY in normalized:
        raise Validation("请在订单资料中修改入库操作人")
    if scope in {"HS", "TH", "DG", "SALEREC", "SALETH", "SALEDG"}:
        validate_delivery_options(session, values=normalized, existing=existing)
    effective_values = {**(existing or {}), **normalized}
    condition_values = {**effective_values, **(context or {})}
    # 与表单字段列表的显示顺序一致，多项同时缺失时提示稳定。
    fields = form_definitions if form_definitions is not None else load_form_definitions(session, scope)
    active_custom = [field for field in fields if field.is_active and field.is_custom]
    definitions = {field.field_key: field for field in active_custom}
    for field_key, value in normalized.items():
        definition = definitions.get(field_key)
        if definition is None:
            # 已删除/停用字段的历史键允许保留（宽松域契约）。
            continue
        # 运行期动态字段允许空选项；校验结果不写回，本域保留提交原值。
        if existing is not None and field_key in existing:
            validate_field_value_for_edit(definition, value, existing[field_key])
        else:
            validate_field_value(definition, value, strict=False)

    for definition in active_custom:
        if field_is_required(definition, condition_values) and not has_field_value(effective_values.get(definition.field_key)):
            raise Validation(f"字段 {definition.label} 必填", details={"field_key": definition.field_key})

    # 预置字段（is_custom=False）的条件必填此前被绕过：这些字段的值同样随 form_extra
    # 上报，但上面的必填校验只遍历 is_custom 字段，导致 API 直连可绕过「条件必填」硬约束
    # （前端已强制，后端却放行）。这里只补「带真实 required_when 条件」的预置字段；
    # 普通必填预置字段（值走专门 payload，如金额/原因/业务负责人）仍由各自业务逻辑校验，
    # 避免误伤。历史 JSON null 脏数据反序列化为 None，被 isinstance 过滤，不会误判。
    preset_conditional = (field for field in fields if field.is_active and not field.is_custom)
    for definition in preset_conditional:
        if scope == "TH" and definition.field_key == "supplier_source" and (context or {}).get("_existing_supplier"):
            continue
        # 操作前置条件只看调用方核实的上下文，不接受扩展字段代填。
        if definition.field_key in required_preset_keys:
            if field_is_required(definition, condition_values) and not has_field_value((context or {}).get(definition.field_key)):
                raise Validation(f"字段 {definition.label} 必填", details={"field_key": definition.field_key})
            continue
        if scope in {"HS", "TH"} and definition.field_key == "payment_pool_id":
            # 初始付款接口强制提供资金账户，历史条件不能阻止无付款的录入。
            continue
        condition = definition.required_when
        if not (isinstance(condition, Mapping) and condition.get("field")):
            continue
        if field_is_required(definition, condition_values) and not has_field_value(condition_values.get(definition.field_key)):
            raise Validation(f"字段 {definition.label} 必填", details={"field_key": definition.field_key})
    return normalized


def validate_business_responsible(
    session: Session,
    *,
    order_type_code: str,
    values: Mapping[str, Any] | None,
    context: Mapping[str, Any] | None = None,
    field_key: str = BUSINESS_RESPONSIBLE_FIELD_KEY,
    fallback_label: str = "业务操作人",
) -> None:
    """校验三类账号订单的业务负责人核心字段。"""
    if order_type_code not in BUSINESS_RESPONSIBLE_ORDER_TYPES:
        return
    definition = session.scalar(
        select(OrderFormField).where(
            OrderFormField.order_type_code == order_type_code,
            OrderFormField.field_key == field_key,
            OrderFormField.is_active.is_(True),
        )
    )
    raw = (values or {}).get(field_key)
    label = definition.label if definition is not None else fallback_label
    if field_key != BUSINESS_RESPONSIBLE_FIELD_KEY and raw in (None, []) and (definition is None or not field_is_required(definition, {**(context or {}), **(values or {})})):
        return
    if not isinstance(raw, list) or not raw or any(
        isinstance(item, bool) or not isinstance(item, int) or item <= 0 for item in raw
    ):
        raise Validation(
            f"字段 {label} 必填",
            details={"field_key": field_key},
        )
    if len(set(raw)) != len(raw):
        raise Validation(
            f"字段 {label} 不能重复选择",
            details={"field_key": field_key},
        )
    active_ids = set(session.scalars(select(User.id).where(User.id.in_(raw), User.is_active.is_(True))))
    if active_ids != set(raw):
        raise Validation(
            f"字段 {label} 必须选择在职员工",
            details={"field_key": field_key},
        )


def validate_compensation_required(
    session: Session,
    *,
    values: Mapping[str, Any] | None,
) -> None:
    """「包赔类型必填」与前端 compensationEnabled 同源（按 COMPENSATION behavior 判断）。

    中介类型选项带 COMPENSATION 业务含义（即「包赔」）时，包赔类型必填。
    该规则历史上同时写在 required_when（钉死 value 编码）与前端 behavior 判断两处，
    钉死 value 会在「删除再新增包赔选项」后漂移（旧 value 归档不可复用，新 value 不再命中，
    前端 behavior 却自动跟随新选项）。现统一为 behavior 单一事实源：后端查字典的
    COMPENSATION 标记，与前端 hasOptionBehavior 完全同源，不再依赖 required_when 钉死 value。
    """
    effective = values or {}
    intermediary_type = effective.get("intermediary_type")
    if not intermediary_type:
        return
    row = session.scalar(select(OptionSet).where(OptionSet.code == "INTERMEDIARY_TYPE"))
    if row is None:
        return
    is_compensation = any(
        item.get("value") == intermediary_type and item.get("behavior") == "COMPENSATION"
        for item in (row.options or [])
    )
    if is_compensation and not has_field_value(effective.get("compensation_type")):
        raise Validation("字段 包赔类型 必填", details={"field_key": "compensation_type"})
