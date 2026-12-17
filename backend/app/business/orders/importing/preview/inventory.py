"""订单导入预检中的库存重复校验。"""
from __future__ import annotations

from collections import Counter
from collections.abc import Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.trade_models.account import Account

from app.business.inventory.identity import overlaps_game
from app.business.orders.importing.parsing.ledger_finance import historical_finance


def validate_inventory_duplicates(
    session: Session,
    results: list[dict],
    records: list[dict],
    resolve_reference: Callable[[str, str | None], tuple[str, str | None]],
) -> None:
    """检查本批次及已有库存中的重复在库账号。"""
    unsold: dict[str, list[tuple[dict, str | None]]] = {}
    for result, record in zip(results, records, strict=True):
        identifier = record.get("游戏账号/产品", "").strip()
        if result["action"] not in {"create", "inventory"} or not identifier:
            continue
        finance = historical_finance(record, result["order_no"][:2])
        if finance is not None and finance.sale_amount is not None:
            continue
        game_name = record.get("游戏/产品类型", "").strip()
        try:
            game_value = resolve_reference(game_name, None)[0] if game_name else None
        except Validation:
            continue
        unsold.setdefault(identifier, []).append((result, game_value or None))
    waiting_by_identifier: dict[str, list[Account]] = {}
    if unsold:
        for account in session.scalars(select(Account).where(
            Account.game_account.in_(unsold), Account.status == "WAITING",
        ).execution_options(populate_existing=True)).all():
            waiting_by_identifier.setdefault(account.game_account, []).append(account)
    for identifier, candidates in unsold.items():
        by_game = Counter(game for _result, game in candidates)
        missing_game = by_game.get(None, 0)
        for result, game in candidates:
            duplicated_file = (len(candidates) > 1 if game is None else by_game[game] > 1 or missing_game > 0)
            duplicated_stock = any(overlaps_game(game, account.game_type) for account in waiting_by_identifier.get(identifier, []))
            if duplicated_file or duplicated_stock:
                result["errors"].append("游戏账号已在库或在文件中重复在库")
                result["action"] = "error"
