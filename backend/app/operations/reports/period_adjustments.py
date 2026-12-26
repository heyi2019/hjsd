"""损益调整项：订单押金、内部划转按核算日剔除，独立收支按发生日归集。"""
from collections.abc import Iterable
from datetime import date

from sqlalchemy import Integer, and_, case, cast, func, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session, aliased

from app.domain.enums import AccountingAttribute, CashflowLedgerType, CashflowSourceType, Direction
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.finance.cashflow.reads.studio_scope import studio_capital_filter
from app.shared.orders.order_amounts import business_cashflow_filter


def _excluded(flow):
    return or_(
        studio_capital_filter(flow),
        flow.source_type.in_((CashflowSourceType.DEPOSIT.value, CashflowSourceType.TRANSFER.value)),
        flow.accounting_attribute.in_((AccountingAttribute.DEPOSIT.value, AccountingAttribute.INTERNAL_TRANSFER.value)),
    )


def _operating_expense(flow):
    return and_(
        flow.order_id.is_(None),
        flow.deleted_at.is_(None),
        flow.ledger_type != CashflowLedgerType.STUDIO.value,
        flow.direction == Direction.OUT.value,
        ~_excluded(flow),
        flow.source_type.notin_((CashflowSourceType.ORDER_EVENT.value, CashflowSourceType.REVERSAL.value)),
        or_(flow.accounting_attribute == AccountingAttribute.OPERATING_EXPENSE.value,
            flow.category == "OPERATING_COST"),
    )


def period_adjustments(
    session: Session, *, order_ids: Iterable[int], from_date: date | None, to_date: date | None,
    pool_ids: Iterable[int] | None, include_independent: bool, detail_direction: Direction | None = None,
):
    """只返回需要调整的收支。冲销按原流水分类，原流水不受当期日期限制。"""
    original = aliased(Cashflow)
    reversal = Cashflow.source_type == CashflowSourceType.REVERSAL.value
    excluded = case((original.id.is_not(None), _excluded(original)), else_=_excluded(Cashflow))
    # 普通订单收支已由订单汇总计入。只查可能需要扣回的流水，押金损失重分类不重复扣除。
    # 与独立流水做 OR 时，将订单数组展开为集合，避免通用计划逐行扫描整个 ANY 数组。
    orders = select(func.unnest(cast(list(order_ids), ARRAY(Integer))))
    linked = and_(
        or_(_excluded(Cashflow), reversal), business_cashflow_filter(),
        Cashflow.order_id.in_(orders), excluded,
    )
    scope = linked
    if include_independent:
        independent = [Cashflow.order_id.is_(None), ~excluded]
        if pool_ids is not None:
            independent.append(Cashflow.pool_id.in_(pool_ids))
        if from_date is not None:
            independent.append(Cashflow.occurred_on >= from_date)
        if to_date is not None:
            independent.append(Cashflow.occurred_on <= to_date)
        scope = or_(linked, and_(*independent))

    # 工作室费用由资金中心单独汇总，独立业务费用冲销仅冲减原先计入的支出。
    operating = case(
        (_operating_expense(Cashflow), Cashflow.amount),
        (and_(Cashflow.order_id.is_(None), Cashflow.ledger_type != CashflowLedgerType.STUDIO.value,
              _operating_expense(original)), -Cashflow.amount),
        else_=0,
    )
    keys = (Cashflow.order_id, Cashflow.occurred_on, Cashflow.direction)
    if detail_direction is not None:
        stmt = select(*keys, Cashflow.id, Cashflow.flow_no, Cashflow.pool_id, Pool.name,
                      Cashflow.amount, Cashflow.entry_source, Cashflow.category).join(Pool, Pool.id == Cashflow.pool_id)
        stmt = stmt.where(Cashflow.direction == detail_direction.value)
    else:
        stmt = select(*keys, func.sum(Cashflow.amount), func.sum(operating)).group_by(*keys)
    return session.execute(
        stmt
        .outerjoin(original, and_(reversal, original.flow_no == Cashflow.source_id))
        .where(Cashflow.deleted_at.is_(None), scope)
    )
