"""分期服务测试共用的数据准备。"""
from datetime import date, timedelta
from decimal import Decimal

from app.domain.enums import InstallmentContractType, InstallmentStatus
from app.domain.trade_models.order import OrderEvent
from app.business.installments.creation import create as inst_create
from app.business.installments.dispositions import recovery as inst_recovery
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event


TODAY = date(2026, 10, 12)
FUTURE = date(2026, 11, 30)


def _account(
    seeded_db,
    game_account: str,
    *,
    business_mode="SELF",
    inventory_type="RECOVERY",
):
    from app.business.inventory.account_create import create_account

    return create_account(
        seeded_db,
        game_account=game_account,
        business_mode=business_mode,
        inventory_type=inventory_type,
        actor="pytest",
    )

def _order(seeded_db, *, order_type="TH", account_id=None, owner_id=None, trade_date=TODAY):
    return create_order(
        seeded_db,
        order_type=order_type,
        trade_date=trade_date,
        actor="pytest",
        account_id=account_id,
        form_extra={"business_responsible_ids": [owner_id or 1]},
    )

def _buy(seeded_db, order_id: int, amount="800"):
    post_event(
        seeded_db,
        order_id,
        pool_id=1, event_type="BUY",
        amount=Decimal(amount),
        occurred_on=TODAY,
        actor="pytest",
    )

def _contract(
    seeded_db,
    order_id: int,
    *,
    contract_type=InstallmentContractType.PICKUP_SALE.value,
    principal=None,
    down_payment="100",
    periods=2,
    per_period="300",
    first_due_on=TODAY,
    **kwargs,
):
    if principal is None:
        principal = str(Decimal(down_payment) + Decimal(per_period) * periods)
    return inst_create.create_installment(
        seeded_db,
        order_id=order_id,
        contract_type=contract_type,
        principal=Decimal(principal),
        down_payment=Decimal(down_payment),
        periods=periods,
        per_period=Decimal(per_period),
        first_due_on=first_due_on,
        actor="pytest",
        **kwargs,
    )

def _posted_event(seeded_db, order_id: int, *, event_type: str, amount: str, offset_event_id=None):
    event = OrderEvent(
        event_no=f"EVT-{order_id}-{event_type}-{amount}-{offset_event_id}",
        order_id=order_id,
        event_type=event_type,
        amount=Decimal(amount),
        occurred_on=TODAY,
        is_posted=True,
        offset_event_id=offset_event_id,
    )
    seeded_db.add(event)
    seeded_db.flush()
    return event

def _pickup_overdue(seeded_db, game_account: str, **kwargs):
    """DG 订单 + 逾期分期合约（订单创建时即关联库存账号）。"""
    kwargs.setdefault("first_due_on", TODAY - timedelta(days=1))
    account = _account(
        seeded_db,
        game_account,
        business_mode="DISTRIBUTION",
        inventory_type="PICKUP",
    )
    order = _order(seeded_db, order_type="TH", account_id=account.id)
    contract = _contract(seeded_db, order.id, **kwargs)
    contract.status = InstallmentStatus.OVERDUE.value
    seeded_db.flush()
    return order, contract

def _recovered(seeded_db, game_account: str):
    """返回 (order, contract)：已完成账号回收、合约 CLOSED。"""
    order, contract = _pickup_overdue(seeded_db, game_account)
    inst_recovery.recover_account(
        seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="回收", recovery_cost=0
    )
    seeded_db.refresh(order)
    seeded_db.refresh(contract)
    return order, contract

def _raw_sql(seeded_db, sql: str, params=()):
    """在当前事务中临时关闭外键触发器，构造异常数据后恢复。"""
    seeded_db.flush()
    connection = seeded_db.connection()
    connection.exec_driver_sql("SET LOCAL session_replication_role = 'replica'")
    try:
        connection.exec_driver_sql(sql, tuple(params))
    finally:
        connection.exec_driver_sql("SET LOCAL session_replication_role = 'origin'")
    seeded_db.expire_all()
