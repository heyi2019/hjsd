"""合约提醒用的期次、收件人和同步操作。"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.business.orders.creation.create import create_order
from app.core.security import CurrentUser
from app.domain.notifications import Notification
from app.domain.trade_models.installment import Installment, InstallmentSchedule


TODAY = date(2026, 11, 22)


def _user(uid=1, *, role="OPERATOR"):
    return CurrentUser.build(id=uid, username=f"seeduser{uid}", roles=[role], owner_scope="SELF")


def _schedule(db, n, *, owner=1, due=TODAY - timedelta(days=1), received="0", waived="0", kind="STOCK_SALE", status="PENDING"):
    order = create_order(db, order_type="TH", trade_date=TODAY, form_extra={"business_responsible_ids": [owner]}, actor="pytest")
    contract = Installment(inst_no=f"INST-OVERDUE-{n}", order_id=order.id, contract_type=kind,
        principal=100, down_payment=0, periods=1, per_period=100, status=status,
        created_by="pytest", updated_by="pytest")
    db.add(contract)
    db.flush()
    schedule = InstallmentSchedule(installment_id=contract.id, period_no=1, due_on=due,
        due_amount=100, received_amount=Decimal(received), waived_amount=Decimal(waived))
    db.add(schedule)
    db.flush()
    return order, schedule


def _sync(db, user):
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user
    created, resolved, _ = sync_overdue_installment_notifications_for_user(db, user, as_of=TODAY)
    assert resolved == 0
    return created


def _notifications(db, user=1):
    return db.scalars(select(Notification).where(Notification.recipient_user_id == user,
        Notification.notification_type == "INSTALLMENT_OVERDUE")).all()
