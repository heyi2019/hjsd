"""订单详情资金流水和返点明细展示。"""
from __future__ import annotations

from typing import TYPE_CHECKING

from .schemas import DetailFinanceRowOut

if TYPE_CHECKING:
    from .execution_schemas import AccountExecutionOrderOut, ExecutionRebateOut


def _finance_type(
    event_type: str,
    direction: str,
    category: str | None = None,
    *,
    order_type: str | None = None,
) -> str:
    if event_type in {"CANCEL", "REFUND"} or (not event_type and category == "REFUND"):
        return "退款收入" if direction == "IN" else "退款支出"
    if event_type == "BUY":
        # DG 不允许 BUY（仅全款），无代挂成本概念，BUY 标签只区分回收/提号。
        return {"HS": "回收成本", "TH": "提号成本"}.get(order_type, "成本")
    labels = {
        "SELL": "售出收入", "INSTALLMENT_PAYMENT": "分期回款",
        "REBATE": "返点收入",
        "OPERATING_EXPENSE": "运营费用",
    }
    return labels.get(event_type) or labels.get(category or "") or ("其他收入" if direction == "IN" else "其他支出")


def _rebate_type(rebate: ExecutionRebateOut) -> str:
    return {"BUY": "买号返点", "SELL": "卖号返点"}.get(rebate.rebate_type, rebate.rebate_type)


def build_finance_rows(
    orders: list[AccountExecutionOrderOut],
    *,
    action_model_rebate_nos: set[str] | None = None,
    deposit_loss_flow_nos: set[str] | None = None,
) -> list[DetailFinanceRowOut]:
    action_model_rebate_nos = action_model_rebate_nos or set()
    deposit_loss_flow_nos = deposit_loss_flow_nos or set()
    rows: list[DetailFinanceRowOut] = []
    for order in orders:
        for event in order.events:
            for flow in event.cashflows:
                if flow.flow_no in deposit_loss_flow_nos:
                    continue
                rows.append(DetailFinanceRowOut(
                    key=f"flow-{flow.flow_no}", flow_no=flow.flow_no, type=_finance_type(event.event_type, flow.direction, flow.category, order_type=order.order_type),
                    direction="支出" if flow.direction == "OUT" else "收入", amount=flow.amount,
                    occurred_at=flow.occurred_at, pool_id=flow.pool_id, pool_name=flow.pool_name or "未分配资金账户", note=flow.note or "",
                    operator=flow.operator, operator_user_ids=flow.operator_user_ids, event_id=event.id,
                ))
        for flow in order.cashflows:
            if flow.flow_no in deposit_loss_flow_nos:
                continue
            rows.append(DetailFinanceRowOut(
                key=f"flow-{flow.flow_no}", flow_no=flow.flow_no, type=_finance_type("", flow.direction, flow.category, order_type=order.order_type),
                direction="支出" if flow.direction == "OUT" else "收入", amount=flow.amount,
                occurred_at=flow.occurred_at, pool_id=flow.pool_id, pool_name=flow.pool_name or "未分配资金账户", note=flow.note or "", operator=flow.operator,
                operator_user_ids=flow.operator_user_ids,
            ))
        for rebate in order.rebates:
            if rebate.rebate_no in action_model_rebate_nos:
                continue
            rows.append(DetailFinanceRowOut(
                key=f"rebate-{rebate.id}", flow_no=rebate.rebate_no, type=_rebate_type(rebate),
                direction="收入", amount=rebate.amount, occurred_at=rebate.collected_at,
                pool_name="-", note="", operator="-",
            ))
    return rows


