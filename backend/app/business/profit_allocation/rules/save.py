"""分润规则保存、有效期保护、订单补关联和变更审计。"""
from uuid import uuid4
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.money import to_money
from app.domain.enums import AuditAction
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.audit import record_audit

from .impact import affected_orders
from .recalculation import rescale_orders
from .matching import list_rules, lock_rules


_RULE_FIELDS = ("direction", "rule_type", "starts_on", "ends_on", "profit_rate", "loss_rate")


def _snapshot(rule: ProfitAllocationRule) -> dict[str, str | None]:
    values = {key: getattr(rule, key) for key in _RULE_FIELDS}
    return {key: str(value) if value is not None else None for key, value in values.items()}


def _bind_unmatched(session: Session, rule: ProfitAllocationRule, ids: list[int]) -> int:
    # 跳过正在售出的订单以避免互锁。读取仍按当前盈亏方向匹配，保存分润时再绑定。
    if not ids:
        return 0
    pending = select(Order).where(Order.id.in_(ids)).with_for_update(skip_locked=True)
    matched = session.scalars(pending).all()
    for order in matched:
        order.profit_rule_id = rule.id
    return len(matched)


def _validate_rates(rule_type: str, direction: str, profit_rate: Decimal | None, loss_rate: Decimal | None) -> None:
    if direction not in {"BOTH", "PROFIT", "LOSS"}:
        raise Validation("分润方向无效")
    for side, label, rate in (("PROFIT", "盈利", profit_rate), ("LOSS", "亏损", loss_rate)):
        active = direction in ("BOTH", side)
        if rule_type == "profit_allocation_rule_01" or not active:
            if rate is not None:
                raise Validation("规则 1 的公司比例由订单单独填写" if active else f"不能同时修改{label}比例")
        elif rate is None or not rate.is_finite() or not 0 <= rate <= 100:
            raise Validation(f"规则 2 须填写 0% 至 100% 的{label}公司比例")


def _split_shared_rule(row: ProfitAllocationRule, direction: str, actor: str) -> None:
    """原记录保留另一方向，编辑方向单独新建，历史结算引用的编号仍然有效。"""
    row.direction = "LOSS" if direction == "PROFIT" else "PROFIT"
    if direction == "PROFIT":
        row.profit_rate = None
    else:
        row.loss_rate = None
    row.updated_by = actor


def save_rule(
    session: Session, *, rule_type: str, starts_on: date | None, ends_on: date | None,
    profit_rate: Decimal | None, loss_rate: Decimal | None, actor: str, rule_id: int | None = None,
    expected: dict | None = None, direction: str = "BOTH",
) -> ProfitAllocationRule:
    if rule_type not in {"profit_allocation_rule_01", "profit_allocation_rule_02"}:
        raise Validation("分润规则类型无效")
    if starts_on is not None and ends_on is not None and starts_on > ends_on:
        raise Validation("规则生效开始日期不能晚于结束日期")
    _validate_rates(rule_type, direction, profit_rate, loss_rate)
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
    if row is not None and row.direction not in ("BOTH", direction):
        raise Conflict("分润规则方向已变化，请重新加载后编辑", code=ErrorCode.VERSION_CONFLICT)
    for other in rules:
        if direction != "BOTH" and other.direction not in ("BOTH", direction):
            continue
        if row is not None and other.id == row.id:
            continue
        if (ends_on is None or other.starts_on is None or other.starts_on <= ends_on) and (
            other.ends_on is None or starts_on is None or starts_on <= other.ends_on
        ):
            raise Validation("分润规则有效期不可重叠")
    impact = affected_orders(session, row, rule_type, starts_on, ends_on, direction=direction)
    old_rates = None
    before = None
    split_from_id = None
    if row is not None:
        before = _snapshot(row)
        rate_changed = ((profit_rate is not None and row.profit_rate != profit_rate)
                        or (loss_rate is not None and row.loss_rate != loss_rate))
        if impact.used_ids and rate_changed:
            old_rates = (row.profit_rate, row.loss_rate)
        if row.direction != direction:
            split_from_id = row.id
            _split_shared_rule(row, direction, actor)
            row = None
    if row is None:
        row = ProfitAllocationRule(created_by=actor, updated_by=actor)
        session.add(row)
    row.direction = direction
    row.rule_type = rule_type
    row.starts_on = starts_on
    row.ends_on = ends_on
    row.profit_rate = profit_rate
    row.loss_rate = loss_rate
    row.updated_by = actor
    session.flush()

    # 共用规则拆分时，逐单审计关联本次保存后实际生效的规则编号。
    batch = uuid4().hex
    rescaled = rescale_orders(session, impact, row, actor=actor, old_rates=old_rates, batch=batch) if old_rates else 0
    matched = _bind_unmatched(session, row, impact.unmatched_ids)
    record_audit(
        session, action=AuditAction.POLICY_CHANGE, entity_type="profit_allocation_rule", entity_id=str(row.id),
        actor=actor, before=before,
        after={**_snapshot(row), "matched_orders": matched, "rescaled_orders": rescaled,
               "rescale_batch": batch if rescaled else None, "split_from_id": split_from_id},
    )
    session.flush()
    return row
