"""选项词典的管理端点：写入要求管理权限并记录审计。"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, ErrorCode, PermissionDenied, Validation
from app.shared.business_period import PERIOD_CONFIG_CODE, schedule_payroll_period_change
from app.shared.options.fixed_option_codes import COMPANY_PROFIT_CODE, REMINDER_CODE, WECHAT_FOLLOWUP_STATUS_CODE
from app.core.security import (
    PERM_OPTION_SET_MANAGE,
    PERM_WECHAT_READ,
    PERM_WECHAT_MANAGE,
    CurrentUser,
)
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.domain.options import BUSINESS_DICTIONARY_TEXT, CUSTOM_DICTIONARY_REGISTRY, OptionSet
from app.shared.options.option_codes import allocate_option_code
from app.shared.options.option_archive import OPTION_ITEM_ARCHIVE, archive_option_items, archived_option_values
from app.shared.games.game_references import GAME_REFERENCE_ARCHIVE
from app.settings.field_definitions.catalog_seed import builtin_option_set_policy
from app.settings.options import schemas
from app.settings.options.internal_codes import PRIVATE_CODES
from app.shared.options.fixed_option_codes import RETIRED_OPTION_CODES
from app.settings.options.output import option_set_output
from app.settings.options.validation import OPTION_CAPABILITIES, validate_options, validate_replacement

router = APIRouter(tags=["option-sets"])

_write_access = require_permissions(PERM_OPTION_SET_MANAGE, "option-set.ai", "option-set.customer",
                                    "option-set.studio", "option-set.reminders", require_all=False)
_OPTION_GRANTS = {
    "CUSTOMER_SOURCE": "option-set.customer", "LEAD_TYPE": "option-set.customer",
    "STUDIO_EXPENSE_ITEM": "option-set.studio", "STUDIO_INCOME_ITEM": "option-set.studio",
    REMINDER_CODE: "option-set.reminders", WECHAT_FOLLOWUP_STATUS_CODE: "option-set.ai",
}
SPECIAL_OPTION_BEHAVIORS = {
    ("INTERMEDIARY_PLATFORM", "其他"): "OTHER",
    ("INTERMEDIARY_TYPE", "包赔"): "COMPENSATION",
}


def _check_option_write(code: str, user: CurrentUser) -> None:
    if not user.has(_OPTION_GRANTS.get(code.strip().upper(), PERM_OPTION_SET_MANAGE)):
        raise PermissionDenied("当前角色无权修改此项配置")
    if code == WECHAT_FOLLOWUP_STATUS_CODE and not (user.has(PERM_WECHAT_READ) and user.has(PERM_WECHAT_MANAGE)):
        raise PermissionDenied("修改微信跟进状态需要微信查看和维护权限")


def _audit_snapshot(row: OptionSet) -> dict:
    return {"label": row.label, "group": row.group, "editable": row.editable,
            "options": row.options, "description": row.description}


def _locked_option_set(db: Session, code: str) -> OptionSet:
    if code in RETIRED_OPTION_CODES:
        raise Validation("资金账户用途类型已下线")
    if code in PRIVATE_CODES:
        raise Validation("该配置请通过专用入口维护")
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
    _check_option_write(payload.code, user)
    if payload.code in RETIRED_OPTION_CODES:
        raise Validation("资金账户用途类型已下线")
    if payload.code in PRIVATE_CODES or payload.code == BUSINESS_DICTIONARY_TEXT:
        raise Validation("该配置请通过专用入口维护")
    if payload.code == COMPANY_PROFIT_CODE:
        raise Validation("请通过公司分润设置修改")
    options = validate_options(db, user, payload.code, payload.options)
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
    ).on_conflict_do_nothing().returning(OptionSet))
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
    _check_option_write(code, user)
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
    editable = False if fixed_values else (row.editable if payload.editable is None else payload.editable)
    before = _audit_snapshot(row)
    if payload.options is not None:
        previous = row.options or []
        incoming = validate_options(db, user, code, payload.options, previous=previous)
        removed = validate_replacement(db, code, previous, incoming, editable=editable)
        if code == PERIOD_CONFIG_CODE:
            old_day = int(next(item["label"] for item in previous if item.get("value") == "start_day"))
            new_day = int(incoming[0]["label"])
            if old_day != new_day:
                schedule_payroll_period_change(db, old_day, new_day, user.username)
        if removed:
            archive_option_items(db, code, removed, actor=user.username)
        row.options = incoming
    row.editable = editable
    if payload.label is not None:
        row.label = payload.label
    if payload.group is not None:
        row.group = payload.group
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
    _check_option_write(code, user)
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
    _check_option_write(code, user)
    if code == BUSINESS_DICTIONARY_TEXT:
        raise Validation("业务字典说明请通过专用入口维护")
    if code == COMPANY_PROFIT_CODE:
        raise Validation("公司分润设置不可删除")
    if code == REMINDER_CODE:
        raise Validation("业务提醒设置不可删除")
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
