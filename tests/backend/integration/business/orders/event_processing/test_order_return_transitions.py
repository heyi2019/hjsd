"""STATE-01 取消与再售的跨入口约束，按真实请求边界检查回滚、库存、合约和损益。"""
from datetime import date, datetime
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.database import get_db
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import OrderEvent
from app.operations.reports.profit import order_profit_detail


@pytest.fixture
def submit(seeded_client, seeded_db, headers):
    def transaction():
        try:
            yield seeded_db
            seeded_db.commit()
        except Exception:
            seeded_db.rollback()
            raise

    seeded_client.app.dependency_overrides[get_db] = transaction

    def request(path, *, method="POST", **payload):
        return seeded_client.request(method, f"/api/{path}", json=payload,
                                     headers={**headers, "Idempotency-Key": uuid4().hex})

    return request


def _stock(db, kind="HS", *, repurchase=False, name="return-cycle"):
    order = create_order(db, order_type=kind, trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot={"game_account": name, "game_type": "王者荣耀"},
                         confirm_repurchase=repurchase)
    buy = None
    if kind != "DG":
        buy, _ = post_event(db, order.id, event_type="BUY", amount="100", pool_id=1,
                            occurred_on=date(2026, 11, 1), actor="pytest")
    db.commit()
    return order, buy


def _sell(db, order):
    sale, _ = post_event(db, order.id, event_type="SELL", amount="150", pool_id=1,
                         occurred_on=date(2026, 11, 2), actor="pytest")
    db.commit()
    return sale


def _installment(db, submit, order):
    response = submit("installments/stock-sale", order_id=order.id, principal="150", down_payment="50",
                      periods=1, per_period="100", first_due_on="2026-12-04", paid_on="2026-11-02", pool_id=1)
    assert response.status_code == 201, response.text
    return db.scalars(select(Installment).where(Installment.order_id == order.id)).one()


def _refund(submit, original, amount, *, finalize=False):
    return submit(f"orders/{original.order_id}/events", event_type="CANCEL", amount=str(amount),
                  occurred_on="2026-11-03", offset_event_id=original.id, reason="退回",
                  finalize_sale_cancel=finalize, **({"pool_id": 1} if amount else {}))


def _state(db, order):
    db.expire_all()
    account = db.get(Account, order.account_id)
    events = db.execute(select(OrderEvent.id, OrderEvent.amount).where(
        OrderEvent.order_id == order.id).order_by(OrderEvent.id)).all()
    flows = db.execute(select(Cashflow.id, Cashflow.amount).where(
        Cashflow.order_id == order.id).order_by(Cashflow.id)).all()
    return order.status, account.status, account.inventory_status, account.cost_amount, events, flows


@pytest.mark.parametrize("kind", ["HS", "TH", "DG"])
@pytest.mark.parametrize("amount", [0, 50, 150])
def test_return_rejects_repurchase_without_refund_or_duplicate_inventory(seeded_db, submit, kind, amount):
    """同游戏账号复购在库时，零退、部分退和全退均拒绝旧单回库，事件与资金流水保持原值。"""
    order, _ = _stock(seeded_db, kind)
    sale = _sell(seeded_db, order)
    new, _ = _stock(seeded_db, kind, repurchase=True)
    before = _state(seeded_db, order)
    response = _refund(submit, sale, amount, finalize=True)
    assert response.status_code == 422 and "已有未售出库存账号" in response.text
    assert _state(seeded_db, order) == before
    assert _state(seeded_db, new)[:3] == ("ACTIVE", "WAITING", "IN_STOCK")


@pytest.mark.parametrize("original_type", ["SELL", "BUY"])
def test_edit_refund_cannot_restore_stock_after_repurchase(seeded_db, submit, original_type):
    """更正退款若会重复入库，必须回滚金额、事件和库存状态。"""
    order, buy = _stock(seeded_db)
    sale = original_type == "SELL"
    response = _refund(submit, _sell(seeded_db, order) if sale else buy, 50 if sale else 100)
    assert response.status_code == 201, response.text
    _stock(seeded_db, repurchase=sale)
    before = _state(seeded_db, order)
    flow = seeded_db.scalars(select(Cashflow).where(
        Cashflow.order_id == order.id, Cashflow.category == "CANCEL")).one()
    expected = {"amount": str(flow.amount), "pool_id": flow.pool_id, "note": flow.note or "",
                "occurred_at": business_timestamp(flow.occurred_on, flow.created_at).isoformat(),
                "operator_user_ids": flow.operator_user_ids or []}
    response = submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[], cashflows=[
        {"flow_no": flow.flow_no, "expected": expected, "amount": "150" if sale else "50"}])
    assert response.status_code == 422 and "已有未售出库存账号" in response.text
    assert _state(seeded_db, order) == before


@pytest.mark.parametrize("mode", ["cash", "installment"])
def test_legacy_duplicate_stock_cannot_be_sold(seeded_db, submit, mode):
    """已有重复库存时，全款和分期售出均不得新增收入或合约。"""
    order, _ = _stock(seeded_db)
    duplicate, _ = _stock(seeded_db, name="legacy-duplicate")
    seeded_db.get(Account, duplicate.account_id).game_account = "return-cycle"
    seeded_db.commit()
    before = _state(seeded_db, order)
    if mode == "cash":
        response = submit(f"orders/{order.id}/stock-sale", amount="150", pool_id=1, occurred_on="2026-11-02")
    else:
        response = submit("installments/stock-sale", order_id=order.id, principal="150", down_payment="50",
                          periods=1, per_period="100", first_due_on="2026-12-04", paid_on="2026-11-02", pool_id=1)
    assert response.status_code == 422 and "已有未售出库存账号" in response.text
    assert _state(seeded_db, order) == before
    assert seeded_db.scalar(select(Installment.id).where(Installment.order_id == order.id)) is None


@pytest.mark.parametrize("action", ["buy", "partial", "full", "sold"])
def test_generic_purchase_events_cannot_undo_sale_or_installment(seeded_db, submit, action):
    """已售出不可直接退买入款，分期中禁止追加买入或退买入款，仍可正常收齐余款。"""
    order, buy = _stock(seeded_db)
    if action == "sold":
        _sell(seeded_db, order)
    else:
        contract = _installment(seeded_db, submit, order)
    before = _state(seeded_db, order)
    if action == "buy":
        response = submit(f"orders/{order.id}/events", event_type="BUY", amount="5", pool_id=1, occurred_on="2026-11-03")
    else:
        response = _refund(submit, buy, 50 if action == "partial" else 100)
    assert response.status_code == 422, response.text
    assert _state(seeded_db, order) == before
    if action != "sold":
        assert contract.paid_amount == 50
        paid = submit(f"installments/{contract.id}/payments", period_no=1, amount="100", paid_on="2026-11-04", pool_id=1)
        assert paid.status_code == 200, paid.text
        assert contract.status == "SETTLED"


@pytest.mark.parametrize("order_status,account_status", [
    ("CANCELLED", "VOID"), ("ACTIVE", "SOLD"), ("INSTALLMENT", "WAITING"),
])
def test_payment_rejects_inconsistent_installment_order(seeded_db, submit, order_status, account_status):
    """分期合约与订单或库存状态不匹配时，拒绝收款且不改变合约余额。"""
    order, _ = _stock(seeded_db)
    contract = _installment(seeded_db, submit, order)
    order.status = order_status
    seeded_db.get(Account, order.account_id).status = account_status
    seeded_db.commit()
    before = _state(seeded_db, order)
    status = contract.status
    response = submit(f"installments/{contract.id}/payments", period_no=1, amount="100", paid_on="2026-11-04", pool_id=1)
    assert response.status_code == 409, response.text
    assert _state(seeded_db, order) == before
    assert (contract.status, contract.paid_amount) == (status, Decimal("50"))


@pytest.mark.parametrize("mode", [0, 50, 150, "installment", "reopen"])
def test_delivery_requires_new_sale_after_return(seeded_db, submit, mode):
    """退货回库、分期终止或重开买入后禁止交付旧售出且不确认利润，再售后只可交付一次。"""
    order, _ = _stock(seeded_db)
    if mode == "installment":
        contract = _installment(seeded_db, submit, order)
        cancelled = submit(f"installments/{contract.id}/cancel", cancelled_on="2026-11-03", refund_amount="50",
                           refund_pool_id=1, reason="终止分期")
        assert cancelled.status_code == 200, cancelled.text
    else:
        sale = _sell(seeded_db, order)
        if mode == "reopen":
            result = submit(f"orders/{order.id}/events", event_type="BUY", amount="100", pool_id=1, occurred_on="2026-11-03")
        else:
            result = _refund(submit, sale, mode, finalize=True)
        assert result.status_code == 201, result.text

    def deliver():
        return submit(f"orders/{order.id}/events", event_type="DELIVER", delivery_direction="SELL",
                      occurred_on="2026-11-05", note="换绑交付")

    before = _state(seeded_db, order)
    assert deliver().status_code == 422
    assert _state(seeded_db, order) == before
    assert not [row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]
    resale = submit(f"orders/{order.id}/stock-sale", amount="180", pool_id=1, occurred_on="2026-11-04")
    assert resale.status_code == 201, resale.text
    assert deliver().status_code == 201
    assert deliver().status_code == 422


@pytest.mark.parametrize("kind", ["HS", "TH", "DG"])
@pytest.mark.parametrize("initial", [0, 50])
def test_final_supplement_refund_posts_money_once_without_second_return(seeded_db, submit, kind, initial):
    """已回库的售出可补退至实收上限，库存不变，超额退款不产生流水。"""
    order, _ = _stock(seeded_db, kind)
    sale = _sell(seeded_db, order)
    assert _refund(submit, sale, initial, finalize=True).status_code == 201
    before = _state(seeded_db, order)
    response = _refund(submit, sale, 150 - initial)
    assert response.status_code == 201, response.text
    after = _state(seeded_db, order)
    assert after[:4] == before[:4] and after[:3] == ("ACTIVE", "WAITING", "IN_STOCK")
    assert len(after[-1]) == len(before[-1]) + 1
    assert after[-1][-1][1] == 150 - initial
    assert _refund(submit, sale, 1).status_code == 422
    assert _state(seeded_db, order) == after
    assert not [row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]


@pytest.mark.parametrize("kind", ["HS", "TH"])
@pytest.mark.parametrize("amount", [0, 50])
def test_inventory_cancel_cannot_predate_current_purchase(seeded_db, submit, kind, amount):
    """取消入库不得早于买入日，零退款与正额退款均按实际退出日期确认订单利润。"""
    order, buy = _stock(seeded_db, kind)
    before = _state(seeded_db, order)
    payload = {"reason": "取消入库", "amount": str(amount)}
    if amount:
        payload.update(offset_event_id=buy.id, pool_id=1)
    response = submit(f"orders/{order.id}/inventory-offsale", occurred_on="2026-10-28",
                      unlisted_at="2026-10-28T12:00", **payload)
    assert response.status_code == 422, response.text
    assert _state(seeded_db, order) == before
    assert not (order.form_extra or {}).get("platform_unlisted_at")
    assert not [row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]
    valid = submit(f"orders/{order.id}/inventory-offsale", occurred_on="2026-11-01",
                   unlisted_at="2026-11-01T12:00", **payload)
    assert valid.status_code == 200, valid.text
    assert _state(seeded_db, order)[:3] == ("CANCELLED", "VOID", "OUT_OF_STOCK")
    profit = [row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]
    assert [(row["sale_date"], row["net_profit"]) for row in profit] == [("2026-11-01", Decimal(amount - 100))]


@pytest.mark.parametrize("source", ["reopen", "explicit", "no_purchase"])
def test_zero_refund_respects_latest_inventory_entry(seeded_db, submit, source):
    """取消入库须核对重开买入、历史明示入库时间及无买入流水的订单业务日，禁止跨期确认亏损。"""
    if source == "no_purchase":
        order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 11, 5), actor="pytest",
                             account_snapshot={"game_account": "no-purchase"})
    else:
        order, _ = _stock(seeded_db)
        if source == "reopen":
            _sell(seeded_db, order)
            post_event(seeded_db, order.id, event_type="BUY", amount="110", pool_id=1,
                       occurred_on=date(2026, 11, 5), actor="pytest")
        else:
            seeded_db.get(Account, order.account_id).inventory_entry_at = datetime(2026, 11, 5, 9)
    seeded_db.commit()
    before = _state(seeded_db, order)
    response = submit(f"orders/{order.id}/inventory-offsale", reason="取消入库", amount="0",
                      occurred_on="2026-11-04", unlisted_at="2026-11-04T12:00")
    assert response.status_code == 422, response.text
    assert _state(seeded_db, order) == before
