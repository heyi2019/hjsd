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
from app.shared.form_field_rules import validate_form_extra
from app.core.security import CurrentUser
from app.domain.notifications import Notification
from app.business.profit_allocation.schemas import ProfitAllocationItem

from app.shared.order_access import get_order
from app.shared.order_sale import order_sale_dates
from app.shared.profit_allocation import order_allocation_block_reason
from .candidates import resolve_action_actor_ids
from .action import set_action_allocations
from .action_rows import expand_action_form_rows
from .listing import collect_allocations
from .person import set_person_allocations
from .remainder import complete_allocations
from .rules import assign_sale_rule, rules_for_orders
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


def set_allocations(
    session: Session,
    order_id: int,
    *,
    items: list[dict[str, Any]],
    actor: str = "system",
    form_extra: Mapping[str, Any] | None = None,
    remainder_recipient: Mapping[str, Any] | None = None,
    user: CurrentUser | None = None,
) -> list[dict[str, Any]]:
    """整单重设已售订单的分润。

    两种录入口径，整单只能选其一：

    - **按动作**（items 都带 allocation_type）：买号/售出/运营/公司四项，可按比例或金额；
      前端提交每项合计和人员，服务端校验并拆分到具体人员。
    - **按人**（items 都不带 allocation_type）：每行一个姓名（user_id；为空表示
      公司归属），比例与金额都选填——填比例按利润占比分、填金额按固定额分。
      纯比例时合计仍须 100%；一旦出现金额，改为校验金额合计不超过订单利润，
      因为此时「剩余未分配」默认留在公司，强行凑 100% 会逼用户编数字。
    """
    order = _lock_allocation_order(session, order_id, user)
    block_reason = order_allocation_block_reason(session, order)
    if block_reason:
        raise Validation(block_reason, details={"order_id": order_id})
    sale_date = order_sale_dates(session, [order.id]).get(order.id)
    previous_rule_id = order.profit_rule_id
    if order.profit_rule_id is None and sale_date is not None:
        rule = assign_sale_rule(session, order, sale_date)
    else:
        rule = rules_for_orders(session, [order], sale_dates={order.id: sale_date} if sale_date is not None else {}).get(order.id)
    if rule is None:
        raise Validation("售出日期尚未配置分润规则，请先设置有效期")
    rule_one = rule.rule_type == "profit_allocation_rule_01"
    order_profit = order_profit_of(session, order)
    configured_rate = company_rate_for_order(order_profit, rule=rule, allocations=[])

    def snapshot(rows: Sequence[dict[str, Any]]) -> frozenset[tuple]:
        return frozenset((row["user_id"], row["role"], row["allocation_type"], row["allocation_rate"], row["allocation_amount"]) for row in rows)

    previous_allocations = snapshot(collect_allocations(session, order))
    pending_id = session.scalar(select(func.max(Notification.id)).where(
        Notification.notification_type == "PROFIT_PENDING", Notification.entity_type == "order",
        Notification.entity_id == order.order_no,
    )) or 0
    allocated_id = session.scalar(select(func.max(Notification.id)).where(
        Notification.notification_type == "PROFIT_ALLOCATED", Notification.entity_type == "order",
        Notification.entity_id == order.order_no,
    )) or 0
    pending_sale = pending_id > allocated_id

    normalized_items = [_normalize_allocation_item(item) for item in items]
    if not normalized_items:
        raise Validation("分润不能为空", details={"field": "items"})
    typed = [item for item in normalized_items if item.get("allocation_type")]
    submitted_extra = dict(form_extra or {})
    if typed and any(item.get("employee_ids") for item in typed):
        # 责任人由本次分润选择派生，不信任客户端重复提交的人员字段。
        for kind, key in (("BUY", "business_responsible_ids"),
                          ("SELL", "sell_delivery_responsible_ids"),
                          ("OPERATION", "operation_responsible_ids")):
            submitted_extra[key] = list(dict.fromkeys(
                uid for item in typed if str(item.get("allocation_type")).upper() == kind
                for uid in item.get("employee_ids", [])
            ))
    checked_extra = validate_form_extra(session, order_type_code="ALLOCATION", values=submitted_extra)
    original_form_extra = order.form_extra
    if checked_extra:
        order.form_extra = {**(order.form_extra or {}), **checked_extra}
    try:
        if typed and len(typed) != len(normalized_items):
            raise Validation("按动作分润与按人分润不能混用，请统一为其中一种")
        company_override = None
        if rule_one:
            company_rows = [item for item in normalized_items if (
                str(item.get("allocation_type") or "").upper() == "COMPANY" if typed else item.get("user_id") is None
            )]
            if len(company_rows) != 1 or company_rows[0].get("allocation_rate") is None:
                raise Validation("规则 1 须填写该订单的公司分润比例")
            company_override = to_money(company_rows[0].get("allocation_rate") or 0)
            if company_override < 0 or company_override > 100:
                raise Validation("公司分润比例必须在 0% 到 100% 之间")
            configured_rate = company_override
        if typed:
            if any(item.get("employee_ids") for item in typed):
                normalized_items = expand_action_form_rows(
                    typed,
                    order_profit=order_profit,
                    company_rate=company_override if company_override is not None else configured_rate,
                )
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
            assert configured_rate is not None
            normalized_items = complete_allocations(
                normalized_items, profit=order_profit,
                company_rate=configured_rate, typed=True,
            )
            result = set_action_allocations(
                session, order, items=normalized_items, actor=actor, company_rate_override=company_override if rule_one else configured_rate,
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
                session, order, items=normalized_items, actor=actor, company_rate_override=company_override if rule_one else configured_rate
            )
    except Exception:
        order.profit_rule_id = previous_rule_id
        if checked_extra:
            order.form_extra = original_form_extra
        raise
    # 分润配置保存完成 → 通知利润接收人（幂等，重复保存不重复打扰）。
    from app.workbench.notifications.triggers import notify_profit_recipients

    notify_profit_recipients(session, order, actor=actor,
                             new_revision=pending_sale or previous_allocations != snapshot(result))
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
