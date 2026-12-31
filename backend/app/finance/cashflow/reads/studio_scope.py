"""工作室运营、资本和工资流水的分类及冲销口径。"""
from __future__ import annotations
from typing import Any

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import aliased

from app.domain.enums import AccountingAttribute, CashflowLedgerType, CashflowSourceType, Direction
from app.domain.trade_models.cashflow import Cashflow
from app.finance.attributes import STUDIO_CAPITAL, MANUAL_EXCLUDED_CATEGORIES, STUDIO_EXPENSE_ATTRIBUTE, STUDIO_INCOME_ATTRIBUTE


def studio_scope() -> Any:
    """工作室运营账簿的顶层条件。

    纳入两类流水（净额均为「工作室运营收支」）：
    - 手工登记：direction 与核算属性必须配对（OUT+运营支出 / IN+回收收入）；
    - 工作室流水的冲销：核算属性为 REVERSAL、账簿随原流水继承为 STUDIO，
      direction 与原流水相反。汇总时按反向方向做带符号汇总，使冲销抵消原流水。
    """
    manual = and_(
        Cashflow.source_type == CashflowSourceType.MANUAL.value,
        or_(
            and_(
                Cashflow.direction == Direction.OUT.value,
                Cashflow.accounting_attribute == STUDIO_EXPENSE_ATTRIBUTE,
            ),
            and_(
                Cashflow.direction == Direction.IN.value,
                Cashflow.accounting_attribute == STUDIO_INCOME_ATTRIBUTE,
            ),
        ),
    )
    # 冲销流水：REVERSAL 属性 + REVERSAL 来源；账簿随原流水继承为 STUDIO。
    # 冲销写入已下线，本谓词保留以兼容历史 REVERSAL 流水。
    reversal = and_(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        Cashflow.accounting_attribute == AccountingAttribute.REVERSAL.value,
    )
    return and_(
        Cashflow.ledger_type == CashflowLedgerType.STUDIO.value,
        # 订单普通资金流水（挂 order_id 但无事件/押金/划转）属订单口径，不计入工作室收支。
        Cashflow.order_id.is_(None),
        or_(Cashflow.category.is_(None), Cashflow.category.notin_(MANUAL_EXCLUDED_CATEGORIES)),
        or_(manual, reversal),
    )


def effective_studio_values(*, include_payroll=True):
    """还原工作室原收支方向和带符号金额，工资扣款退回抵减收入。"""
    reversal = Cashflow.source_type == CashflowSourceType.REVERSAL.value
    opposite = case((Cashflow.direction == Direction.OUT.value, Direction.IN.value), else_=Direction.OUT.value)
    direction = case((reversal, opposite), else_=Cashflow.direction)
    amount = case((reversal, -Cashflow.amount), else_=Cashflow.amount)
    # 运营面板已排除工资及其冲销，避免在每个汇总表达式中再关联工资扣款原流水。
    if not include_payroll:
        return direction, amount
    original = aliased(Cashflow)
    refund = and_(Cashflow.entry_source == "PAYROLL", Cashflow.category == "工资扣款退回",
                  Cashflow.source_type == CashflowSourceType.MANUAL.value)
    refund_reversal = and_(Cashflow.entry_source == "PAYROLL",
                           Cashflow.source_type == CashflowSourceType.REVERSAL.value,
                           select(original.id).where(original.flow_no == Cashflow.source_id,
                                                     original.category == "工资扣款退回").exists())
    return (
        case((or_(refund, refund_reversal), Direction.IN.value), else_=direction),
        case((refund, -Cashflow.amount), (refund_reversal, Cashflow.amount), else_=amount),
    )


def effective_studio_category():
    original = aliased(Cashflow)
    original_category = select(original.category).where(original.flow_no == Cashflow.source_id).scalar_subquery()
    return case((Cashflow.source_type == CashflowSourceType.REVERSAL.value,
                 func.coalesce(original_category, Cashflow.category)), else_=Cashflow.category)


def capital_category_filter(flow):
    return or_(*(and_(flow.direction == direction, flow.category == category)
                 for category, (direction, _) in STUDIO_CAPITAL.items()))


def studio_capital_filter(flow):
    """工作室资本收支不参与损益，普通业务同名分类仍按原口径核算。"""
    return and_(flow.ledger_type == CashflowLedgerType.STUDIO.value, flow.order_id.is_(None),
                capital_category_filter(flow))


def studio_operating_scope(*, include_payroll=False):
    original = aliased(Cashflow)

    def excluded(flow):
        capital = studio_capital_filter(flow)
        return capital if include_payroll else or_(capital, flow.entry_source.is_not_distinct_from("PAYROLL"))

    distribution_reversal = and_(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        select(original.id).where(original.flow_no == Cashflow.source_id, excluded(original)).exists(),
    )
    return and_(studio_scope(), ~excluded(Cashflow), ~distribution_reversal)
