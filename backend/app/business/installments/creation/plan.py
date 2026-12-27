"""分期建档的纯计算与金额守卫：计划/费率/期次/金额，不含任何 session 写入。"""
from __future__ import annotations

from calendar import monthrange
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP
from typing import Any

from pydantic import ValidationError as PydanticValidationError

from app.business.installments.schemas.creation import MAX_INSTALLMENT_PERIODS, ScheduleCreate
from app.core.errors import Validation
from app.core.input_validation import non_negative_amount
from app.core.money import ZERO
from app.shared.orders.installment_amounts import display_period


def _check_periods(periods: int, down_payment: Decimal) -> None:
    if periods <= 0:
        raise Validation("期数必须大于 0", details={"field": "periods", "value": periods})
    if display_period(periods, down_payment) > MAX_INSTALLMENT_PERIODS:
        raise Validation(f"分期不能超过 {MAX_INSTALLMENT_PERIODS} 期", details={"field": "periods"})


def _check_last(last: Decimal, total: Decimal) -> None:
    if last == ZERO and total <= ZERO:
        raise Validation("分期总应收必须大于 0", details={"field": "principal"})
    if last <= ZERO:
        raise Validation("每期金额过高，最后一期金额必须大于 0", details={"field": "per_period"})


def _add_months(base: date, months: int) -> date:
    """按月推进到期日：`base + months` 个月，超出目标月天数时截断到月末。

    例：2026-01-31 + 1 个月 = 2026-02-28（闰年 29）。走标准库 calendar，
    不自己维护闰年与月末表，避免两者不一致导致到期日漂移。
    """
    total = base.month - 1 + months
    year = base.year + total // 12
    month = total % 12 + 1
    if year > date.max.year:
        raise Validation("分期计划超出日期范围，请调整余款首次到期日或期数", details={"field": "first_due_on"})
    return date(year, month, min(base.day, monthrange(year, month)[1]))


def sale_installment_plan(
    *,
    sale_amount: Any,
    down_payment: Any = 0,
    service_fee: Any = 0,
    periods: int,
    per_period: Any = None,
) -> dict[str, Any]:
    """Calculate the stock-sale installment plan using Decimal money values."""
    sale = non_negative_amount(sale_amount, field="sale_amount")
    down = non_negative_amount(down_payment, field="down_payment")
    fee = non_negative_amount(service_fee, field="service_fee")
    _check_periods(periods, down)
    if down > sale:
        raise Validation("首付不能超过售出金额", details={"field": "down_payment"})
    base = sale - down
    total = base + fee
    suggested = (total / Decimal(periods)).quantize(Decimal("0.01"), rounding=ROUND_CEILING)
    supplied = None if per_period is None else non_negative_amount(per_period, field="per_period")
    effective = suggested if supplied is None else supplied
    last = total - effective * (periods - 1)
    _check_last(last, sale + fee)
    return {
        "principal": sale,
        "down_payment": down,
        "service_fee": fee,
        "periods": periods,
        "base_amount": base,
        "total_schedule_amount": total,
        # per_period 返回「本次生效的每期金额」：调用方显式传入则回显传入值，
        # 否则回退到建议值 suggested。这样与基于 effective 计算的 last_period 口径一致。
        "per_period": effective,
        "last_period": last,
        "per_period_service_fee": (fee / Decimal(periods)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP),
        "per_period_matches": None if supplied is None else (
            supplied * periods >= base
        ),
    }


ScheduleInput = Sequence[ScheduleCreate | dict[str, Any]]


def _normalize_schedule(schedule: ScheduleInput | None) -> list[ScheduleCreate]:
    if not schedule:
        return []
    try:
        return [raw if isinstance(raw, ScheduleCreate) else ScheduleCreate.model_validate(raw) for raw in schedule]
    except PydanticValidationError as exc:
        raise Validation(
            "分期计划字段校验失败",
            details={
                "field": "schedule",
                "errors": [
                    {
                        "field": ".".join(str(part) for part in error["loc"]),
                        "message": error["msg"],
                    }
                    for error in exc.errors()
                ],
            },
        ) from exc


def _assert_installment_amounts(
    *,
    down_payment_amount: Decimal,
    principal_amount: Decimal,
    total_schedule_amount: Decimal,
    service_fee_amount: Decimal,
    per_period_amount: Decimal,
    adjust_final_period: bool,
) -> Decimal:
    """分期金额三条守卫：首付≤本金≤分期总额、末期应收为正。返回末期调整额。"""
    if down_payment_amount > principal_amount:
        raise Validation(
            "首付不能大于本金",
            details={
                "field": "down_payment",
                "down_payment": str(down_payment_amount),
                "principal": str(principal_amount),
            },
        )
    if principal_amount > total_schedule_amount:
        raise Validation(
            "本金不能大于首付与分期总额",
            details={
                "field": "principal",
                "principal": str(principal_amount),
                "maximum": str(total_schedule_amount),
            },
        )

    adjustment = principal_amount + service_fee_amount - total_schedule_amount if adjust_final_period else Decimal("0")
    _check_last(per_period_amount + adjustment, total_schedule_amount + adjustment)
    return adjustment


def _assert_service_fee_reconciliation(
    *,
    per_period_service_fee: Decimal,
    service_fee: Decimal,
    periods: int,
) -> None:
    """每期服务费勾稽：显式提供了每期服务费时，须与总额一致。

    `per_period_service_fee` 是纯展示字段，总账以 `service_fee` 总额为准；应收公式
    （`shared/orders/installment_amounts.py::total_receivable`）不包含服务费字段。前端会自动把
    每期服务费回填为「总额 / 期数（四舍五入到分）」，但允许手动修改——此守卫在
    「每期服务费 × 期数」与总额明显脱节时拒绝，避免展示值与总账矛盾。

    仅当每期服务费 > 0 时才校验（为 0 视为未提供，以总额为准），容差 `0.01 × 期数`
    吸收每期四舍五入到分产生的累计尾差（如 10 / 3 → 3.33，累计 9.99，差 0.01）。
    """
    if per_period_service_fee <= 0:
        return
    tolerance = Decimal("0.01") * periods
    if abs(per_period_service_fee * periods - service_fee) > tolerance:
        raise Validation(
            "每期服务费与总额不一致",
            details={
                "field": "per_period_service_fee",
                "per_period_service_fee": str(per_period_service_fee),
                "service_fee": str(service_fee),
                "periods": periods,
            },
        )


@dataclass(frozen=True)
class InstallmentPlan:
    principal: Decimal
    down_payment: Decimal
    service_fee: Decimal
    periods: int
    per_period_service_fee: Decimal
    per_period: Decimal
    final_period_adjustment: Decimal
    first_due_on: date
    custom_terms: dict[int, tuple[date, Decimal]]

    def dues(self) -> Iterator[tuple[int, date, Decimal, Decimal]]:
        """逐期返回期号、到期日、服务费率、应收金额。首付为第 0 期。"""
        yield 0, self.first_due_on, ZERO, self.down_payment
        for period_no in range(1, self.periods + 1):
            if period_no in self.custom_terms:
                due_on, fee_rate = self.custom_terms[period_no]
            else:
                due_on, fee_rate = _add_months(self.first_due_on, period_no - 1), ZERO
            adjustment = self.final_period_adjustment if period_no == self.periods else ZERO
            yield period_no, due_on, fee_rate, self.per_period + adjustment


def build_installment_plan(
    *,
    principal: Any,
    down_payment: Any,
    service_fee: Any,
    periods: int,
    per_period_service_fee: Any,
    per_period: Any,
    first_due_on: date,
    schedule: ScheduleInput | None,
    adjust_final_period: bool,
) -> InstallmentPlan:
    down_payment_amount = non_negative_amount(down_payment, field="down_payment")
    _check_periods(periods, down_payment_amount)
    custom_terms = {}
    for item in _normalize_schedule(schedule):
        if item.period_no > periods or item.period_no in custom_terms:
            raise Validation("分期计划期次必须从 1 开始且不能重复", details={"period_no": item.period_no})
        if item.period_no == 1 and item.due_on != first_due_on:
            raise Validation("余款首期到期日与还款计划的起始日期不一致", details={"field": "first_due_on"})
        rate = non_negative_amount(item.service_fee_rate, field="service_fee_rate")
        custom_terms[item.period_no] = (item.due_on, rate)

    principal_amount = non_negative_amount(principal, field="principal")
    per_period_service_fee_amount = non_negative_amount(
        per_period_service_fee, field="per_period_service_fee"
    )
    # 显式传值优先（含显式 0 = 不收服务费）；省略（None）按不收服务费处理。
    resolved_service_fee = service_fee if service_fee is not None else Decimal("0")
    service_fee_amount = non_negative_amount(resolved_service_fee, field="service_fee")
    per_period_amount = non_negative_amount(per_period, field="per_period")
    total_schedule_amount = down_payment_amount + per_period_amount * periods
    adjustment = _assert_installment_amounts(
        down_payment_amount=down_payment_amount,
        principal_amount=principal_amount,
        total_schedule_amount=total_schedule_amount,
        service_fee_amount=service_fee_amount,
        per_period_amount=per_period_amount,
        adjust_final_period=adjust_final_period,
    )
    _assert_service_fee_reconciliation(
        per_period_service_fee=per_period_service_fee_amount,
        service_fee=service_fee_amount,
        periods=periods,
    )

    return InstallmentPlan(
        principal=principal_amount, down_payment=down_payment_amount, service_fee=service_fee_amount,
        periods=periods, per_period_service_fee=per_period_service_fee_amount, per_period=per_period_amount,
        final_period_adjustment=adjustment, first_due_on=first_due_on, custom_terms=custom_terms,
    )
