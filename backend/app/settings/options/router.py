"""选项词典的管理端点：写入要求管理权限并记录审计。"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import AppError, Conflict, ErrorCode, PermissionDenied, Validation
from app.shared.business_period import PERIOD_CONFIG_CODE, schedule_payroll_period_change
from app.shared.fixed_option_codes import COMPANY_PROFIT_CODE, REMINDER_CODE
from app.core.security import (
    PERM_OPTION_SET_MANAGE,
    PERM_WECHAT_READ,
    PERM_WECHAT_MANAGE,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.shared.audit import record_audit
from app.domain.options import CUSTOM_DICTIONARY_REGISTRY, OptionSet
from app.shared.option_codes import allocate_option_code
from app.shared.option_archive import OPTION_ITEM_ARCHIVE, archive_option_items, archived_option_values
from app.shared.game_references import GAME_REFERENCE_ARCHIVE
from app.settings.field_definitions.catalog_seed import accounting_attribute_options, builtin_option_set_policy
from app.settings.options import schemas
from app.settings.options.business_dictionary import BUSINESS_DICTIONARY_TEXT
from app.settings.ai_model_selection import SELECTION_CODE
from app.shared.openai_network import CODE as OPENAI_NETWORK_CODE
from app.settings.ai_configuration import CODE as AI_CONFIGURATION_CODE
from app.shared.fixed_option_codes import AI_SEARCH_WEBSITE_CODE as AI_SEARCH_CONFIGURATION_CODE
from app.shared.fixed_option_codes import AI_FINDER_INTERNAL_CODES, WECHAT_INTERNAL_CODES, WECHAT_FOLLOWUP_RESERVED_CODES, WECHAT_FOLLOWUP_STATUS_CODE
from app.settings.options.output import option_set_output
from app.settings.options.usage import STUDIO_CATEGORY_DIRECTIONS, used_counterparty_types, used_studio_categories
from app.shared.reminder_config import INVENTORY_AGE_LEVEL_KEYS, REMINDER_SWITCH_KEYS, validate_reminder_options

router = APIRouter(tags=["option-sets"])

_write_access = require_permissions(PERM_OPTION_SET_MANAGE)
SPECIAL_OPTION_BEHAVIORS = {
    ("INTERMEDIARY_PLATFORM", "其他"): "OTHER",
    ("INTERMEDIARY_TYPE", "包赔"): "COMPENSATION",
}
MANAGED_OPTION_CODES = frozenset({
    "CUSTOMER_SOURCE", "SUPPLIER_SOURCE", "INTERMEDIARY_PLATFORM", "INTERMEDIARY_TYPE",
    "COMPENSATION_TYPE", "STUDIO_EXPENSE_ITEM", "STUDIO_INCOME_ITEM", "COUNTERPARTY_TYPE",
})
OPTION_CAPABILITIES = {
    WECHAT_FOLLOWUP_STATUS_CODE: frozenset({"disable"}),
    "LEAD_TYPE": frozenset({"disable", "default"}),
    "CUSTOMER_SOURCE": frozenset({"disable", "default"}),
    "COUNTERPARTY_TYPE": frozenset({"disable", "default"}),
    "POOL_TYPE": frozenset({"disable", "default"}),
    "SUPPLIER_SOURCE": frozenset({"disable"}),
    "INTERMEDIARY_PLATFORM": frozenset({"disable", "default"}),
    "INTERMEDIARY_TYPE": frozenset({"disable", "default"}),
    "COMPENSATION_TYPE": frozenset({"disable", "default"}),
    "STUDIO_EXPENSE_ITEM": frozenset({"disable", "default"}),
    "STUDIO_INCOME_ITEM": frozenset({"disable", "default"}),
}


def _check_wechat_followup_settings_access(code: str, user: CurrentUser) -> None:
    if code == WECHAT_FOLLOWUP_STATUS_CODE and not (user.has(PERM_WECHAT_READ) and user.has(PERM_WECHAT_MANAGE)):
        raise PermissionDenied("修改微信跟进状态需要微信查看和维护权限")


def _validate_options(options: list[schemas.OptionItem], *, allow_duplicate_labels: bool = False) -> list[dict]:
    incoming = [item.model_dump() for item in options]
    values = [item["value"].strip() for item in incoming]
    labels = [item["label"].strip() for item in incoming]
    if any("\x00" in item["value"] or "\x00" in item["label"] for item in incoming):
        raise Validation("字典项不能包含空字符")
    if any(not value for value in values):
        raise Validation("字典项编码不能为空")
    if any(item["value"] != value for item, value in zip(incoming, values)):
        raise Validation("字典项编码首尾不能有空白")
    if any(not label for label in labels):
        raise Validation("展示文案不能为空")
    if len(set(values)) != len(values) or (not allow_duplicate_labels and len(set(labels)) != len(labels)):
        raise Validation("字典项编码和名称不能重复")
    return incoming


def _audit_snapshot(row: OptionSet) -> dict:
    return {"label": row.label, "group": row.group, "editable": row.editable,
            "options": row.options, "description": row.description}


def _locked_option_set(db: Session, code: str) -> OptionSet:
    if code in AI_FINDER_INTERNAL_CODES or code in WECHAT_INTERNAL_CODES or code in {AI_CONFIGURATION_CODE, OPENAI_NETWORK_CODE, SELECTION_CODE, AI_SEARCH_CONFIGURATION_CODE}:
        raise Validation("AI 配置请通过专用接口维护")
    db.flush()
    row = db.scalar(select(OptionSet).where(OptionSet.code == code)
                    .with_for_update().execution_options(populate_existing=True))
    if row is None:
        raise HTTPException(status_code=404, detail="选项词典不存在")
    return row


@router.post("/option-sets", response_model=schemas.OptionSetOut, status_code=status.HTTP_201_CREATED)
def create_option_set(
    payload: schemas.OptionSetCreate,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _write_access,
) -> schemas.OptionSetOut:
    _check_wechat_followup_settings_access(payload.code, user)
    if payload.code in AI_FINDER_INTERNAL_CODES or payload.code in WECHAT_INTERNAL_CODES or payload.code in {BUSINESS_DICTIONARY_TEXT, AI_CONFIGURATION_CODE, OPENAI_NETWORK_CODE, SELECTION_CODE, AI_SEARCH_CONFIGURATION_CODE}:
        raise Validation("业务字典说明请通过专用入口维护")
    if payload.code == COMPANY_PROFIT_CODE:
        raise Validation("请通过公司分润设置修改")
    options = _validate_options(payload.options)
    if payload.code == REMINDER_CODE:
        validate_reminder_options(options, db)
    if db.scalars(select(OptionSet).where(OptionSet.code == payload.code)).first():
        raise Validation("选项词典 code 已存在", code=ErrorCode.DUPLICATE_CODE, details={"code": payload.code})
    _, fixed = builtin_option_set_policy()
    if payload.code in fixed:
        raise Validation("系统固定词典由初始化程序维护，不能自行创建", details={"code": payload.code})
    archived = set(archived_option_values(db, payload.code))
    if any(item["value"] in archived and item["value"] not in {"Y", "N"} for item in options):
        raise Validation("历史选项编码不能重复使用", details={"code": payload.code})
    row = db.scalar(insert(OptionSet).values(
        code=payload.code,
        label=payload.label,
        group=payload.group,
        editable=payload.editable,
        options=options,
        description=payload.description,
    ).on_conflict_do_nothing(index_elements=["code"]).returning(OptionSet))
    if row is None:
        raise Validation("选项词典 code 已存在", code=ErrorCode.DUPLICATE_CODE, details={"code": payload.code})
    record_audit(
        db,
        action="OPTION_SET_CREATE",
        entity_type="option_set",
        entity_id=row.code,
        actor=user.username,
        after=_audit_snapshot(row),
    )
    db.flush()
    return option_set_output(row)


@router.put("/option-sets/{code}", response_model=schemas.OptionSetOut)
def update_option_set(
    code: str,
    payload: schemas.OptionSetUpdate,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _write_access,
) -> schemas.OptionSetOut:
    _check_wechat_followup_settings_access(code, user)
    if code == BUSINESS_DICTIONARY_TEXT:
        raise Validation("业务字典说明请通过专用入口维护")
    if code == CUSTOM_DICTIONARY_REGISTRY:
        raise Validation("旧字典快捷入口已下线")
    if code in {OPTION_ITEM_ARCHIVE, GAME_REFERENCE_ARCHIVE}:
        raise Validation("历史名称归档由系统维护，不能直接修改")
    if code == COMPANY_PROFIT_CODE:
        raise Validation("请通过公司分润设置修改")
    row = _locked_option_set(db, code)
    if payload.options is not None:
        if payload.expected_options is None:
            raise Validation("更新选项时必须提供原选项", details={"field": "expected_options"})
        current_options = [item.model_dump() for item in (option_set_output(row).options or [])]
        if [item.model_dump() for item in payload.expected_options] != current_options:
            raise Conflict("选项已被修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    _, fixed = builtin_option_set_policy()
    fixed_values = code in fixed
    if fixed_values and payload.editable:
        raise Validation("系统固定词典不能改为可增删选项", details={"code": code})
    if code == PERIOD_CONFIG_CODE:
        if payload.editable is not None and payload.editable:
            raise Validation("当期设置不能改为可删除选项")
        if payload.options is not None:
            options = payload.options
            if len(options) != 1 or options[0].value != "start_day" or not options[0].label.isascii() or not options[0].label.isdigit() or not 1 <= int(options[0].label) <= 31:
                raise Validation("每月起始日必须为 1 至 31 的整数")
            old_day = int(next(item["label"] for item in row.options if item.get("value") == "start_day"))
            if old_day != int(options[0].label):
                schedule_payroll_period_change(db, old_day, int(options[0].label), user.username)
    if code == REMINDER_CODE and payload.options is not None:
        validate_reminder_options([item.model_dump() for item in payload.options], db)
    if code == "FUND_FLOW_ACCOUNTING_ATTRIBUTE" and payload.options is not None:
        if [item.model_dump() for item in payload.options] != accounting_attribute_options():
            raise Validation("核算属性取值与名称由系统统一维护")
    before = _audit_snapshot(row)
    if payload.label is not None:
        row.label = payload.label
    if payload.group is not None:
        row.group = payload.group
    if fixed_values:
        row.editable = False
    elif payload.editable is not None:
        row.editable = payload.editable
    if payload.options is not None:
        incoming = _validate_options(payload.options, allow_duplicate_labels=code == REMINDER_CODE)
        if code == WECHAT_FOLLOWUP_STATUS_CODE and any(item['value'] in WECHAT_FOLLOWUP_RESERVED_CODES for item in incoming):
            raise Validation('跟进状态不能使用保留编码')
        if code == REMINDER_CODE:
            allowed = REMINDER_SWITCH_KEYS | INVENTORY_AGE_LEVEL_KEYS | {"inventory_aging_days", "profit_start_date"}
            if any(item["value"] not in allowed for item in incoming):
                raise Validation("业务提醒配置项无效")
        capabilities = OPTION_CAPABILITIES.get(code, frozenset())
        if "disable" not in capabilities and any("disabled" in item for item in incoming):
            raise Validation("该字典不支持停用选项")
        if "default" not in capabilities and any("is_default" in item for item in incoming):
            raise Validation("该字典不支持默认选项")
        if "default" in capabilities:
            defaults = [item for item in incoming if item.get("is_default")]
            if len(defaults) > 1 or any(item.get("disabled") for item in defaults):
                raise Validation("默认选项只能有一个，且须为启用状态")

        # 赋值前的旧值快照：editable 分支归档用、死枚举分支校验用，
        # 避免先 row.options = incoming 再用它构造 current 导致校验恒真。
        previous_options = row.options or []
        previous = {item["value"]: item for item in previous_options}
        if code != REMINDER_CODE and (row.editable or code in MANAGED_OPTION_CODES) and any(item["value"] not in previous for item in incoming):
            raise Validation("字典项编码不可修改，新增选项请使用新增接口")
        if code in MANAGED_OPTION_CODES:
            if any(item.get("behavior") != previous[item["value"]].get("behavior") for item in incoming):
                raise Validation("字典项业务含义不可修改")
        if code == REMINDER_CODE:
            pass  # 业务提醒由专用配置页整体维护，字段可按版本增减。
        elif row.editable:
            # 可编辑字典：允许增删选项，移除项归档留痕。
            kept = {item["value"] for item in incoming}
            removed = [item for item in previous_options if item.get("value") not in kept]
            if removed and code in STUDIO_CATEGORY_DIRECTIONS:
                used = used_studio_categories(db, code)
                if any(item.get("value") in used for item in removed):
                    raise Validation("科目已有流水使用，不能删除；可选择停用")
            if removed and code == "COUNTERPARTY_TYPE":
                used = used_counterparty_types(db)
                if any(item.get("value") in used for item in removed):
                    raise Validation("合作方类型已有档案使用，不能删除；可选择停用")
            if removed and code == WECHAT_FOLLOWUP_STATUS_CODE:
                raise Validation("跟进状态不能删除；可选择停用")
            archive_option_items(db, code, removed, actor=user.username)
        else:
            # 死枚举（editable=False）：值集合受 DB CHECK / domain/enums.py 约束，
            # 增删或改顺序会让业务语义漂移，故值序列必须逐项全等；
            # 但**展示文案允许维护**——这正是全站表格展示同步（T25）的意义所在，
            # 否则 47 项词典里只有 2 项纯字典能改文案，机制形同虚设（2026-10-26 裁决）。
            current = accounting_attribute_options() if code == "FUND_FLOW_ACCOUNTING_ATTRIBUTE" else [
                {"value": opt["value"], "label": opt["label"]} for opt in previous_options
            ]
            incoming_values = [opt["value"] for opt in incoming]
            current_values = [opt["value"] for opt in current]
            if code == REMINDER_CODE:
                incoming_values = [value for value in incoming_values if value != "profit_start_date"]
                current_values = [value for value in current_values if value != "profit_start_date"]
            if incoming_values != current_values:
                raise AppError(
                    "该选项词典为后端死枚举：不能增删选项或调整顺序，只能修改展示文案",
                    code=ErrorCode.VALIDATION_ERROR,
                    details={"code": code},
                )
        # 单点赋值：两分支校验全部通过后才覆盖，不依赖赋值顺序。
        row.options = incoming
    if "description" in payload.model_fields_set:
        row.description = payload.description
    record_audit(
        db,
        action="OPTION_SET_UPDATE",
        entity_type="option_set",
        entity_id=row.code,
        actor=user.username,
        before=before,
        after=_audit_snapshot(row),
    )
    db.flush()
    return option_set_output(row)


@router.post("/option-sets/{code}/items", response_model=schemas.OptionSetOut, status_code=status.HTTP_201_CREATED)
def create_option_item(
    code: str,
    payload: schemas.OptionItemCreate,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _write_access,
) -> schemas.OptionSetOut:
    _check_wechat_followup_settings_access(code, user)
    if code == BUSINESS_DICTIONARY_TEXT:
        raise Validation("业务字典说明请通过专用入口维护")
    row = _locked_option_set(db, code)
    _, fixed = builtin_option_set_policy()
    if not row.editable or code in fixed or code in {COMPANY_PROFIT_CODE, PERIOD_CONFIG_CODE, REMINDER_CODE}:
        raise Validation("该配置不支持新增字典项", details={"code": code})
    options = list(row.options or [])
    if payload.is_default and "default" not in OPTION_CAPABILITIES.get(code, frozenset()):
        raise Validation("该字典不支持默认选项")
    if any(str(item.get("label", "")).strip() == payload.label for item in options):
        raise Validation("字典项名称已存在", code=ErrorCode.DUPLICATE_CODE, details={"label": payload.label})
    archived_values = archived_option_values(db, code)
    if code != "COUNTERPARTY_TYPE" and payload.label in {"有", "对", "是"}:
        value = "Y"
    elif code != "COUNTERPARTY_TYPE" and payload.label in {"无", "否", "不"}:
        value = "N"
    else:
        try:
            used_values = [str(item.get("value", "")) for item in options] + archived_values
            value = allocate_option_code(db, f"option-set:{code}", code, used_values)
        except ValueError as exc:
            raise Validation("字典编码无法生成选项编码", details={"code": code}) from exc
    if any(item.get("value") == value for item in options):
        raise Validation("该字典已有相同含义的选项", code=ErrorCode.DUPLICATE_CODE, details={"value": value})
    if value in archived_values:
        raise Validation("该选项的固定编码已删除，不能重新使用", details={"value": value})
    before = [dict(item) for item in options]
    new_option = {"value": value, "label": payload.label}
    if payload.is_default:
        options = [{**item, "is_default": False} if item.get("is_default") else item for item in options]
        new_option["is_default"] = True
    behavior = SPECIAL_OPTION_BEHAVIORS.get((code, payload.label))
    if behavior:
        if any(item.get("behavior") == behavior for item in options):
            raise Validation("该字典已有相同业务含义的选项", details={"behavior": behavior})
        new_option["behavior"] = behavior
    row.options = [*options, new_option]
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="option_set", entity_id=row.code,
                 actor=user.username, before={"options": before}, after={"options": row.options})
    db.flush()
    return option_set_output(row)


@router.delete("/option-sets/{code}", status_code=204, response_model=None)
def delete_option_set(
    code: str,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _write_access,
) -> Response:
    _check_wechat_followup_settings_access(code, user)
    if code == BUSINESS_DICTIONARY_TEXT:
        raise Validation("业务字典说明请通过专用入口维护")
    if code == COMPANY_PROFIT_CODE:
        raise Validation("公司分润设置不可删除")
    if code == PERIOD_CONFIG_CODE:
        raise Validation("当期设置不可删除")
    row = _locked_option_set(db, code)
    builtins, _ = builtin_option_set_policy()
    if code in builtins:
        raise Validation("系统内置词典不可删除", details={"code": code})
    archive_option_items(db, code, list(row.options or []), actor=user.username)
    record_audit(
        db,
        action="OPTION_SET_DELETE",
        entity_type="option_set",
        entity_id=row.code,
        actor=user.username,
        before=_audit_snapshot(row),
    )
    db.delete(row)
    db.flush()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
