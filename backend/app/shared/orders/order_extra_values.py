"""订单列表与报表共用的扩展字段来源。"""
from __future__ import annotations

from typing import Any


def merged_order_extra_values(
    order_values: dict[str, Any] | None,
    account_values: dict[str, Any] | None,
    snapshot_values: object,
    label_snapshot: dict[str, Any] | None,
    *,
    has_account: bool,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """绑定库存时读当前值，未绑定时读账号快照；覆盖值不沿用订单旧名称。"""
    order_values = order_values or {}
    account_values = account_values if has_account else snapshot_values
    merged = {**order_values, **(account_values if isinstance(account_values, dict) else {})}
    labels = dict(label_snapshot or {})
    for key, value in order_values.items():
        if merged.get(key) != value:
            labels.pop(key, None)
    return merged, labels or None
