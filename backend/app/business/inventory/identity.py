"""按游戏账号串行检查在库身份，编辑及回库排除本库存。"""
from __future__ import annotations

from hashlib import sha256

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import ErrorCode, Validation
from app.domain.enums import AccountStatus
from app.domain.trade_models.account import Account


def lock_inventory_account(session: Session, game_account: str) -> None:
    """串行化同一账号的库存创建，事务结束后自动释放。"""
    lock_key = int.from_bytes(sha256(f"order-inventory:{game_account.strip()}".encode()).digest()[:8], "big", signed=True)
    session.execute(select(func.pg_advisory_xact_lock(lock_key)))


def overlaps_game(left: str | None, right: str | None) -> bool:
    a, b = (left or "").strip(), (right or "").strip()
    return not a or not b or a == b


def check_inventory_identity(
    session: Session, game_account: str | None, game_type: str | None, *, exclude_id: int | None = None,
) -> list[Account]:
    """返回仅已售历史供建单确认。空账号不作为同一个账号判重。"""
    identifier = (game_account or "").strip()
    if not identifier:
        return []
    lock_inventory_account(session, identifier)
    stmt = select(Account).where(Account.game_account == identifier, Account.status != AccountStatus.VOID.value)
    if exclude_id is not None:
        stmt = stmt.where(Account.id != exclude_id)
    rows = [row for row in session.scalars(stmt.execution_options(populate_existing=True)) if overlaps_game(row.game_type, game_type)]
    unsold = [row for row in rows if row.status != AccountStatus.SOLD.value]
    if unsold:
        raise Validation(
            f"已有未售出库存账号「{identifier}」，请核对原库存记录",
            code=ErrorCode.INVENTORY_ACCOUNT_IN_STOCK,
            details={"field": "game_account", "game_account": identifier, "game_type": game_type,
                     "account_ids": [row.id for row in unsold], "stock_nos": [row.stock_no for row in unsold]},
        )
    return rows


def check_inventory_return(session: Session, account: Account) -> None:
    check_inventory_identity(session, account.game_account, account.game_type, exclude_id=account.id)
