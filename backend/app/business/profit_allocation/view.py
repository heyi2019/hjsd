"""分润读取：明细、规则口径与编辑表单视图。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.shared.orders.order_access import get_order
from app.shared.orders.profit_allocation import order_allocation_block_reason
from .rules.distribution import distribution_for_rule
from .candidates import allocation_candidates, allocation_override_flags
from .listing import allocation_form_rows, summarize_allocations_by_type
from .rules.matching import order_rule_context
from .terms import MatchedRule, allocation_terms


def get_allocations_view(
    session: Session,
    order_id: int,
    *,
    user: CurrentUser | None = None,
) -> dict[str, Any]:
    """读路径主编排：分润明细 + 口径 + 按动作汇总，一次性组好响应数据。

    HTTP 层只负责将结果映射到响应契约。
    """
    order = get_order(session, order_id, user)
    sale_date, profit, rule = order_rule_context(session, order)
    return build_allocations_view(session, order, sale_date=sale_date, profit=profit, rule=rule)


def build_allocations_view(
    session: Session, order: Order, *, sale_date: date | None, profit: Decimal, rule: MatchedRule | None,
) -> dict[str, Any]:
    """查看和写前版本校验使用同一视图，后者复用锁单后读取的分润依据。"""
    use_remainder = rule is not None
    stored = list(session.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order.id).order_by(OrderProfitAllocation.id).execution_options(populate_existing=True)).all())
    terms = allocation_terms(profit, rule=rule, allocations=stored)
    rows, amounts, rates, needs_adjustment = distribution_for_rule(
        stored, profit, terms["company_rate"], rule,
    )
    snapshot = rule.snapshot if rule else None
    zero_profit = Decimal(snapshot["profit"]) == 0 if snapshot else profit == 0
    # 明细行只承载金额、不展示比例：正常利润下比例可由金额反推，故明细行 rate 恒填 0，
    # 比例信息统一放到按类型汇总层 totals_by_type 承载（分润 UI 是「按动作四档」视图，
    # 一个类型一行，比例天然是类型级汇总）。仅利润为 0 时金额无法反推，明细行才回退展示真实比例。
    items = [{"id": row.id, "order_id": order.id, "user_id": row.user_id, "role": row.role,
              "allocation_type": row.allocation_type, "allocation_rate": str(rates[row.id] if zero_profit else 0),
              "effective_rate": str(rates[row.id]), "allocation_amount": str(amounts[row.id]), "total_rate": "0", "total_amount": "0"} for row in rows]
    total_rate = sum((rates[row.id] for row in rows), 0) if zero_profit else 0
    total_amount = sum(amounts.values(), 0)
    for item in items:
        item.update(total_rate=str(total_rate), total_amount=str(total_amount))
    totals_by_type = summarize_allocations_by_type(items)
    # 汇总层比例二次回填（明细行 rate 恒 0，此处才写入真实比例）：
    # 有规则走余数口径——按各档真实比例累加；无规则按金额反推（金额 × 100 / 利润）。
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
    candidates = allocation_candidates(session, order)
    configured_staff = [row for row in stored if row.user_id is not None and row.allocation_type in {"BUY", "SELL", "OPERATION"}]
    last = max(configured_staff, key=lambda row: row.id) if use_remainder and configured_staff else None
    block_reason = order_allocation_block_reason(session, order)
    if snapshot:
        block_reason = "该订单利润分配已随工资结算锁定，不可更改"
    return {"items": items, "total": len(items), "totals_by_type": totals_by_type,
            "action_candidates": candidates,
            "override_flags": allocation_override_flags(session),
            "company_rate_editable": rule is not None and rule.rule_type == "profit_allocation_rule_01", "sale_date": sale_date,
            "rule_configured": rule is not None, "profit_rule": rule.rule_type if rule else None,
            "allocation_allowed": block_reason is None, "allocation_block_reason": block_reason,
            "needs_adjustment": needs_adjustment,
            "remainder_recipient": {"allocation_type": last.allocation_type, "user_id": last.user_id} if last else None,
            "form_rows": allocation_form_rows(items, candidates, totals_by_type, terms["company_rate"]), **terms}
