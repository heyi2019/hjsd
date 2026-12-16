"""导入更新时核对不可直接修改的账号主表字段。"""
from __future__ import annotations

from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order


def account_reference_mismatches(
    order: Order, account: Account | None, record: dict[str, str], game_labels: dict[str, str],
) -> list[str]:
    snapshot = order.account_snapshot or {}
    mismatches = []
    for column, key in (("游戏账号/产品", "game_account"), ("游戏/产品类型", "game_type")):
        value = record.get(column, "").strip()
        current = (getattr(account, key) if account is not None else snapshot.get(key)) or ""
        accepted = {current}
        if key == "game_type":
            if snapshot.get(key) == current:
                accepted.add(snapshot.get("game_type_label"))
            accepted.add(game_labels.get(current))
        if value and value not in accepted:
            mismatches.append(column)
    return mismatches
