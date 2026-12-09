"""分期建档的纯计算与金额守卫：计划/费率/期次/金额，不含任何 session 写入。"""
from __future__ import annotations

from typing import Any
from decimal import Decimal, ROUND_CEILING, ROUND_HALF_UP
from pydantic import ValidationError as PydanticValidationError
from app.core.input_validation import non_negative_amount
from app.core.errors import Validation
from app.business.installments.creation.create_schema import ScheduleCreate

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
    if periods <= 0:
        raise Validation("期数必须大于 0", details={"field": "periods", "value": periods})
    if down > sale:
        raise Validation("首付不能超过售出金额", details={"field": "down_payment"})
    base = sale - down
    total = base + fee
    suggested = (total / Decimal(periods)).quantize(Decimal("0.01"), rounding=ROUND_CEILING)
    supplied = None if per_period is None else non_negative_amount(per_period, field="per_period")
    effective = suggested if supplied is None else supplied
    last = total - effective * (periods - 1)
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
            supplied * periods >= base and supplied * (periods - 1) <= total
        ),
    }


def _normalize_schedule(schedule: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    if not schedule:
        return []
    try:
        return [
            item.model_dump()
            for item in (ScheduleCreate.model_validate(raw) for raw in schedule)
        ]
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
    """分期金额三条守卫：首付≤本金≤分期总额、末期调整不为负。返回末期调整额。"""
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
    if per_period_amount + adjustment < 0:
        raise Validation("每期金额过高，最后一期金额不能为负数", details={"field": "per_period"})
    return adjustment


def _assert_service_fee_reconciliation(
    *,
    per_period_service_fee: Decimal,
    service_fee: Decimal,
    periods: int,
) -> None:
    """每期服务费勾稽：显式提供了每期服务费时，须与总额一致。

    `per_period_service_fee` 是纯展示字段，总账以 `service_fee` 总额为准；应收公式
    （`shared/installment_amounts.py::total_receivable`）不包含服务费字段。前端会自动把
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
