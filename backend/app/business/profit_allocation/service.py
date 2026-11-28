"""利润分配主体服务（BAS-06-03）——分润域唯一编排入口与总调度。

本模块是外部调用本域的**唯一主体服务**，对外提供三个主编排入口：

- set_allocations()    写路径：整单保存、售出守卫、两种录入口径分流、
                       form_extra 回滚与利润接收人通知
- prepare_form_allocations() 按服务端利润确定表单保存口径
- get_allocations_view() 读路径：明细 + 口径 + 按动作汇总的响应组装
- convert_value()      比例↔金额换算

其余模块为被本服务调动的职责单元，不对外暴露入口：

- terms.py       公司比例与口径换算（含比例↔金额 convert）
- action_rows.py 按动作表单行展开与校验（纯函数）
- person.py      按人分润写路径
- action.py      按动作分润写路径
- listing.py     查询与按动作汇总（读路径）

"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import Decimal, ROUND_HALF_UP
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
from .calculation import distribution_needs_adjustment, effective_distribution
from .candidates import allocation_candidates
from app.domain.trade import OrderProfitAllocation
from .action import _resolve_action_actor_ids, set_action_allocations
from .action_rows import expand_action_form_rows
from .listing import collect_allocations
from .listing import allocation_form_rows, summarize_allocations_by_type
from .person import set_person_allocations
from .remainder import complete_allocations, uses_remainder_rule
from .rules import assign_sale_rule, rules_for_orders
from .terms import (
    allocation_terms,
    company_rate_for_order,
    convert_action_allocation,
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
    order = get_order(session, order_id, user)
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
    use_remainder = uses_remainder_rule(rule)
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
                    allow_remainder=use_remainder,
                )
            elif use_remainder:
                candidates = _resolve_action_actor_ids(session, order)
                for item in normalized_items:
                    kind = str(item.get("allocation_type") or "").upper()
                    if item.get("user_id") is None and len(candidates.get(kind, [])) == 1:
                        item["user_id"] = candidates[kind][0]
            if remainder_recipient is not None:
                if not use_remainder:
                    raise Validation("该订单的分润规则不使用余数接收人")
                matching = [item for item in normalized_items if (
                    str(item.get("allocation_type") or "").upper() == remainder_recipient.get("allocation_type")
                    and item.get("user_id") == remainder_recipient.get("user_id")
                )]
                if len(matching) != 1:
                    raise Validation("余数接收人必须是已选择的分润人员")
                last = matching[0]
                normalized_items = [item for item in normalized_items if item is not last] + [last]
            if use_remainder:
                assert configured_rate is not None
                normalized_items = complete_allocations(
                    normalized_items, profit=order_profit,
                    company_rate=configured_rate, typed=True,
                )
            result = set_action_allocations(
                session, order, items=normalized_items, actor=actor, company_rate_override=company_override if rule_one else configured_rate,
                allow_unselected_zero=True,
            )
        else:
            if remainder_recipient is not None:
                raise Validation("按人分润请按人员配置顺序提交")
            if use_remainder:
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
    order = get_order(session, order_id, user)
    # 与订单事件写入使用同一行锁，避免计算口径和保存期间利润并发变化。
    session.refresh(order, with_for_update=True)
    order = get_order(session, order_id, user)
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


def get_allocations_view(
    session: Session,
    order_id: int,
    *,
    user: CurrentUser | None = None,
) -> dict[str, Any]:
    """读路径主编排：分润明细 + 口径 + 按动作汇总，一次性组好响应数据。

    HTTP 层只负责把结果映射到响应契约；查询、口径与汇总的编排都在此主体服务。
    """
    order = get_order(session, order_id, user)
    terms = allocation_terms(session, order)
    sale_date = order_sale_dates(session, [order.id]).get(order.id)
    rule = rules_for_orders(session, [order], sale_dates={order.id: sale_date} if sale_date is not None else {}).get(order.id)
    use_remainder = uses_remainder_rule(rule)
    stored = list(session.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order.id).order_by(OrderProfitAllocation.id)).all())
    needs_adjustment = distribution_needs_adjustment(stored, terms["order_profit"], terms["company_rate"], complete_remainder=use_remainder)
    rows, amounts, rates = effective_distribution(
        stored, terms["order_profit"], terms["company_rate"],
        complete_remainder=use_remainder,
    )
    zero_profit = terms["order_profit"] == 0
    items = [{"id": row.id, "order_id": order.id, "user_id": row.user_id, "role": row.role,
              "allocation_type": row.allocation_type, "allocation_rate": str(rates[row.id] if zero_profit else 0),
              "allocation_amount": str(amounts[row.id]), "total_rate": "0", "total_amount": "0"} for row in rows]
    total_rate = sum((rates[row.id] for row in rows), 0) if zero_profit else 0
    total_amount = sum(amounts.values(), 0)
    for item in items:
        item.update(total_rate=str(total_rate), total_amount=str(total_amount))
    totals_by_type = summarize_allocations_by_type(items)
    if not zero_profit:
        if use_remainder:
            for row in rows:
                if row.allocation_type in totals_by_type:
                    totals_by_type[row.allocation_type]["allocation_rate"] += rates[row.id]
        else:
            for total in totals_by_type.values():
                total["allocation_rate"] = (total["allocation_amount"] * Decimal("100") / terms["order_profit"]).quantize(
                    Decimal("0.01"), rounding=ROUND_HALF_UP,
                )
    candidates = allocation_candidates(session, order, user)
    configured_staff = [row for row in stored if row.user_id is not None and row.allocation_type in {"BUY", "SELL", "OPERATION"}]
    last = max(configured_staff, key=lambda row: row.id) if use_remainder and configured_staff else None
    block_reason = order_allocation_block_reason(session, order)
    return {"items": items, "total": len(items), "totals_by_type": totals_by_type,
            "action_candidates": candidates,
            "company_rate_editable": rule is not None and rule.rule_type == "profit_allocation_rule_01", "sale_date": sale_date,
            "rule_configured": rule is not None, "profit_rule": rule.rule_type if rule else None,
            "allocation_allowed": block_reason is None, "allocation_block_reason": block_reason,
            "needs_adjustment": needs_adjustment,
            "remainder_recipient": {"allocation_type": last.allocation_type, "user_id": last.user_id} if last else None,
            "form_rows": allocation_form_rows(items, candidates, totals_by_type, terms["company_rate"]), **terms}


def convert_value(
    session: Session,
    order_id: int,
    *,
    direction: str,
    value: Any,
    user: CurrentUser | None = None,
) -> Any:
    """换算主编排：比例↔金额换算统一从本主体服务进出。"""
    return convert_action_allocation(
        session, order_id, direction=direction, value=value, user=user
    )


__all__ = ["set_allocations", "prepare_form_allocations", "get_allocations_view", "convert_value"]
