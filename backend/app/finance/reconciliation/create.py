"""登记资金账户对账与余额快照。"""
from __future__ import annotations

from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.shared.forms.payment_proof import validate_payment_proof
from app.core.input_validation import non_negative_amount
from app.shared.audit import record_audit
from app.finance.overview.balances import account_totals_query
from app.core.errors import NotFound, Validation
from app.core.time import now_second
from app.core.money import to_money
from app.core.schemas import MAX_DATABASE_ID
from app.shared.operation_operators import upsert_operation_operators
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, ReconciliationStatus
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation
from app.shared.forms.form_field_rules import validate_form_extra
from app.shared.orders.order_amounts import business_cashflow_filter
from app.settings.field_definitions.pools import assert_pool_usable
from app.settings.attachments.service import create_attachment

from .._common import _text

# --------------------------------------------------------------------- 日对账
def _system_balance_as_of(session: Session, pool_id: int, reconciled_on: date, *, use_daily: bool = False) -> Decimal:
    # 仅只读预览可用日额。登记、校准仍按写事务中的流水核算。
    totals = account_totals_query([pool_id], as_of=reconciled_on, use_daily=use_daily).subquery()
    value = session.scalar(select(totals.c.income - totals.c.expense + totals.c.adjustment))
    return to_money(value or 0)


def _validate_unmatched_flow_ids(
    session: Session, pool: Pool, reconciled_on: date, adjust_balance: bool,
    unmatched_flow_ids: Iterable[int] | None,
) -> list[int]:
    """校验未达流水 ID 的格式、归属与可核对范围。"""
    try:
        raw_ids = list(unmatched_flow_ids or [])
    except TypeError as exc:
        raise Validation(
            "未达流水 ID 列表格式无效",
            details={"field": "unmatched_flow_ids"},
        ) from exc
    invalid_ids = [
        flow_id
        for flow_id in raw_ids
        if isinstance(flow_id, bool) or not isinstance(flow_id, int) or not 0 < flow_id <= MAX_DATABASE_ID
    ]
    if invalid_ids:
        raise Validation(
            "未达流水 ID 必须为数据库范围内的正整数",
            details={"field": "unmatched_flow_ids", "invalid": invalid_ids},
        )
    if len(raw_ids) != len(set(raw_ids)):
        raise Validation("未达流水不能重复", details={"field": "unmatched_flow_ids"})
    if adjust_balance:
        if raw_ids or reconciled_on > date.today():
            raise Validation("有未达流水或对账日期晚于今天，无法校准余额")
        if session.scalar(select(Reconciliation.id).where(
            Reconciliation.pool_id == pool.id, Reconciliation.adjust_balance.is_(True),
            Reconciliation.reconciled_on > reconciled_on,
        ).limit(1)):
            raise Validation("该日期之后已有余额校准记录，请核对日期")
    if raw_ids:
        eligible = and_(
            Cashflow.pool_id == pool.id, Cashflow.occurred_on <= reconciled_on, business_cashflow_filter(),
        )
        eligibility_by_id = dict(session.execute(
            select(Cashflow.id, eligible)
            .where(Cashflow.id.in_(raw_ids), Cashflow.deleted_at.is_(None))
            .order_by(Cashflow.id).with_for_update(read=True)
        ).all())
        missing = [flow_id for flow_id in raw_ids if flow_id not in eligibility_by_id]
        if missing:
            raise Validation(
                "未达流水不存在",
                details={"field": "unmatched_flow_ids", "missing": missing},
            )
        invalid = [flow_id for flow_id, allowed in eligibility_by_id.items() if not allowed]
        if invalid:
            raise Validation(
                "未达流水必须属于当前资金账户且不晚于对账日，并计入系统余额",
                details={"field": "unmatched_flow_ids", "invalid": invalid},
            )
    return raw_ids


def _system_balance_with_flow_ids(
    session: Session, pool: Pool, reconciled_on: date,
) -> tuple[Decimal, list[int] | None]:
    """取对账日系统余额；当日对账同时记录本秒纳入计算的流水范围供后续校准。"""
    if reconciled_on != date.today():
        return _system_balance_as_of(session, pool.id, reconciled_on), None
    # 同一快照固定截至实盘日的有效流水。旧订单改到当天、换账户仍被覆盖，
    # 不用可被业务编辑的 created_at 推断先后，也不吞掉同秒新登记的流水。
    totals = account_totals_query([pool.id], as_of=reconciled_on).subquery()
    included = select(func.array_agg(Cashflow.id)).where(
        Cashflow.team_id.is_not_distinct_from(pool.team_id), Cashflow.occurred_on <= reconciled_on,
        Cashflow.deleted_at.is_(None), business_cashflow_filter(),
    ).scalar_subquery()
    balance, ids = session.execute(select(
        totals.c.income - totals.c.expense + totals.c.adjustment, included
    )).one()
    return to_money(balance), ids or []


def _finalize_reconciliation(
    session: Session, item: Reconciliation, pool: Pool,
    *, system_balance: Decimal, statement: Decimal, difference: Decimal,
    raw_ids: list[int], text_reason: str | None, proof_images: list[str] | None,
    user: CurrentUser | None, actor: str, reconciled_on: date,
    adjust_balance: bool, operator_user_ids: list[int] | None,
) -> None:
    """写入对账凭证、日余额快照、审计与操作人。"""
    if proof_images:
        if user is None:
            raise Validation("上传凭证需要有效的登录用户", details={"field": "proof_images"})
        for index, proof in enumerate(proof_images, 1):
            create_attachment(
                session,
                entity_type="reconciliation",
                entity_id=str(item.id),
                file_name=f"对账凭证-{index}",
                content_type="application/octet-stream",
                content_base64=proof,
                user=user,
                validate_proof_media=True,
                allow_duplicate=True,
            )
    # 已有历史快照时保留原值，新快照取本次对账的系统余额。
    existing_snapshot = session.scalar(
        select(BalanceSnapshot.id).where(
            BalanceSnapshot.pool_id == pool.id,
            BalanceSnapshot.snapshot_on == reconciled_on,
        )
    )
    if existing_snapshot is None:
        session.add(
            BalanceSnapshot(
                pool_id=pool.id,
                snapshot_on=reconciled_on,
                balance=system_balance,
                reconciliation_id=item.id,
                created_by=actor,
                updated_by=actor,
            )
        )
        session.flush()
    record_audit(
        session,
        action=AuditAction.RECONCILIATION_CREATE,
        entity_type="reconciliation",
        entity_id=str(item.id),
        actor=actor,
        after={
            "pool_id": pool.id,
            "reconciled_on": reconciled_on.isoformat(),
            "system_balance": str(system_balance),
            "statement_balance": str(statement),
            "difference": str(difference),
            "adjust_balance": adjust_balance,
            "status": item.status,
            "unmatched_flow_ids": raw_ids,
        },
        reason=text_reason or None,
    )
    upsert_operation_operators(
        session,
        entity_type="reconciliation",
        entity_id=item.id,
        operation_key="CREATE",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=item.created_at,
    )


def create_reconciliation(
    session: Session,
    *,
    pool_id: int,
    reconciled_on: date,
    statement_balance: Any,
    actor: str,
    adjust_balance: bool = False,
    expected_system_balance: Decimal | None = None,
    unmatched_flow_ids: Iterable[int] | None = None,
    reason: str | None = None,
    note: str | None = None,
    form_extra: dict[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    proof_images: list[str] | None = None,
) -> Reconciliation:
    if user is not None and not user.can_see_pool(pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    pool = assert_pool_usable(session, pool_id)
    statement = non_negative_amount(statement_balance, field="statement_balance")
    # 同账户的对账检查与首次快照写入必须串行，校准时同时阻止并发新增流水。
    pool_name = session.scalar(
        select(Pool.name).where(Pool.id == pool.id).with_for_update(key_share=not adjust_balance)
    )
    duplicate = session.scalar(
        select(Reconciliation.id).where(
            Reconciliation.pool_id == pool.id,
            Reconciliation.reconciled_on == reconciled_on,
        )
    )
    if duplicate is not None:
        raise Validation("同一资金池在同一日期只能对账一次")

    raw_ids = _validate_unmatched_flow_ids(
        session, pool, reconciled_on, adjust_balance, unmatched_flow_ids,
    )
    system_balance, calibration_flow_ids = _system_balance_with_flow_ids(session, pool, reconciled_on)
    difference = to_money(statement - system_balance)
    if (adjust_balance or expected_system_balance is not None) and expected_system_balance != system_balance:
        raise Validation("系统余额已变化，请重新核对账面余额和差异原因", details={"field": "expected_system_balance"})
    if adjust_balance and not difference:
        raise Validation("余额一致，无需校准")
    text_reason = _text(
        reason,
        field="reason",
        message="存在差异时必须填写差异原因",
        required=difference != 0,
        type_message="存在差异时必须填写差异原因",
    )
    validate_payment_proof(session, "FUNDRECON", proof_images)
    item = Reconciliation(
        pool_id=pool.id,
        reconciled_on=reconciled_on,
        account_label=pool_name,
        system_balance=system_balance,
        statement_balance=statement,
        difference=difference,
        adjust_balance=adjust_balance,
        calibration_flow_ids=calibration_flow_ids,
        resolved_at=now_second() if adjust_balance else None,
        resolved_by=actor if adjust_balance else None,
        status=ReconciliationStatus.RESOLVED.value if difference == 0 or adjust_balance else ReconciliationStatus.OPEN.value,
        reason=text_reason or None,
        unmatched_flow_ids=raw_ids,
        note=note,
        form_extra=validate_form_extra(
            session, order_type_code="FUNDRECON", values=form_extra,
            context={"pool_id": pool_id, "reconciled_on": reconciled_on, "account_label": pool_name,
                     "statement_balance": statement_balance, "unmatched_flow_ids": raw_ids,
                     "reason": reason, "note": note, "operator_user_ids": operator_user_ids},
        ) or None,
        created_by=actor,
        updated_by=actor,
    )
    session.add(item)
    session.flush()
    _finalize_reconciliation(
        session, item, pool,
        system_balance=system_balance, statement=statement, difference=difference,
        raw_ids=raw_ids, text_reason=text_reason, proof_images=proof_images,
        user=user, actor=actor, reconciled_on=reconciled_on,
        adjust_balance=adjust_balance, operator_user_ids=operator_user_ids,
    )
    return item
