"""CALC-01 订单事件的「仍可冲销余额」契约（ORD-01 订单详情 / 事件提交）。

订单页 `useOrdersPageController.reversibleEvents` 原先自己遍历同订单的 CANCEL 事件
做 `amount − Σcancel`，与库存页、以及 `post_event` 的冲销校验是三套实现：
「是否只算 is_posted」、分次冲销是否累加、夹底与否都可能各自漂移。
改由后端在 `EventOut.cancellable_amount` 下发后，这里守住：

1. 首发布事件的可冲销余额 = 事件金额；
2. 分次冲销累加扣减，夹底 0；
3. CANCEL 事件自身恒为 0.00（不能被二次冲销）；
4. 提交事件的响应也带同一口径的值（前端拿到就能直接回填默认冲销金额）。
"""
from __future__ import annotations

from uuid import uuid4

from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.domain.foundation import Pool
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

TODAY = date(2026, 10, 4)


def _order_with_buy(seeded_db, *, amount: str):
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None
    order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=TODAY,
        actor="pytest",
        # HS 买入必须能定位到游戏账号：快照带 game_account 才会自动建库存账号。
        account_snapshot={"game_account": f"evt-{amount}"},
    )
    buy, _flow = post_event(
        seeded_db,
        order.id,
        event_type="BUY",
        amount=Decimal(amount),
        occurred_on=TODAY,
        actor="pytest",
        pool_id=pool.id,
    )
    return order, buy


def _cancel(seeded_db, order, *, offset_event_id: int, amount: str):
    event, _flow = post_event(
        seeded_db,
        order.id,
        event_type="CANCEL",
        amount=Decimal(amount),
        occurred_on=TODAY,
        actor="pytest",
        offset_event_id=offset_event_id,
        reason="测试冲销",
    )
    return event


def _detail_events(seeded_client, headers, order_id: int) -> list[dict]:
    response = seeded_client.get(f"/api/orders/{order_id}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["events"]


def _by_id(rows: list[dict], event_id: int) -> dict:
    for row in rows:
        if row["id"] == event_id:
            return row
    raise AssertionError(f"事件 {event_id} 不在订单详情里")


def test_cancellable_amount_accumulates_across_partial_cancels(seeded_client, seeded_db, headers):
    order, buy = _order_with_buy(seeded_db, amount="500")
    refunds = []

    def check_balance(expected):
        rows = _detail_events(seeded_client, headers, order.id)
        original = _by_id(rows, buy.id)
        assert Decimal(original["amount"]) == Decimal("500.00")
        assert Decimal(original["cancellable_amount"]) == Decimal(expected)
        for refund in refunds:
            row = _by_id(rows, refund.id)
            assert row["event_type"] == "CANCEL"
            assert Decimal(row["cancellable_amount"]) == 0

    check_balance("500")
    for amount, remaining in [("200", "300"), ("150", "150")]:
        refunds.append(_cancel(seeded_db, order, offset_event_id=buy.id, amount=amount))
        check_balance(remaining)


def test_full_refund_exhausts_balance_in_response_and_detail(seeded_client, seeded_db, headers):
    """提交事件的响应体也带该字段：前端弹窗要用它回填「默认冲销金额」。"""
    order, buy = _order_with_buy(seeded_db, amount="300")

    response = seeded_client.post(
        f"/api/orders/{order.id}/events",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={
            "event_type": "CANCEL",
            "amount": "300.00",
            "occurred_on": TODAY.isoformat(),
            "offset_event_id": buy.id,
            "reason": "接口冲销",
        },
    )

    assert response.status_code in (200, 201), response.text
    assert Decimal(response.json()["event"]["cancellable_amount"]) == Decimal("0.00"), (
        "CANCEL 自身不可再冲销"
    )
    rows = _detail_events(seeded_client, headers, order.id)
    for event_id in (buy.id, response.json()["event"]["id"]):
        assert Decimal(_by_id(rows, event_id)["cancellable_amount"]) == 0


def test_previous_purchase_cannot_cancel_reopened_stock(seeded_client, seeded_db, headers):
    """重新入库后，即使本次零成本，旧买入也不可再次抵退或作废新库存。"""
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import OrderEvent

    order, old = _order_with_buy(seeded_db, amount="100")
    post_event(seeded_db, order.id, event_type="SELL", amount="150", occurred_on=TODAY, actor="pytest", pool_id=old.pool_id)
    new, _ = post_event(seeded_db, order.id, event_type="BUY", amount="0", occurred_on=TODAY, actor="pytest", pool_id=old.pool_id)
    seeded_db.commit()
    path = f"/api/orders/{order.id}"
    for endpoint, fields in (("events", {"event_type": "CANCEL"}), ("inventory-offsale", {"unlisted_at": f"{TODAY}T11:00"})):
        for amount in ("1", "100"):
            result = seeded_client.post(f"{path}/{endpoint}", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
                **fields, "offset_event_id": old.id, "amount": amount, "occurred_on": TODAY.isoformat(),
                "reason": "历史买入", "pool_id": old.pool_id,
            })
            assert result.status_code == 422 and "本次入库" in result.text, result.text
    seeded_db.expire_all()
    account = seeded_db.get(Account, order.account_id)
    assert (order.status, account.status, account.inventory_status) == ("ACTIVE", "WAITING", "IN_STOCK")
    assert not seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "CANCEL"))
    assert not seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order.id, Cashflow.category == "CANCEL"))
    for events in (_detail_events(seeded_client, headers, order.id),
                   seeded_client.get(path + "/execution-detail", headers=headers).json()["orders"][0]["events"]):
        assert all(Decimal(_by_id(events, event.id)["cancellable_amount"]) == 0 for event in (old, new))


def test_inventory_refund_uses_own_permission_and_posts_once(seeded_db, seeded_client, headers):
    """取消入库可独立授权，正额退回只入账一次，普通退款及撤权后的请求仍受限。"""
    from app.core.security import CurrentUser
    from app.domain.trade_models.cashflow import Cashflow
    from app.settings.auth.session import get_current_user

    order, buy = _order_with_buy(seeded_db, amount="300")
    seeded_db.commit()
    path = f"/api/orders/{order.id}"
    grants = {"inventory.read", "order.read", "order.event.post", "inventory.cancel"}

    def current():
        return CurrentUser.build(id=1, username="operator", roles=[], owner_scope="ALL",
                                 custom_permissions=frozenset(grants), pool_ids=frozenset({buy.pool_id}))

    seeded_client.app.dependency_overrides[get_current_user] = current
    options = seeded_client.get("/api/pools", headers=headers)
    assert options.status_code == 200, options.text
    assert [(item["id"], item["status"], item["note"]) for item in options.json()] == [(buy.pool_id, "ACTIVE", None)]
    assert seeded_client.get("/api/pools/balances", headers=headers).status_code == 403
    assert seeded_client.post("/api/pools", headers=headers, json={"name": "无权创建"}).status_code == 403
    body = {"amount": "50", "pool_id": buy.pool_id, "occurred_on": TODAY.isoformat(),
            "offset_event_id": buy.id, "reason": "部分退回取消入库"}
    result = seeded_client.post(path + "/events", headers={**headers, "Idempotency-Key": uuid4().hex},
                                json={**body, "event_type": "CANCEL"})
    assert result.status_code == 403
    key = uuid4().hex

    def cancel():
        return seeded_client.post(path + "/inventory-offsale", headers={**headers, "Idempotency-Key": key},
                                  json={**body, "unlisted_at": f"{TODAY}T09:00"})

    grants.remove("order.event.post")
    assert seeded_client.get("/api/pools", headers=headers).status_code == 403
    assert cancel().status_code == 403
    grants.add("order.event.post")
    assert cancel().status_code == 200
    seeded_db.commit()
    assert cancel().status_code == 200
    grants.remove("inventory.cancel")
    assert seeded_client.get("/api/pools", headers=headers).status_code == 403
    assert cancel().status_code == 403
    grants.add("order.cancel")
    assert seeded_client.get("/api/pools", headers=headers).status_code == 200
    assert cancel().status_code == 403
    seeded_db.expire_all()
    assert order.status == "CANCELLED"
    assert seeded_db.execute(select(Cashflow.direction, Cashflow.amount).where(
        Cashflow.order_id == order.id, Cashflow.category == "CANCEL")).all() == [("IN", Decimal("50"))]
