"""订单契约测试共用的数据准备。"""
from datetime import date
from uuid import uuid4

from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.core.security import CurrentUser

D = date(2026, 10, 4)


def _order(
    seeded_db,
    *,
    order_type="HS",
    account_id=None,
    owner_id=None,
    trade_date=D,
    form_extra=None,
):
    if order_type == "HS" and account_id is None:
        account_id = create_account(
            seeded_db,
            game_account=f"orders-contract-{uuid4().hex[:10]}",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        ).id
    return create_order(
        seeded_db, order_type=order_type, trade_date=trade_date, actor="pytest",
        account_id=account_id,
        form_extra={"business_responsible_ids": [owner_id or 1], **(form_extra or {})},
    )

def _scoped_user() -> CurrentUser:
    """非 admin、SELF 作用域用户（可见集只有自己）。"""
    return CurrentUser.build(
        id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
    )
