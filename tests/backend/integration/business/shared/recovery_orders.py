"""回收、售出流程共用的回收单创建。"""
from __future__ import annotations

from datetime import date
from uuid import uuid4


def post_recovery_order(seeded_client, headers, *, trade_date: date, game_account: str):
    """建一张 HS 回收单（携带账号快照），返回 (order_id, account_id)。"""
    resp = seeded_client.post(
        "/api/orders",
        json={"form_extra": {"business_responsible_ids": [1]},
            "order_type": "HS",
            "trade_date": trade_date.isoformat(),
            "account_snapshot": {
                "game_account": game_account,
                "game_type": "王者荣耀",
            },
        },
        headers={**headers, "Idempotency-Key": uuid4().hex},
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    return body["id"], body["account_id"]
