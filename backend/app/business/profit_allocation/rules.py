"""分润规则有效期、订单匹配与历史保护。"""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import Iterable

from sqlalchemy import and_, or_, select, text
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.money import to_money
from app.domain.enums import AuditAction
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.audit import record_audit
from app.shared.order_amounts import order_cashflow_profit_by_order
from app.shared.order_sale import order_sale_date_expression, order_sale_dates

from .calculation import rescale_staff_shares

_RULES_LOCK = 730264812


def _lock_rules(session: Session, *, shared: bool = False) -> None:
    name = "pg_advisory_xact_lock_shared" if shared else "pg_advisory_xact_lock"
    session.execute(text(f"SELECT {name}(:key)"), {"key": _RULES_LOCK})


def list_rules(session: Session) -> list[ProfitAllocationRule]:
    return list(session.scalars(select(ProfitAllocationRule).order_by(ProfitAllocationRule.starts_on.asc().nullsfirst(), ProfitAllocationRule.id)).all())


def _contains(rule: ProfitAllocationRule, day: date) -> bool:
    return (rule.starts_on is None or rule.starts_on <= day) and (rule.ends_on is None or day <= rule.ends_on)


def rule_for_date(session: Session, day: date) -> ProfitAllocationRule | None:
    matches = [rule for rule in list_rules(session) if _contains(rule, day)]
    if len(matches) > 1:
        raise Validation("分润规则有效期存在重叠，请先检查设置")
    return matches[0] if matches else None


def assign_sale_rule(session: Session, order: Order, sale_date: date) -> ProfitAllocationRule | None:
    """售出时固定规则；无匹配规则也允许售出。"""
    _lock_rules(session, shared=True)
    rule = rule_for_date(session, sale_date)
    order.profit_rule_id = rule.id if rule else None
    return rule


def rules_for_orders(
    session: Session, orders: Iterable[Order], *, sale_dates: dict[int, date] | None = None,
) -> dict[int, ProfitAllocationRule]:
    orders = list(orders)
    if not orders:
        return {}
    rules = list_rules(session)
    by_id = {rule.id: rule for rule in rules}
    if sale_dates is None:
        sale_dates = order_sale_dates(session, (order.id for order in orders))
    result = {}
    for order in orders:
        if order.profit_rule_id is not None:
            rule = by_id.get(order.profit_rule_id)
            if rule is None:
                raise Validation("订单关联的分润规则不存在")
        else:
            day = sale_dates.get(order.id)
            matches = [candidate for candidate in rules if day is not None and _contains(candidate, day)]
            if len(matches) > 1:
                raise Validation("分润规则有效期存在重叠，请先检查设置")
            rule = matches[0] if matches else None
        if rule is not None:
            result[order.id] = rule
    # 已结算订单的公司比例沿用工资快照，不修改同一期其他订单共享的 ORM 对象。
    for oid, snapshot in session.execute(select(PayrollOrderLock.order_id, PayrollOrderLock.snapshot)
                                         .where(PayrollOrderLock.order_id.in_(result))):
        rule = result[oid]
        if rule.rule_type == "profit_allocation_rule_02" and snapshot.get("company_rate") is not None:
            rate = Decimal(snapshot["company_rate"])
            result[oid] = ProfitAllocationRule(id=rule.id, rule_type=rule.rule_type, starts_on=rule.starts_on,
                                               ends_on=rule.ends_on, profit_rate=rate, loss_rate=rate)
    return result


def _rescale_orders(session: Session, ids: list[int], rule: ProfitAllocationRule,
                    profit_rate: Decimal, loss_rate: Decimal) -> int:
    # 与分润编辑及工资锁定共用订单锁。遇到正在写入的订单整次回滚，避免只更新部分订单。
    locked_ids = list(session.scalars(select(Order.id).where(Order.id.in_(ids))
                                      .order_by(Order.id).with_for_update(skip_locked=True)))
    if len(locked_ids) != len(ids):
        raise Conflict("订单正在更新，请稍后重试", code=ErrorCode.VERSION_CONFLICT)
    grouped = defaultdict(list)
    for item in session.scalars(select(OrderProfitAllocation).where(
        OrderProfitAllocation.order_id.in_(ids),
        ~OrderProfitAllocation.order_id.in_(select(PayrollOrderLock.order_id)),
    ).order_by(OrderProfitAllocation.id)):
        grouped[item.order_id].append(item)
    profits = order_cashflow_profit_by_order(session, order_ids=grouped)
    count = 0
    for oid, rows in grouped.items():
        profit = profits.get(oid, Decimal(0))
        old, new = (rule.loss_rate, loss_rate) if profit < 0 else (rule.profit_rate, profit_rate)
        if old != new and rescale_staff_shares(rows, profit, old, new):
            count += 1
    return count


def save_rule(
    session: Session, *, rule_type: str, starts_on: date | None, ends_on: date | None,
    profit_rate: Decimal | None, loss_rate: Decimal | None, actor: str, rule_id: int | None = None,
    expected: dict | None = None,
) -> ProfitAllocationRule:
    if rule_type not in {"profit_allocation_rule_01", "profit_allocation_rule_02"}:
        raise Validation("分润规则类型无效")
    if starts_on is not None and ends_on is not None and starts_on > ends_on:
        raise Validation("规则生效开始日期不能晚于结束日期")
    if rule_type == "profit_allocation_rule_01" and (profit_rate is not None or loss_rate is not None):
        raise Validation("规则 1 的公司比例由订单单独填写")
    if rule_type == "profit_allocation_rule_02" and any(value is None or not value.is_finite() or value < 0 or value > 100 for value in (profit_rate, loss_rate)):
        raise Validation("规则 2 须填写 0% 至 100% 的盈利和亏损公司比例")
    profit_rate = to_money(profit_rate) if profit_rate is not None else None
    loss_rate = to_money(loss_rate) if loss_rate is not None else None
    _lock_rules(session)
    rules = list_rules(session)
    row = next((rule for rule in rules if rule.id == rule_id), None) if rule_id is not None else None
    if rule_id is not None and row is None:
        raise NotFound("分润规则不存在")
    if row is not None and expected is not None:
        session.refresh(row)
        if any(getattr(row, key) != expected[key] for key in ("rule_type", "starts_on", "ends_on", "profit_rate", "loss_rate")):
            raise Conflict("分润规则已被修改，请重新加载后编辑", code=ErrorCode.VERSION_CONFLICT)
    for other in rules:
        if row is not None and other.id == row.id:
            continue
        if (ends_on is None or other.starts_on is None or other.starts_on <= ends_on) and (
            other.ends_on is None or starts_on is None or starts_on <= other.ends_on
        ):
            raise Validation("分润规则有效期不可重叠")
    rescaled = 0
    before = None
    if row is not None:
        before = {"rule_type": row.rule_type, "starts_on": row.starts_on, "ends_on": row.ends_on,
                  "profit_rate": row.profit_rate, "loss_rate": row.loss_rate}
        sale_date = order_sale_date_expression()
        inferred = [Order.profit_rule_id.is_(None), sale_date.is_not(None)]
        if row.starts_on is not None:
            inferred.append(sale_date >= row.starts_on)
        if row.ends_on is not None:
            inferred.append(sale_date <= row.ends_on)
        used = list(session.scalars(select(Order).where(or_(Order.profit_rule_id == row.id, and_(*inferred)))).all())
        if used and row.rule_type != rule_type:
            raise Validation("该规则已有订单使用，不能更改规则类型")
        used_dates = order_sale_dates(session, (order.id for order in used))
        if any((starts_on is not None and day < starts_on) or (ends_on is not None and day > ends_on) for day in used_dates.values()):
            raise Validation("调整后的有效期不能排除已使用该规则的订单")
        if used and (row.profit_rate != profit_rate or row.loss_rate != loss_rate):
            assert profit_rate is not None and loss_rate is not None
            rescaled = _rescale_orders(session, list(used_dates), row, profit_rate, loss_rate)
    else:
        row = ProfitAllocationRule(created_by=actor, updated_by=actor)
        session.add(row)
    row.rule_type = rule_type
    row.starts_on = starts_on
    row.ends_on = ends_on
    row.profit_rate = profit_rate
    row.loss_rate = loss_rate
    row.updated_by = actor
    session.flush()

    # 自动补齐此前售出时未匹配规则的订单；跳过被其他事务锁住的订单，
    # 其显示仍按售出日期匹配，之后保存分润时会绑定，避免与售出事务互锁。
    sold_on = order_sale_date_expression()
    pending = select(Order).where(Order.profit_rule_id.is_(None), sold_on.is_not(None))
    if starts_on is not None:
        pending = pending.where(sold_on >= starts_on)
    if ends_on is not None:
        pending = pending.where(sold_on <= ends_on)
    matched = list(session.scalars(pending.with_for_update(skip_locked=True)).all())
    for order in matched:
        order.profit_rule_id = row.id

    def printable(value):
        return str(value) if value is not None else None

    record_audit(session, action=AuditAction.POLICY_CHANGE, entity_type="profit_allocation_rule", entity_id=str(row.id),
                 actor=actor, before={key: printable(value) for key, value in before.items()} if before else None,
                 after={"rule_type": rule_type, "starts_on": printable(starts_on), "ends_on": printable(ends_on),
                        "profit_rate": printable(profit_rate), "loss_rate": printable(loss_rate),
                        "matched_orders": len(matched), "rescaled_orders": rescaled})
    session.flush()
    return row
