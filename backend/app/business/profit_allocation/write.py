"""订单分润写入与表单金额口径。"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any

from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, Validation
from app.core.money import to_money
from app.shared.forms.form_field_rules import validate_form_extra
from app.core.security import CurrentUser
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.trade_models.order import OrderEvent
from app.domain.payroll import PayrollOrderLock
from app.business.profit_allocation.schemas import ProfitAllocationItem

from app.shared.orders.order_access import get_order
from app.shared.orders.profit_allocation import order_allocation_block_reason
from .candidates import allocation_override_flags, resolve_action_actor_ids
from .action import set_action_allocations
from .action_rows import expand_action_form_rows
from .listing import collect_allocations
from .notifications import notify_profit_recipients
from .person import set_person_allocations
from .remainder import complete_allocations
from .view import get_allocations_view
from app.core.write_revision import check_revision, write_revision
from .rules import lock_rules, order_rule_context
from .terms import (
    company_rate_for_order,
    order_profit_of,
)


def _normalize_allocation_item(value: Any) -> dict[str, Any]:
    try:
        return ProfitAllocationItem.model_validate(value).model_dump()
    except PydanticValidationError as exc:
        errors = exc.errors()
        has_rate_error = any(
            error.get("loc") and error["loc"][-1] in {"allocation_rate", "allocation_amount"}
            for error in errors
        )
        raise Validation(
            "分配比例/金额必须是数值" if has_rate_error else "利润分配字段校验失败",
            details={"field": "items", "errors": errors},
        ) from exc


def _lock_allocation_order(session: Session, order_id: int, user: CurrentUser | None):
    order = get_order(session, order_id, user)
    session.flush()
    session.refresh(order, with_for_update=True)
    return get_order(session, order_id, user)


def _snapshot(rows: Sequence[dict[str, Any]]) -> tuple:
    last_staff = next(((row["user_id"], row["allocation_type"], row["role"]) for row in reversed(rows)
                       if row["user_id"] is not None and row["allocation_type"] != "COMPANY"), None)
    return last_staff, frozenset((row["user_id"], row["role"], row["allocation_type"], row["allocation_rate"], row["allocation_amount"]) for row in rows)


def _assert_allocation_editable(
    session: Session, order: Any, expected_revision: str | None, user: CurrentUser | None,
):
    """校验锁单、规则、版本并解析当期利润与分润规则。"""
    if session.scalar(select(PayrollOrderLock.id).where(PayrollOrderLock.order_id == order.id)):
        raise Validation("该订单利润分配已随工资结算锁定")
    block_reason = order_allocation_block_reason(session, order)
    if block_reason:
        raise Validation(block_reason, details={"order_id": order.id})
    lock_rules(session, shared=True)
    if expected_revision is not None:
        check_revision(expected_revision, write_revision(get_allocations_view(session, order.id, user=user)), "分润配置")
    _, order_profit, rule = order_rule_context(session, order)
    if rule is None:
        basis = "入库日期" if order_profit < 0 else "取消日期" if order.status == "CANCELLED" else "出库日期"
        raise Validation(f"{basis}未匹配分润规则，请检查日期和规则有效期")
    return order_profit, rule


def _new_sale_after_last_save(session: Session, order: Any, previous_allocations) -> bool:
    """再售后的首次保存按新配置通知，以业务记录判断，独立于当时哪些提醒开启。"""
    if not previous_allocations:
        return False
    last_save = select(func.max(AuditLog.id)).where(
        AuditLog.entity_type == "order", AuditLog.entity_id == order.order_no,
        AuditLog.action == AuditAction.PROFIT_ALLOCATION_SET.value,
    ).scalar_subquery()
    sale_events = select(OrderEvent.event_no).where(
        OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True),
    )
    return bool(session.scalar(select(AuditLog.id).where(
        AuditLog.entity_type == "order_event", AuditLog.entity_id.in_(sale_events),
        AuditLog.action == AuditAction.EVENT_POST.value, AuditLog.id > last_save,
    ).limit(1)))


def _derive_form_extra(
    session: Session, typed: list[dict[str, Any]], form_extra: Mapping[str, Any] | None,
) -> dict[str, Any]:
    """责任人由本次分润选择派生，按三档 override_allowed 开关回写覆盖。"""
    submitted_extra = dict(form_extra or {})
    if typed and any(item.get("employee_ids") for item in typed):
        # 入库/售出默认覆盖，运营默认不覆盖（未配置时回退默认值）。
        override_flags = allocation_override_flags(session)
        for kind, key in (("BUY", "business_responsible_ids"),
                          ("SELL", "sell_responsible_ids"),
                          ("OPERATION", "operation_responsible_ids")):
            if not override_flags[kind]:
                continue
            submitted_extra[key] = list(dict.fromkeys(
                uid for item in typed if str(item.get("allocation_type")).upper() == kind
                for uid in item.get("employee_ids", [])
            ))
    return validate_form_extra(session, order_type_code="ALLOCATION", values=submitted_extra)


def _company_override_for_rule_one(
    normalized_items: list[dict[str, Any]], typed: list[dict[str, Any]],
    rule_one: bool, configured_rate: Decimal,
) -> tuple[Decimal | None, Decimal]:
    if not rule_one:
        return None, configured_rate
    company_rows = [item for item in normalized_items if (
        str(item.get("allocation_type") or "").upper() == "COMPANY" if typed else item.get("user_id") is None
    )]
    if len(company_rows) != 1 or company_rows[0].get("allocation_rate") is None:
        raise Validation("规则 1 须填写该订单的公司分润比例")
    override = to_money(company_rows[0].get("allocation_rate") or 0)
    if override < 0 or override > 100:
        raise Validation("公司分润比例必须在 0% 到 100% 之间")
    return override, override


def _prepare_action_items(
    session: Session, order: Any, normalized_items: list[dict[str, Any]],
    *, order_profit: Decimal, configured_rate: Decimal,
    remainder_recipient: Mapping[str, Any] | None,
) -> list[dict[str, Any]]:
    if any(item.get("employee_ids") for item in normalized_items):
        normalized_items = expand_action_form_rows(normalized_items, order_profit=order_profit, company_rate=configured_rate)
    else:
        candidates = resolve_action_actor_ids(session, order)
        for item in normalized_items:
            kind = str(item.get("allocation_type") or "").upper()
            if item.get("user_id") is None and len(candidates.get(kind, [])) == 1:
                item["user_id"] = candidates[kind][0]
    if remainder_recipient is not None:
        matching = [item for item in normalized_items if (
            str(item.get("allocation_type") or "").upper() == remainder_recipient.get("allocation_type")
            and item.get("user_id") == remainder_recipient.get("user_id")
        )]
        if len(matching) != 1:
            raise Validation("余数接收人必须是已选择的分润人员")
        last = matching[0]
        normalized_items = [item for item in normalized_items if item is not last] + [last]
    return complete_allocations(normalized_items, profit=order_profit, company_rate=configured_rate, typed=True)


def _notify_allocation_change(
    session: Session, order: Any, *, actor: str, previous_allocations, result, new_sale: bool,
) -> None:
    """分润配置保存完成 → 通知利润接收人（幂等，重复保存不重复打扰）。"""
    changed = _snapshot(previous_allocations) != _snapshot(result)
    if not changed and not new_sale:
        return
    previous_recipients = None
    if changed and previous_allocations and not new_sale:
        previous_recipients = {
            row["user_id"] for row in previous_allocations
            if row["user_id"] is not None and row["allocation_type"] != "COMPANY"
            and (to_money(row["allocation_rate"]) or to_money(row["allocation_amount"]))
        }
    notify_profit_recipients(session, order, actor=actor, new_revision=True,
                             previous_recipients=previous_recipients)


def set_allocations(
    session: Session,
    order_id: int,
    *,
    items: list[dict[str, Any]],
    expected_revision: str | None = None,
    actor: str = "system",
    form_extra: Mapping[str, Any] | None = None,
    remainder_recipient: Mapping[str, Any] | None = None,
    user: CurrentUser | None = None,
) -> list[dict[str, Any]]:
    """整单重设已售订单的分润。

    两种录入口径，整单只能选其一：

    - **按动作**（items 都带 allocation_type）：入库/售出/运营/公司四项，可按比例或金额；
      前端提交每项合计和人员，服务端校验并拆分到具体人员。
    - **按人**（items 都不带 allocation_type）：每行一个姓名（user_id；为空表示
      公司归属），比例与金额都选填——填比例按利润占比分、填金额按固定额分。
      纯比例时合计仍须 100%；一旦出现金额，改为校验金额合计不超过订单利润，
      因为此时「剩余未分配」默认留在公司，强行凑 100% 会逼用户编数字。
    """
    order = _lock_allocation_order(session, order_id, user)
    order_profit, rule = _assert_allocation_editable(session, order, expected_revision, user)
    previous_rule_id = order.profit_rule_id
    rule_one = rule.rule_type == "profit_allocation_rule_01"
    configured_rate = company_rate_for_order(order_profit, rule=rule, allocations=[])
    previous_allocations = collect_allocations(session, order)
    new_sale = _new_sale_after_last_save(session, order, previous_allocations)

    normalized_items = [_normalize_allocation_item(item) for item in items]
    if not normalized_items:
        raise Validation("分润不能为空", details={"field": "items"})
    typed = [item for item in normalized_items if item.get("allocation_type")]
    checked_extra = _derive_form_extra(session, typed, form_extra)
    original_form_extra = order.form_extra
    if checked_extra:
        order.form_extra = {**(order.form_extra or {}), **checked_extra}
    try:
        order.profit_rule_id = rule.id
        if typed and len(typed) != len(normalized_items):
            raise Validation("按动作分润与按人分润不能混用，请统一为其中一种")
        company_override, configured_rate = _company_override_for_rule_one(
            normalized_items, typed, rule_one, configured_rate,
        )
        if typed:
            normalized_items = _prepare_action_items(
                session, order, normalized_items, order_profit=order_profit,
                configured_rate=configured_rate, remainder_recipient=remainder_recipient,
            )
            result = set_action_allocations(
                session, order, items=normalized_items, actor=actor,
                company_rate_override=company_override if rule_one else configured_rate,
            )
        else:
            if remainder_recipient is not None:
                raise Validation("按人分润请按人员配置顺序提交")
            assert configured_rate is not None
            normalized_items = complete_allocations(
                normalized_items, profit=order_profit,
                company_rate=configured_rate, typed=False,
            )
            result = set_person_allocations(
                session, order, items=normalized_items, actor=actor,
                company_rate_override=company_override if rule_one else configured_rate,
            )
    except Exception:
        order.profit_rule_id = previous_rule_id
        if checked_extra:
            order.form_extra = original_form_extra
        raise
    _notify_allocation_change(session, order, actor=actor, previous_allocations=previous_allocations,
                              result=result, new_sale=new_sale)
    return result


def prepare_form_allocations(
    session: Session,
    order_id: int,
    *,
    items: list[dict[str, Any]],
    amounts_changed: bool,
    rates_changed: bool = False,
    expected_order_profit: Decimal | None = None,
    user: CurrentUser | None = None,
) -> list[dict[str, Any]]:
    """根据最新订单利润与表单修改状态，确定金额或比例写入口径。"""
    # 与订单事件写入使用同一行锁，避免计算口径和保存期间利润并发变化。
    order = _lock_allocation_order(session, order_id, user)
    profit = order_profit_of(session, order)
    if expected_order_profit is not None and expected_order_profit != profit:
        raise Conflict("订单利润已变化，请重新打开分润配置", code=ErrorCode.VERSION_CONFLICT)
    preserve_rates = ((profit == 0 or rates_changed) and not amounts_changed
                      and any(Decimal(str(item.get("allocation_rate") or 0)) != 0 for item in items))
    return [
        {**item,
         "allocation_rate": (item.get("allocation_rate") if str(item.get("allocation_type") or "").upper() == "COMPANY"
                             else (item.get("allocation_rate") or Decimal("0")) if preserve_rates else None),
         "allocation_amount": None if preserve_rates or str(item.get("allocation_type") or "").upper() == "COMPANY" else item.get("allocation_amount")}
        for item in items
    ]
