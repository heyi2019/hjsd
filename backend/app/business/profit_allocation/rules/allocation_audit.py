"""在写入事务内固定每单分润配置、人员姓名和实际分配的分币结果。"""
from collections.abc import Sequence
from decimal import Decimal

from sqlalchemy.orm import Session

from app.core.money import to_money
from app.domain.enums import AuditAction
from app.shared.audit import record_audit
from .distribution import distribution_for_rule
from ..terms import AllocationRow, MatchedRule

_ACTIONS = {"BUY": "入库", "SELL": "售出", "OPERATION": "运营", "COMPANY": "公司"}
_REASONS = {"SET": "设置分润", "EDIT": "修改分润", "CANCEL": "取消分润", "RESCALE": "规则自动重算"}


def allocation_snapshot(rows: Sequence[AllocationRow], profit: Decimal, rate: Decimal | None,
                        rule: MatchedRule | None, names: dict[int, str]) -> dict:
    effective, amounts, rates, pending = distribution_for_rule(rows, profit, rate, rule)
    lines = []
    original = {row.id: row for row in rows}
    for row in effective:
        saved = original.get(row.id, row)
        uid = row.user_id
        company = uid is None and row.allocation_type in (None, "COMPANY")
        name = names.get(uid, f"员工 #{uid}") if uid is not None else "公司" if company else "未分配"
        action = _ACTIONS.get(row.allocation_type)
        label = f"{action} · {name}" if action and not company else name
        amount = None if pending else str(to_money(amounts[row.id]))
        percent = None if pending else str(to_money(rates[row.id]))
        fixed = bool(saved.allocation_amount)
        basis = f"固定 {to_money(saved.allocation_amount)}元" if fixed else f"比例 {to_money(saved.allocation_rate)}%"
        if company and rate is not None:
            basis = f"比例 {to_money(rate)}%"
        actual = "待调整" if pending else f"{amount}元"
        if not pending and not company and (fixed or to_money(saved.allocation_rate) != rates[row.id]):
            basis = f"原配置{basis}"
            actual += f"（实际 {percent}%）"
        lines.append({
            "user_id": uid, "name": name, "role": saved.role, "allocation_type": saved.allocation_type,
            "rate": str(to_money(saved.allocation_rate)), "amount": str(to_money(saved.allocation_amount)),
            "resolved_amount": amount, "resolved_rate": percent,
            "detail": f"{label}（{basis}）：{actual}",
        })
    return {"profit": str(to_money(profit)), "company_rate": str(to_money(rate)) if rate is not None and rows else None,
            "needs_adjustment": pending, "allocations": lines}


def record_allocation_change(db: Session, order_no: str, actor: str, before: dict, after: dict, *,
                             rescale_rule_id: int | None = None, batch: str | None = None) -> None:
    if rescale_rule_id is not None:
        kind = "RESCALE"
        after = {**after, "rule_id": rescale_rule_id, "rescale_batch": batch}
    elif not after["allocations"]:
        kind = "CANCEL"
    else:
        kind = "EDIT" if before["allocations"] else "SET"
    cause = {"SET": "手动设置分润", "EDIT": "手动修改分润", "CANCEL": "手动取消分润",
             "RESCALE": f"规则二公司比例从 {before['company_rate']}% 调整为 {after['company_rate']}%"}[kind]
    if kind == "EDIT":
        def recipients(side):
            return {(line["allocation_type"], line["user_id"]) for line in side["allocations"]}
        if recipients(before) != recipients(after):
            cause = "手动调整分润人员或分工"
        elif before["company_rate"] != after["company_rate"]:
            cause = f"手动调整公司比例 {before['company_rate']}% → {after['company_rate']}%"
        else:
            cause = "手动调整分润配置"
    after = {**after, "cause": cause, "share_changes": share_changes(before, after)}
    record_audit(db, action=AuditAction.PROFIT_ALLOCATION_SET, entity_type="order", entity_id=order_no,
                 actor=actor, before=before, after={**after, "change_kind": kind},
                 reason=_REASONS[kind], flush=rescale_rule_id is None)


def share_changes(before: dict, after: dict) -> list[dict]:
    """按员工合并各动作。待调整、暂停时不能将未知金额当零。"""
    if any(side.get("needs_adjustment") or side.get("suspended") for side in (before, after)):
        return []

    def totals(side):
        values = {}
        for line in side.get("shares", side["allocations"]):
            uid = line["user_id"]
            if uid is None and line.get("allocation_type") not in (None, "COMPANY"):
                continue
            amount = line.get("resolved_amount", line.get("amount"))
            if amount is not None:
                values[uid] = (line["name"], values.get(uid, ("", Decimal(0)))[1] + Decimal(amount))
        return values

    old, new = totals(before), totals(after)
    result = []
    for uid, (name, _) in (old | new).items():
        start = to_money(old.get(uid, ("", Decimal(0)))[1])
        end = to_money(new.get(uid, ("", Decimal(0)))[1])
        result.append({"user_id": uid, "name": name, "before": str(start), "after": str(end),
                       "delta": f"{end - start:+.2f}" if end != start else "0.00"})
    return result
