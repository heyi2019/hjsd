"""分润规则保存、有效期保护、订单补关联和变更审计。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.money import to_money
from app.domain.enums import AuditAction
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.audit import record_audit
from app.shared.order_sale import order_sale_date_expression

from .rule_recalculation import rescale_orders
from .rules import list_rules, lock_rules


_RULE_FIELDS = ("rule_type", "starts_on", "ends_on", "profit_rate", "loss_rate")


def _snapshot(rule: ProfitAllocationRule) -> dict[str, str | None]:
    values = {key: getattr(rule, key) for key in _RULE_FIELDS}
    return {key: str(value) if value is not None else None for key, value in values.items()}


def _unbound_in_period(rule: ProfitAllocationRule, sold_on):
    filters = [Order.profit_rule_id.is_(None), sold_on.is_not(None)]
    if rule.starts_on is not None:
        filters.append(sold_on >= rule.starts_on)
    if rule.ends_on is not None:
        filters.append(sold_on <= rule.ends_on)
    return and_(*filters)


def _check_usage(
    session: Session, rule: ProfitAllocationRule, rule_type: str, starts_on: date | None, ends_on: date | None,
) -> list[int]:
    """按旧有效期查找受保护订单，返回有售出日期的重算范围。"""
    sold_on = order_sale_date_expression()
    used = select(Order.id, sold_on).where(or_(
        Order.profit_rule_id == rule.id, _unbound_in_period(rule, sold_on),
    ))
    order_ids = []
    for order_id, day in session.execute(used):
        if rule.rule_type != rule_type:
            raise Validation("该规则已有订单使用，不能更改规则类型")
        if day is None:
            continue
        if (starts_on is not None and day < starts_on) or (ends_on is not None and day > ends_on):
            raise Validation("调整后的有效期不能排除已使用该规则的订单")
        order_ids.append(order_id)
    return order_ids


def _bind_unmatched(session: Session, rule: ProfitAllocationRule) -> int:
    # 跳过正在售出的订单以避免互锁。读取仍会按售出日期匹配，后续保存分润时再绑定。
    pending = select(Order).where(_unbound_in_period(rule, order_sale_date_expression()))
    matched = session.scalars(pending.with_for_update(skip_locked=True)).all()
    for order in matched:
        order.profit_rule_id = rule.id
    return len(matched)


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
    if rule_type == "profit_allocation_rule_02" and any(
        value is None or not value.is_finite() or not 0 <= value <= 100 for value in (profit_rate, loss_rate)
    ):
        raise Validation("规则 2 须填写 0% 至 100% 的盈利和亏损公司比例")
    profit_rate = to_money(profit_rate) if profit_rate is not None else None
    loss_rate = to_money(loss_rate) if loss_rate is not None else None
    lock_rules(session)
    rules = list_rules(session)
    row = next((rule for rule in rules if rule.id == rule_id), None) if rule_id is not None else None
    if rule_id is not None and row is None:
        raise NotFound("分润规则不存在")
    if row is not None and expected is not None:
        session.refresh(row)
        if any(getattr(row, key) != expected[key] for key in _RULE_FIELDS):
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
        before = _snapshot(row)
        order_ids = _check_usage(session, row, rule_type, starts_on, ends_on)
        if order_ids and (row.profit_rate != profit_rate or row.loss_rate != loss_rate):
            assert profit_rate is not None and loss_rate is not None
            rescaled = rescale_orders(session, order_ids, row, profit_rate=profit_rate, loss_rate=loss_rate)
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

    matched = _bind_unmatched(session, row)
    record_audit(
        session, action=AuditAction.POLICY_CHANGE, entity_type="profit_allocation_rule", entity_id=str(row.id),
        actor=actor, before=before,
        after={**_snapshot(row), "matched_orders": matched, "rescaled_orders": rescaled},
    )
    session.flush()
    return row
