"""installments.queries：分期合约列表与合计的只读查询（无写事务）。

`_apply_installment_filters` 是列表与合计共用的筛选条件。
"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import Integer, Select, any_, case, cast, false, func, or_, select, tuple_
from sqlalchemy.dialects.postgresql import ARRAY, distinct_on
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import PERM_CUSTOMER_READ, CurrentUser
from app.business.shared.installment_payments import valid_payment_condition
from app.shared.orders.party_search import order_party_keyword_conditions
from app.shared.orders.installment_overdue import COLLECTIBLE_STATUSES, FOLLOWUP_STATUSES, overdue_contract_condition
from app.shared.orders.installment_customers import REPAYMENT_ROLES, installment_payers
from app.shared.scope import owner_scope_filter
from app.domain.enums import InstallmentStatus
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentDisposition, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.domain.parties import Customer, OrderCustomerRole
from app.domain.trade_models.account import Account


def _due_window(today: date):
    due = InstallmentSchedule.due_on
    return case(
        (due < today, "OVERDUE"),
        (due == today, "DUE_TODAY"),
        (due <= today + timedelta(days=3), "DUE_SOON"),
    )


def _unpaid_period():
    return InstallmentSchedule.received_amount + InstallmentSchedule.waived_amount < InstallmentSchedule.due_amount


def collection_reminders(session: Session, *, status: str | None = None, **filters) -> dict:
    """快捷入口互相切换，保留客户、成交日期和权限范围，不叠加当前回款时间筛选。"""
    today = date.today()
    window = _due_window(today)
    balance = InstallmentSchedule.due_amount - InstallmentSchedule.received_amount - InstallmentSchedule.waived_amount
    stmt = (
        select(window, func.count(Installment.id.distinct()), func.sum(balance))
        .select_from(Installment)
        .join(Order, Order.id == Installment.order_id)
        .join(InstallmentSchedule, InstallmentSchedule.installment_id == Installment.id)
        .where(Installment.status.in_(FOLLOWUP_STATUSES), _unpaid_period(),
               InstallmentSchedule.due_on <= today + timedelta(days=3))
        .group_by(window)
    )
    stmt = _apply_installment_filters(stmt, session=session, **filters)
    result = {key: {"count": 0, "amount": Decimal("0.00")} for key in ("DUE_TODAY", "DUE_SOON", "OVERDUE")}
    for key, count, amount in session.execute(stmt):
        result[key] = {"count": count, "amount": to_money(amount)}
    return result


def _apply_installment_filters(
    stmt: Select[Any],
    *,
    session: Session,
    keyword: str | None = None, inst_no: str | None = None,
    status: str | None = None,
    order_id: int | None = None,
    contract_type: str | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
):
    """分期合约的公共筛选条件（列表与合计必须同一份，避免口径漂移）。

    调用方需已 `join(Order)`：日期区间按**订单成交日期**筛，与前端原先的本地筛选同义。
    `contract_type` 是 Installment 自身列（非 Order），面板按类型分列时列表与合计须同条件。
    """
    if status:
        overdue = overdue_contract_condition(date.today(), include_defaulted=True)
        if status == InstallmentStatus.OVERDUE.value:
            stmt = stmt.where(overdue)
        elif status in ("DUE_TODAY", "DUE_SOON"):
            stmt = stmt.where(Installment.status.in_(FOLLOWUP_STATUSES), select(InstallmentSchedule.id).where(
                InstallmentSchedule.installment_id == Installment.id, _unpaid_period(),
                _due_window(date.today()) == status,
            ).exists())
        elif status == InstallmentStatus.ACTIVE.value:
            stmt = stmt.where(Installment.status.in_(COLLECTIBLE_STATUSES), ~overdue)
        else:
            # 内部 PENDING 查询保留“尚未收款”的存储状态，界面“还款中”使用 ACTIVE。
            stmt = stmt.where(Installment.status == status)
    if inst_no:
        stmt = stmt.where(Installment.inst_no == inst_no)
    if keyword and (term := keyword.strip()):
        payers = installment_payers().subquery()
        stmt = stmt.where(or_(
            Installment.inst_no.icontains(term, autoescape=True),
            Order.order_no.icontains(term, autoescape=True),
            *order_party_keyword_conditions(
                session, Order.id, term, user, include_source=True,
                customer_filter=tuple_(Installment.id, OrderCustomerRole.id).in_(select(payers.c.contract_id, payers.c.role_id)),
            ),
        ))
    if order_id:
        stmt = stmt.where(Installment.order_id == order_id)
    if contract_type:
        stmt = stmt.where(Installment.contract_type == contract_type)
    if trade_date_from is not None:
        stmt = stmt.where(Order.trade_date >= trade_date_from)
    if trade_date_to is not None:
        stmt = stmt.where(Order.trade_date <= trade_date_to)
    if user is not None:
        scope = owner_scope_filter(Order.owner_id, user, session)
        if scope is not None:
            stmt = stmt.where(scope)
    return stmt


def last_payment_pools(session: Session, contract_numbers: list[str]) -> dict[str, int]:
    """按登记顺序取各合约最近一笔实际分期收款账户，包含首付款。"""
    if not contract_numbers:
        return {}
    rows = session.execute(select(Cashflow.source_id, Cashflow.pool_id).where(
        valid_payment_condition(), Cashflow.source_id.in_(contract_numbers),
    ).ext(distinct_on(Cashflow.source_id)).order_by(Cashflow.source_id, Cashflow.id.desc()))
    return {number: pool_id for number, pool_id in rows}


def list_installments(
    session: Session,
    *,
    keyword: str | None = None, inst_no: str | None = None,
    status: str | None = None,
    order_id: int | None = None,
    contract_type: str | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
    limit: int | None = None,
    offset: int = 0,
    sort_desc: bool = False,
) -> list[Installment]:
    stmt = _apply_installment_filters(
        select(Installment).join(Order, Order.id == Installment.order_id),
        session=session, keyword=keyword, inst_no=inst_no,
        status=status,
        order_id=order_id,
        contract_type=contract_type,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        user=user,
    )
    ordering = Installment.id.desc() if sort_desc else Installment.id.asc()
    return list(session.scalars(stmt.order_by(ordering).limit(limit).offset(offset)).all())


def count_installments(
    session: Session, *, keyword: str | None = None, inst_no: str | None = None, status: str | None = None, order_id: int | None = None,
    contract_type: str | None = None, trade_date_from: date | None = None,
    trade_date_to: date | None = None, user: CurrentUser | None = None,
) -> int:
    stmt = _apply_installment_filters(
        select(func.count(Installment.id)).join(Order, Order.id == Installment.order_id),
        session=session, keyword=keyword, inst_no=inst_no, status=status, order_id=order_id, contract_type=contract_type,
        trade_date_from=trade_date_from, trade_date_to=trade_date_to, user=user,
    )
    return int(session.scalar(stmt) or 0)


def visible_customer_condition(session: Session, user: CurrentUser | None):
    """还款人档案与订单独立授权，列表、导出及幂等回放共用。"""
    if user is None:
        return None
    if not user.has(PERM_CUSTOMER_READ):
        return false()
    return owner_scope_filter(Customer.owner_id, user, session)


def installment_order_context(
    session: Session,
    orders: list[Order],
    items: Sequence[Installment] | None = None,
    *, user: CurrentUser | None = None,
) -> dict[int, dict[str, object]]:
    """传入合约时按合约 ID 组装；未建约时仅按订单 ID 组装。"""
    if not orders:
        return {}

    order_ids = [order.id for order in orders]
    account_ids = [order.account_id for order in orders if order.account_id is not None]
    accounts = {
        account.id: account
        for account in session.execute(
            select(Account.id, Account.game_type, Account.game_account, Account.business_mode, Account.bound_phone)
            .where(Account.id == any_(cast(account_ids, ARRAY(Integer))))
        ).all()
    } if account_ids else {}

    party_names: dict[int, dict[str, list[dict[str, object]]]] = defaultdict(lambda: defaultdict(list))
    if items is not None:
        payers = installment_payers(
            Installment.id == any_(cast([item.id for item in items], ARRAY(Integer))),
        ).subquery()
        party_query = (
            select(payers.c.contract_id, OrderCustomerRole.role, Customer.id, Customer.display_name)
            .select_from(payers).join(OrderCustomerRole, OrderCustomerRole.id == payers.c.role_id)
            .join(Customer, Customer.id == payers.c.customer_id)
        )
    else:
        party_query = (
            select(OrderCustomerRole.order_id, OrderCustomerRole.role, Customer.id, Customer.display_name)
            .join(Customer, Customer.id == OrderCustomerRole.customer_id)
            .where(OrderCustomerRole.order_id == any_(cast(order_ids, ARRAY(Integer))),
                   OrderCustomerRole.role.in_(REPAYMENT_ROLES))
        )
    scope = visible_customer_condition(session, user)
    if scope is not None:
        party_query = party_query.where(scope)
    for key, role, customer_id, name in session.execute(party_query.order_by(OrderCustomerRole.id)):
        party_names[key][role].append({"id": customer_id, "name": name})
    parties = {
        order_id: names.get("INSTALLMENT_CUSTOMER") or names["BUYER"]
        for order_id, names in party_names.items()
    }

    archived = {}
    cancelled = [item.id for item in items or () if item.status == "CANCELLED"]
    if cancelled:
        for contract_id, phone, owner in session.execute(select(
            Installment.id, AuditLog.after_json["bound_phone"].as_string(),
            AuditLog.after_json["bound_phone_owner"].as_string(),
        ).join(AuditLog, AuditLog.entity_id == Installment.inst_no).where(
            Installment.id == any_(cast(cancelled, ARRAY(Integer))),
            AuditLog.team_id.is_not_distinct_from(Installment.team_id), AuditLog.entity_type == "installment",
            AuditLog.action.in_(("INSTALLMENT_CREATE", "INSTALLMENT_CANCEL")),
        ).order_by(AuditLog.id)):
            archived[contract_id] = (phone, owner)
    result: dict[int, dict[str, object]] = {}
    by_id = {order.id: order for order in orders}
    for row in (orders if items is None else items):
        order = by_id[row.order_id] if items is not None else row
        account = accounts.get(order.account_id)
        snapshot = order.account_snapshot or {}
        delivery = order.form_extra or {}
        result[row.id] = {
            "id": order.id,
            "order_no": order.order_no,
            "order_type": order.order_type,
            "trade_date": order.trade_date,
            "account_game_type": (account.game_type if account else None) or snapshot.get("game_type"),
            "account_game_account": (account.game_account if account else None) or snapshot.get("game_account"),
            "account_business_mode": account.business_mode if account else None,
            "party_name": "、".join(str(item["name"]) for item in parties[row.id]) if row.id in parties else None,
            "party_customers": parties.get(row.id, []),
            # 已保存的卖号交付资料是当前值；显式清空时也不能回退到旧账号快照。
            "bound_phone": delivery.get(
                "sell_bound_phone", (account.bound_phone if account else None) or snapshot.get("bound_phone")
            ),
            "bound_phone_owner": delivery.get("sell_bound_phone_owner", snapshot.get("bound_phone_owner")),
        }
        if items is not None and row.status == "CANCELLED":
            result[row.id]["bound_phone"], result[row.id]["bound_phone_owner"] = archived.get(row.id, (None, None))
    return result


def list_installment_export_details(
    session: Session,
    installment_ids: list[int],
) -> tuple[
    dict[int, list[InstallmentSchedule]],
    dict[int, list[InstallmentDisposition]],
]:
    """批量读取导出所需的期次和处置明细，避免按合约逐条查询。"""
    if not installment_ids:
        return {}, {}

    schedules_by_installment: dict[int, list[InstallmentSchedule]] = defaultdict(list)
    schedules = session.scalars(
        select(InstallmentSchedule)
        .where(InstallmentSchedule.installment_id == any_(cast(installment_ids, ARRAY(Integer))))
        .order_by(InstallmentSchedule.installment_id, InstallmentSchedule.period_no)
    ).all()
    for schedule in schedules:
        schedules_by_installment[schedule.installment_id].append(schedule)

    dispositions_by_installment: dict[int, list[InstallmentDisposition]] = defaultdict(list)
    dispositions = session.scalars(
        select(InstallmentDisposition)
        .where(InstallmentDisposition.installment_id == any_(cast(installment_ids, ARRAY(Integer))))
        .order_by(
            InstallmentDisposition.installment_id,
            InstallmentDisposition.occurred_on,
            InstallmentDisposition.id,
        )
    ).all()
    for disposition in dispositions:
        dispositions_by_installment[disposition.installment_id].append(disposition)

    return dict(schedules_by_installment), dict(dispositions_by_installment)


def installment_totals(
    session: Session,
    *,
    keyword: str | None = None, inst_no: str | None = None,
    status: str | None = None,
    order_id: int | None = None,
    contract_type: str | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
) -> dict[str, Decimal]:
    """按与列表**完全相同**的条件聚合总应收 / 已收 / 剩余（Decimal，服务端唯一口径）。

    已取消合约保留列表历史，但不计入应收、已收和剩余汇总。
    """
    receivable = (
        Installment.down_payment
        + Installment.per_period * Installment.periods
        + func.coalesce(Installment.final_period_adjustment, 0)
        - Installment.waived_amount
    )
    remaining = func.greatest(
        receivable
        - Installment.paid_amount
        - func.coalesce(Installment.bad_debt_amount, 0),
        0,
    )
    effective = Installment.status != InstallmentStatus.CANCELLED.value
    stmt = _apply_installment_filters(
        select(
            func.coalesce(func.sum(case((effective, receivable), else_=0)), 0),
            func.coalesce(func.sum(case((effective, Installment.paid_amount), else_=0)), 0),
            func.coalesce(func.sum(case((effective, remaining), else_=0)), 0),
            func.count(Installment.id),
            func.count(Installment.id).filter(overdue_contract_condition(date.today(), include_defaulted=True)),
        ).join(Order, Order.id == Installment.order_id),
        session=session, keyword=keyword, inst_no=inst_no,
        status=status,
        order_id=order_id,
        contract_type=contract_type,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        user=user,
    )
    total_receivable, total_paid, total_remaining, total_count, overdue_count = session.execute(stmt).one()
    return {
        "total_receivable": to_money(total_receivable or 0),
        "total_paid": to_money(total_paid or 0),
        "total_remaining": to_money(total_remaining or 0),
        "total_count": int(total_count or 0),
        "overdue_count": int(overdue_count or 0),
    }
