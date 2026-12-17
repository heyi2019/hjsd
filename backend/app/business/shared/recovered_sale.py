"""回收账号出售关联：把新出售事实挂到最近一笔未转售的原分期。"""
from __future__ import annotations

from datetime import date
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.core.errors import Validation
from app.domain.enums import AuditAction, InstallmentDispositionAction
from app.domain.trade_models.installment import Installment, InstallmentDisposition
from app.domain.trade_models.order import Order

def link_recovered_sale(
    session: Session,
    order: Order,
    *,
    occurred_on: date,
    actor: str,
    note: str | None = None,
) -> InstallmentDisposition | None:
    """把回收账号的新出售事实关联到最近一笔未转售的原分期。"""
    if order.account_id is None:
        return None
    candidates = session.scalars(
        select(InstallmentDisposition)
        .join(Installment, Installment.id == InstallmentDisposition.installment_id)
        .where(
            InstallmentDisposition.related_order_id == order.id,
            InstallmentDisposition.action == InstallmentDispositionAction.RECOVER.value,
            Installment.order_id != order.id,
        )
        .order_by(InstallmentDisposition.occurred_on.desc(), InstallmentDisposition.id.desc())
    ).all()
    if not candidates:
        return None
    # 一次性取「已转售过」的合约集合，避免在 candidates 上逐条 EXISTS（N+1）。
    resold_installment_ids = set(
        session.scalars(
            select(InstallmentDisposition.installment_id).where(
                InstallmentDisposition.action == InstallmentDispositionAction.RESELL.value,
                InstallmentDisposition.installment_id.in_(
                    {candidate.installment_id for candidate in candidates}
                ),
            )
        ).all()
    )
    recovered = next(
        (
            candidate
            for candidate in candidates
            if candidate.installment_id not in resold_installment_ids
        ),
        None,
    )
    if recovered is None:
        return None
    if occurred_on < recovered.occurred_on:
        raise Validation("回收账号转售日不能早于回收日")
    disposition = InstallmentDisposition(
        installment_id=recovered.installment_id,
        account_id=order.account_id,
        action=InstallmentDispositionAction.RESELL.value,
        occurred_on=occurred_on,
        related_order_id=order.id,
        note=note or "",
        created_by=actor,
        updated_by=actor,
    )
    session.add(disposition)
    session.flush()
    installment = session.get(Installment, recovered.installment_id)
    record_audit(
        session,
        action=AuditAction.INSTALLMENT_RESELL,
        entity_type="installment",
        entity_id=installment.inst_no if installment is not None else str(recovered.installment_id),
        actor=actor,
        after={"account_id": order.account_id, "sale_order_id": order.id, "occurred_on": occurred_on.isoformat()},
        reason=disposition.note,
    )
    return disposition


def reconcile_resale(session: Session, order: Order, actor: str) -> None:
    """处置表只描述当前转售，历次转售及回库保留在动作审计中。"""
    from app.shared.orders.order_sale import latest_posted_sale
    from app.domain.trade_models.order import OrderEvent

    recovery = session.scalar(select(InstallmentDisposition).where(
        InstallmentDisposition.related_order_id == order.id, InstallmentDisposition.action == "RECOVER",
    ).with_for_update())
    if recovery is None:
        return
    resale = session.scalar(select(InstallmentDisposition).where(
        InstallmentDisposition.installment_id == recovery.installment_id,
        InstallmentDisposition.action == "RESELL",
    ).with_for_update())
    if order.status in {"INSTALLMENT", "COMPLETED"}:
        sold = session.scalar(select(latest_posted_sale(OrderEvent.occurred_on).scalar_subquery())
                              .select_from(Order).where(Order.id == order.id))
        if sold is None or sold < recovery.occurred_on:
            raise Validation("转售日期须存在且不能早于回收日")
        if resale is None:
            link_recovered_sale(session, order, occurred_on=sold, actor=actor)
        elif resale.occurred_on != sold:
            resale.occurred_on, resale.updated_by = sold, actor
        return
    if resale is None:
        return
    contract = session.get(Installment, recovery.installment_id)
    record_audit(session, action=AuditAction.INSTALLMENT_RESELL, entity_type="installment",
                 entity_id=contract.inst_no, actor=actor,
                 before={"sale_order_id": order.id, "occurred_on": resale.occurred_on.isoformat()},
                 after={"action": "RESALE_RETURN", "sale_order_id": order.id, "status": order.status})
    session.delete(resale)
    session.flush()
