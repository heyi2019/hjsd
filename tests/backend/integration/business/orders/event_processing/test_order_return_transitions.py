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
    order = create_order(db, form_extra={"business_responsible_ids": [1]}, order_type=kind, trade_date=date(2026, 11, 1), actor="pytest",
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
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 11, 5), actor="pytest",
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


@pytest.mark.parametrize("kind,source,action", [
    ("HS", "entry", "sale"), ("TH", "entry", "event"), ("DG", "entry", "sale"), ("DG", "entry", "exit"),
    ("HS", "explicit", "sale"), ("HS", "reopen", "sale"),
    ("HS", "refund", "sale"), ("TH", "refund", "exit"), ("DG", "refund", "exit"),
    ("HS", "refund", "cancel"), ("HS", "termination", "sale"), ("HS", "termination", "exit"),
    ("HS", "termination", "cancel"),
])
def test_inventory_exit_obeys_business_day(seeded_db, submit, kind, source, action):
    """全款售出、取消买入和代挂系统下架均按入库、退回与分期终止的业务日校验，可同日办理。"""
    order, buy = _stock(seeded_db, kind)
    path = f"orders/{order.id}"
    if source == "explicit":
        seeded_db.get(Account, order.account_id).inventory_entry_at = datetime(2026, 11, 3, 16)
        seeded_db.commit()
    elif source == "reopen":
        _sell(seeded_db, order)
        assert submit(path + "/events", event_type="BUY", amount="120", pool_id=1,
                      occurred_on="2026-11-03").status_code == 201
    elif source == "refund":
        assert _refund(submit, _sell(seeded_db, order), 0, finalize=True).status_code == 201
    elif source == "termination":
        contract = _installment(seeded_db, submit, order)
        cancelled = submit(f"installments/{contract.id}/cancel", cancelled_on="2026-11-03",
                           refund_amount="0", reason="终止分期")
        assert cancelled.status_code == 200, cancelled.text

    def perform(day):
        if action == "exit":
            return submit(path + "/inventory-offsale", occurred_on=day, unlisted_at=f"{day}T12:00",
                          reason="退出库存", **({} if kind == "DG" else {"amount": "0"}))
        if action == "cancel":
            return submit(path + "/events", event_type="CANCEL", amount="100", occurred_on=day, pool_id=1,
                          offset_event_id=buy.id, reason="退买入款")
        if action == "event":
            return submit(path + "/events", event_type="SELL", amount="180", pool_id=1, occurred_on=day)
        return submit(path + "/stock-sale", amount="180", pool_id=1, occurred_on=day)

    early, valid = ("2026-10-31", "2026-11-01") if source == "entry" else ("2026-11-02", "2026-11-03")
    before = _state(seeded_db, order)
    result = perform(early)
    assert result.status_code == 422 and "早于" in result.text, result.text
    assert _state(seeded_db, order) == before
    assert not [row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]
    result = perform(valid)
    assert result.status_code == (200 if action == "exit" else 201), result.text
    assert _state(seeded_db, order)[2] == "OUT_OF_STOCK"


@pytest.mark.parametrize("source", ["sale", "purchase", "refund", "system", "exit", "termination"])
def test_edited_exit_obeys_business_day(seeded_db, submit, source):
    """更正日期不得让全款售出或系统出库早于入库、退款回库或合约终止，失败时事件和流水一起回滚。"""
    from integration.shared.execution_snapshot import event_original

    order, buy = _stock(seeded_db, "DG" if source == "system" else "HS")
    path = f"orders/{order.id}"
    if source == "termination":
        contract = _installment(seeded_db, submit, order)
        assert submit(f"installments/{contract.id}/cancel", cancelled_on="2026-11-03",
                      refund_amount="0", reason="终止分期").status_code == 200
    else:
        sale = _sell(seeded_db, order)
        if source in {"refund", "system", "exit"}:
            assert _refund(submit, sale, 150).status_code == 201
    if source in {"refund", "termination"}:
        result = submit(path + "/stock-sale", amount="180", pool_id=1, occurred_on="2026-11-05")
        assert result.status_code == 201, result.text
        sale = seeded_db.get(OrderEvent, result.json()["event"]["id"])
    if source in {"system", "exit"}:
        result = submit(path + "/inventory-offsale", occurred_on="2026-11-05", unlisted_at="2026-11-05T12:00",
                        reason="退出库存", **({} if source == "system" else {"amount": "0"}))
        assert result.status_code == 200, result.text
    if source in {"refund", "exit"}:
        target = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id,
                                                          OrderEvent.event_type == "CANCEL"))
    elif source == "system":
        target = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id,
                                                          OrderEvent.event_type == "OPERATE"))
    else:
        target = buy if source == "purchase" else sale
    when = {"sale": "2026-10-31", "system": "2026-11-02", "termination": "2026-11-02"}.get(source, "2026-11-06")
    before = target.occurred_on, (order.form_extra or {}).get("platform_unlisted_at")
    if source == "system":
        result = submit(path + "/execution-edit", method="PATCH", events=[{
            "id": target.id, "expected_amount": "0", "amount": "0", "occurred_at": f"{when}T08:00:00",
            "expected": event_original(seeded_db, target.id, "occurred_at"),
        }])
    else:
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == target.event_no))
        expected = {"amount": str(flow.amount), "pool_id": flow.pool_id, "note": flow.note or "",
                    "occurred_at": business_timestamp(flow.occurred_on, flow.created_at).isoformat(),
                    "operator_user_ids": flow.operator_user_ids or []}
        result = submit(path + "/execution-edit", method="PATCH", events=[], cashflows=[{
            "flow_no": flow.flow_no, "expected": expected, "occurred_at": f"{when}T08:00:00",
        }])
    assert result.status_code == 422 and "早于" in result.text, result.text
    seeded_db.expire_all()
    assert (target.occurred_on, (order.form_extra or {}).get("platform_unlisted_at")) == before
    if source != "system":
        assert flow.occurred_on == before[0]


@pytest.mark.parametrize("action", ["sale", "exit"])
def test_supplementary_refund_does_not_move_stock_return_day(seeded_db, submit, action):
    """零退款回库后补退余款仅影响资金，回库当日仍能办理全款再售和取消入库。"""
    order, _ = _stock(seeded_db)
    sale = _sell(seeded_db, order)
    assert _refund(submit, sale, 0, finalize=True).status_code == 201
    path = f"orders/{order.id}"
    extra = submit(path + "/events", event_type="CANCEL", amount="150", occurred_on="2026-12-06",
                   offset_event_id=sale.id, pool_id=1, reason="历史补退")
    assert extra.status_code == 201, extra.text
    if action == "sale":
        result = submit(path + "/stock-sale", amount="180", pool_id=1, occurred_on="2026-11-03")
        assert result.status_code == 201, result.text
    else:
        result = submit(path + "/inventory-offsale", amount="0", reason="取消入库", occurred_on="2026-11-03",
                        unlisted_at="2026-11-03T12:00")
        assert result.status_code == 200, result.text
    assert _state(seeded_db, order)[2] == "OUT_OF_STOCK"


@pytest.mark.parametrize(("initial", "corrected"), [(50, 100), (100, 50)])
def test_correct_purchase_refund_after_return_updates_stock_and_profit(seeded_db, submit, initial, corrected):
    """售出已回库时，本轮买入的部分退款和全退相互更正，库存、利润和分润须联动。"""
    from app.shared.orders.profit_allocation import order_allocation_block_reason

    order, buy = _stock(seeded_db)
    assert _refund(submit, _sell(seeded_db, order), 110, finalize=True).status_code == 201
    assert _refund(submit, buy, initial).status_code == 201
    flow = seeded_db.scalars(select(Cashflow).where(
        Cashflow.order_id == order.id, Cashflow.category == "CANCEL", Cashflow.direction == "IN")).one()
    result = submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[], cashflows=[
        {"flow_no": flow.flow_no, "amount": str(corrected), "expected": {"amount": str(initial)}}])
    assert result.status_code == 200, result.text
    status, stock, inventory, cost, events, flows = _state(seeded_db, order)
    assert events[-1][1] == flows[-1][1] == corrected
    profit = [(row["sale_date"], row["net_profit"]) for row in order_profit_detail(seeded_db)["items"]
              if row["order_id"] == order.id]
    if corrected == 100:
        assert (status, stock, inventory, cost) == ("CANCELLED", "VOID", "OUT_OF_STOCK", 0)
        assert profit == [("2026-11-03", 40)]
        assert order_allocation_block_reason(seeded_db, order) is None
    else:
        assert (status, stock, inventory, cost) == ("ACTIVE", "WAITING", "IN_STOCK", 50)
        assert not profit
        assert order_allocation_block_reason(seeded_db, order) is not None


@pytest.mark.parametrize("repurchased", [False, True])
def test_correct_purchase_refund_cannot_cancel_later_sale_or_repurchase(seeded_db, submit, repurchased):
    """已售或重开的旧买入只能更正历史收支与成本，不能撤销后续交易。"""
    order, buy = _stock(seeded_db)
    assert _refund(submit, buy, 50).status_code == 201
    refund = seeded_db.scalars(select(Cashflow).where(
        Cashflow.order_id == order.id, Cashflow.category == "CANCEL")).one()
    post_event(seeded_db, order.id, event_type="SELL", amount="150", pool_id=1,
               occurred_on=date(2026, 11, 4), actor="pytest")
    if repurchased:
        post_event(seeded_db, order.id, event_type="BUY", amount="120", pool_id=1,
                   occurred_on=date(2026, 11, 5), actor="pytest")
    seeded_db.commit()
    before = _state(seeded_db, order)
    result = submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[], cashflows=[
        {"flow_no": refund.flow_no, "amount": "100", "expected": {"amount": "50"}}])
    assert result.status_code == 200, result.text
    after = _state(seeded_db, order)
    assert after[:3] == before[:3]
    assert after[3] == (120 if repurchased else 0)
    assert refund.amount == 100


def test_correct_purchase_and_refund_uses_final_net_cost(seeded_db, submit):
    """一并调低买入和退款金额时，以整单保存后的成本校验，超退仍须原子回滚。"""
    order, buy = _stock(seeded_db)
    assert _refund(submit, buy, 80).status_code == 201
    purchase, refund = seeded_db.scalars(select(Cashflow).where(
        Cashflow.order_id == order.id).order_by(Cashflow.id)).all()

    def edit(returned):
        return submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[], cashflows=[
            {"flow_no": purchase.flow_no, "amount": "70", "expected": {"amount": "100"}},
            {"flow_no": refund.flow_no, "amount": returned, "expected": {"amount": "80"}},
        ])

    before = _state(seeded_db, order)
    assert edit("71").status_code == 422
    assert _state(seeded_db, order) == before
    accepted = edit("40")
    assert accepted.status_code == 200, accepted.text
    after = _state(seeded_db, order)
    assert after[:4] == ("ACTIVE", "WAITING", "IN_STOCK", 30)
    assert [amount for _, amount in after[4]] == [70, 40]
    assert [amount for _, amount in after[5]] == [70, 40]


@pytest.mark.parametrize("settled", [False, True])
def test_prior_full_sale_refund_does_not_touch_resale_installment(seeded_db, submit, settled):
    """分期再售后补退上次全款，只支出原交易余款，不能退当前分期或影响本次合约实收。"""
    order, _ = _stock(seeded_db)
    sale = _sell(seeded_db, order)
    assert _refund(submit, sale, 110, finalize=True).status_code == 201
    result = submit("installments/stock-sale", order_id=order.id, principal="150", down_payment="50",
                    periods=1, per_period="100", first_due_on="2026-12-04", paid_on="2026-11-05", pool_id=1)
    assert result.status_code == 201, result.text
    contract = seeded_db.get(Installment, result.json()["id"])
    if settled:
        payment = submit(f"installments/{contract.id}/payments", period_no=1, amount="100", paid_on="2026-11-06", pool_id=1)
        assert payment.status_code == 200, payment.text
    detail = submit(f"orders/{order.id}", method="GET")
    assert detail.status_code == 200, detail.text
    sales = {row["id"]: Decimal(row["cancellable_amount"]) for row in detail.json()["events"] if row["event_type"] == "SELL"}
    current = max(sales)
    assert sales == {sale.id: 40, current: 0}

    def supplement(original, amount):
        return submit(f"orders/{order.id}/events", event_type="CANCEL", amount=str(amount),
                      occurred_on="2026-11-07", offset_event_id=original, pool_id=1, reason="补退第一单")

    before = _state(seeded_db, order)
    assert supplement(current, 1).status_code == 422
    assert supplement(sale.id, 41).status_code == 422
    assert _state(seeded_db, order) == before
    accepted = supplement(sale.id, 40)
    assert accepted.status_code == 201, accepted.text
    after = _state(seeded_db, order)
    assert after[:4] == before[:4]
    assert len(after[-1]) == len(before[-1]) + 1
    refund = seeded_db.get(Cashflow, after[-1][-1][0])
    assert (refund.direction, refund.amount, refund.category) == ("OUT", 40, "CANCEL")
    assert contract.paid_amount == (150 if settled else 50)
    assert supplement(sale.id, 1).status_code == 422
    assert _state(seeded_db, order) == after
    profit = [row["net_profit"] for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]
    assert profit == ([50] if settled else [])


def test_zero_sale_return_must_follow_sale(seeded_db, submit):
    """零退款也要约束退货时间，不能借修改事件提前再售。"""
    from integration.shared.execution_snapshot import event_original

    order, _ = _stock(seeded_db)
    sale = _sell(seeded_db, order)
    target = _refund(submit, sale, 0, finalize=True).json()["event"]["id"]
    before = _state(seeded_db, order)
    edit = submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[{
        "id": target, "expected_amount": "0", "amount": "0", "occurred_at": "2026-11-01T11:00:00",
        "expected": event_original(seeded_db, target, "occurred_at"),
    }])
    assert edit.status_code == 422 and "退款日期" in edit.text, edit.text
    assert _state(seeded_db, order) == before
    assert seeded_db.get(OrderEvent, target).occurred_on == date(2026, 11, 3)


def test_dg_corrected_previous_refund_preserves_return_on_exit(seeded_db, submit):
    """代挂旧退款更正不丢失回库事实，再次取消后可按实际收支下架结转。"""
    order, _ = _stock(seeded_db, "DG")
    sale = _sell(seeded_db, order)
    assert _refund(submit, sale, 150).is_success
    first = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category == "CANCEL"))
    sold = submit(f"orders/{order.id}/stock-sale", amount="180", pool_id=1, occurred_on="2026-11-04")
    edit = submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[], cashflows=[
        {"flow_no": first.flow_no, "expected": {"amount": "150"}, "amount": "120"}])
    assert edit.is_success, edit.text
    assert submit(f"orders/{order.id}/events", event_type="CANCEL", amount="0", occurred_on="2026-11-05",
                  offset_event_id=sold.json()["event"]["id"], finalize_sale_cancel=True, reason="取消").is_success
    exit_result = submit(f"orders/{order.id}/inventory-offsale", reason="下架",
                         occurred_on="2026-11-06", unlisted_at="2026-11-06T12:00")
    assert exit_result.is_success, exit_result.text
    assert [row["net_profit"] for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id] == [210]


@pytest.mark.parametrize("recipients", [[2], [1, 2]])
def test_installment_resale_preserves_confirmed_sales_recipients(seeded_db, submit, recipients):
    """分期再售保留单人或多人原分润，不能将份额转给代录人。"""
    from app.domain.trade_models.cashflow import OrderProfitAllocation

    order, _ = _stock(seeded_db)
    sale = _sell(seeded_db, order)
    rows = [{"allocation_type": kind, "employee_ids": ids, "role": role, "allocation_rate": rate}
            for kind, ids, role, rate in [("BUY", [1], "BUYER", "0"), ("SELL", recipients, "SALES", "60"),
                                         ("OPERATION", [], "SERVICE", "0"), ("COMPANY", [], "OWNER", "40")]]
    allocation = submit(f"orders/{order.id}/profit-allocations", method="PUT", items=rows, amounts_changed=False,
                        rates_changed=True, remainder_recipient={"allocation_type": "SELL", "user_id": recipients[-1]})
    assert allocation.is_success, allocation.text
    query = select(OrderProfitAllocation.user_id, OrderProfitAllocation.allocation_rate).where(
        OrderProfitAllocation.order_id == order.id, OrderProfitAllocation.allocation_type == "SELL",
    ).order_by(OrderProfitAllocation.user_id)
    expected = seeded_db.execute(query).all()
    assert [uid for uid, _ in expected] == recipients
    assert _refund(submit, sale, 110, finalize=True).is_success
    res = submit("installments/stock-sale", order_id=order.id, principal="150", down_payment="50", periods=1,
                 per_period="100", first_due_on="2026-12-04", paid_on="2026-11-05", pool_id=1, operator_user_ids=[2])
    assert res.status_code == 201, res.text
    payment = submit(f"installments/{res.json()['id']}/payments", period_no=1, amount="100", paid_on="2026-11-06", pool_id=1)
    assert payment.is_success, payment.text
    assert seeded_db.execute(query).all() == expected


def test_repurchase_respects_return_and_restarts_age(seeded_db, submit):
    """重买不得绕开退款回库边界，成功后买入和库龄采用本轮日期。"""
    order, _ = _stock(seeded_db)
    sale = _sell(seeded_db, order)
    assert _refund(submit, sale, 150).is_success
    before = _state(seeded_db, order)
    def buy(day):
        return submit(f"orders/{order.id}/events", event_type="BUY", occurred_on=day, amount="90", pool_id=1)

    denied = buy("2026-11-02")
    assert denied.status_code == 422 and "回库" in denied.text, denied.text
    assert _state(seeded_db, order) == before
    assert buy("2026-11-12").is_success
    assert buy("2026-11-02").status_code == 422
    seeded_db.expire_all()
    account = seeded_db.get(Account, order.account_id)
    assert account.inventory_entry_at.date() == account.buy_date == date(2026, 11, 12)


def test_inventory_refund_option_requires_scoped_role_and_current_purchase(seeded_db, seeded_client, submit, monkeypatch):
    """独立库存岗仅读本轮剩余额度，订单详情和其他账户仍不可见。"""
    from dataclasses import replace
    from app.core.security import CurrentUser
    from app.domain.foundation import Pool
    from app.settings.auth.session import get_current_user

    order, buy = _stock(seeded_db)
    assert _refund(submit, buy, 30).is_success
    pool = seeded_db.get(Pool, 1)
    pool.note = "内部备注"
    seeded_db.commit()
    permissions = {"inventory.read", "inventory.cancel", "order.event.post"}
    actor = CurrentUser(id=2, username="staff", permissions=frozenset(permissions), owner_scope="ALL",
                        pool_ids=frozenset({1}), legacy_grants=False)
    monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: actor)
    path = f"/api/orders/{order.id}/inventory-refund-option"
    data = seeded_client.get(path).json()
    assert data == {"event_id": buy.id, "amount": "70.00", "portion": "PRINCIPAL"}
    assert seeded_client.get(f"/api/orders/{order.id}/execution-detail").status_code == 403
    for missing in permissions:
        actor = replace(actor, permissions=frozenset(permissions - {missing}))
        assert seeded_client.get(path).status_code == 403
    actor = replace(actor, permissions=frozenset(permissions), owner_scope="SELF", id=99999)
    assert seeded_client.get(path).status_code == 404
    actor = replace(actor, permissions=frozenset({"order.read", "order.event.post"}))
    assert seeded_client.get("/api/pools").status_code == 403
    choices = "/api/pools?include_disabled=false"
    options = seeded_client.get(choices).json()
    assert [(row["id"], row["note"]) for row in options] == [(1, None)]
    assert seeded_client.get(path).status_code == 403
    actor = replace(actor, pool_ids=frozenset())
    assert seeded_client.get(choices).json() == []
    actor = replace(actor, permissions=frozenset({"order.event.post"}))
    assert seeded_client.get(choices).status_code == 403


def _list_platform(submit, order, day="05"):
    return submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[], new_events=[{
        "operation_type": "CONSIGNMENT", "occurred_at": f"2026-11-{day}T11:00",
        "form_extra": {"consignment_platforms": ["平台甲"]},
    }])


def _move_event(db, submit, order, event, day):
    from integration.shared.execution_snapshot import event_original
    return submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[{
        "id": event.id, "amount": str(event.amount), "expected_amount": str(event.amount),
        "occurred_at": f"2026-11-{day}T11:00", "expected": event_original(db, event.id, "occurred_at"),
    }])


@pytest.mark.parametrize("kind", ["HS", "TH", "DG"])
def test_refund_edit_preserves_relisted_inventory(seeded_db, submit, kind):
    """回库后已重新上架，不能通过更正实退额撤销该次回库。"""
    order, _ = _stock(seeded_db, kind)
    assert _refund(submit, _sell(seeded_db, order), 150).status_code == 201
    assert _list_platform(submit, order).status_code == 200
    before = _state(seeded_db, order)
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category == "CANCEL"))
    r = submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[], cashflows=[
        {"flow_no": flow.flow_no, "amount": "110", "expected": {"amount": "150"}}])
    assert r.status_code == 422 and "上架" in r.text, r.text
    assert _state(seeded_db, order) == before
    assert not any(row["order_id"] == order.id for row in order_profit_detail(seeded_db)["items"])


@pytest.mark.parametrize("via", ["full", "installment", "edit_listing", "edit_sale"])
def test_sale_cannot_precede_listing(seeded_db, submit, via):
    """全款和分期不得倒签到本轮上架之前，允许同日售出，双方日期更正都受约束。"""
    order, _ = _stock(seeded_db)
    assert _list_platform(submit, order).status_code == 200
    path = f"orders/{order.id}/stock-sale"
    if via.startswith("edit"):
        assert submit(path, amount="150", pool_id=1, occurred_on="2026-11-05").status_code == 201
    before = _state(seeded_db, order)
    if via == "full":
        result = submit(path, amount="150", pool_id=1, occurred_on="2026-11-04")
    elif via == "installment":
        result = submit("installments/stock-sale", order_id=order.id, principal="150", down_payment="50",
                        periods=1, per_period="100", first_due_on="2026-12-04", paid_on="2026-11-04", pool_id=1)
    else:
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id,
                                 OrderEvent.event_type == ("SELL" if via == "edit_sale" else "OPERATE")))
        result = _move_event(seeded_db, submit, order, event, "04" if via == "edit_sale" else "06")
    assert result.status_code == 422 and "上架" in result.text, result.text
    assert _state(seeded_db, order) == before
    assert seeded_db.scalar(select(Installment).where(Installment.order_id == order.id)) is None


@pytest.mark.parametrize("action", ["BUY", "CONSIGNMENT"])
@pytest.mark.parametrize("legacy", [False, True])
def test_stock_after_termination_checks_dates(seeded_db, submit, action, legacy):
    """终止分期后买入和重新上架允许当日，新增或更正均不得提前至合约期间。"""
    order, _ = _stock(seeded_db)
    inst = _installment(seeded_db, submit, order)
    assert submit(f"installments/{inst.id}/cancel", cancelled_on="2026-11-08", refund_amount="50",
                  refund_pool_id=1, reason="终止分期").status_code == 200

    def register(day):
        if action == "BUY":
            return submit(f"orders/{order.id}/events", event_type="BUY", amount="90", pool_id=1,
                          occurred_on=f"2026-11-{day}")
        return _list_platform(submit, order, day)

    before = _state(seeded_db, order)
    result = register("04")
    assert result.status_code == 422 and "终止" in result.text, result.text
    assert _state(seeded_db, order) == before
    if legacy:
        # 旧合约缺失对应分期售出，仅能依登记审计还原终止顺序。
        sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
        sale.is_posted = False
        seeded_db.commit()
    assert register("08").is_success
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id.desc()))
    result = _move_event(seeded_db, submit, order, event, "04")
    assert result.status_code == 422 and "终止" in result.text, result.text
    assert event.occurred_on == date(2026, 11, 8)


@pytest.mark.parametrize("kind", ["HS", "DG"])
def test_exit_checks_closed_listing_time(seeded_db, submit, kind):
    """已关闭的上架同样约束整单退出的日内时刻。"""
    order, _ = _stock(seeded_db, kind)
    path = f"orders/{order.id}"
    assert _list_platform(submit, order).status_code == 200
    listing = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "OPERATE"))
    assert submit(path + "/execution-edit", method="PATCH", events=[], new_events=[{
        "operation_type": "UNLIST", "occurred_at": "2026-11-05T15:00", "form_extra": {
            "platform_unlist_scope": "PLATFORM", "consignment_event_id": listing.id, "consignment_platforms": ["平台甲"]},
    }]).status_code == 200
    before = _state(seeded_db, order)

    def exit_at(hour):
        return submit(path + "/inventory-offsale", reason="退出", occurred_on="2026-11-05",
                      unlisted_at=f"2026-11-05T{hour}:00", amount="0")

    result = exit_at("09")
    assert result.status_code == 422 and "上架" in result.text, result.text
    assert _state(seeded_db, order) == before
    assert exit_at("16").status_code == 200


@pytest.mark.parametrize("action", ["CONSIGNMENT", "UNLIST"])
def test_operation_stamp_matches_business_day(seeded_db, submit, action):
    """寄售上架和平台下架必须使用与业务日一致的本地时间。"""
    order, _ = _stock(seeded_db)
    extra = {"consignment_platforms": ["平台甲"]}
    if action == "UNLIST":
        assert _list_platform(submit, order).status_code == 200
        listing = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "OPERATE"))
        extra.update(platform_unlist_scope="PLATFORM", consignment_event_id=listing.id)
    field = "listed_at" if action == "CONSIGNMENT" else "platform_unlisted_at"
    before = _state(seeded_db, order)
    for stamp in ("2026-11-07T15:00", "2026-11-06T15:00+08:00", "bad"):
        result = submit(f"orders/{order.id}/events", event_type="OPERATE", operation_type=action,
                        occurred_on="2026-11-06", reason="寄售", form_extra={**extra, field: stamp})
        assert result.status_code == 422 and "时间" in result.text, result.text
        assert _state(seeded_db, order) == before
    result = submit(f"orders/{order.id}/execution-edit", method="PATCH", events=[], new_events=[{
        "operation_type": action, "occurred_at": "2026-11-06T15:00", "form_extra": {**extra, field: "2026-11-07T15:00"},
    }])
    assert result.status_code == 422 and "时间" in result.text, result.text
    assert _state(seeded_db, order) == before


def test_dg_offsale_rejects_refund_fields(seeded_db, submit):
    """代挂下架拒绝夹带退款，失败不退出库存，移除退款参数后正常下架。"""
    order, _ = _stock(seeded_db, "DG")
    before = _state(seeded_db, order)
    payload = dict(reason="下架", occurred_on="2026-11-06", unlisted_at="2026-11-06T12:00")
    path = f"orders/{order.id}/inventory-offsale"
    for fields in (dict(amount="20", pool_id=1, offset_event_id=1), dict(pool_id=1), dict(offset_event_id=1)):
        result = submit(path, **payload, **fields)
        assert result.status_code == 422 and "退款" in result.text, result.text
        assert _state(seeded_db, order) == before
    assert submit(path, **payload).status_code == 200
    assert _state(seeded_db, order)[-1] == []


@pytest.mark.parametrize("mode,field", [
    ("full", "operator_user_ids"), ("full", "pool_id"),
    ("installment", "operator_user_ids"), ("installment", "order_id"), ("installment", "pool_id"),
])
def test_sale_rejects_invalid_reference(seeded_db, submit, mode, field):
    """全款和分期售出拒绝非法关联编号，不改变库存、合约或收款流水。"""
    order, _ = _stock(seeded_db)
    if mode == "full":
        path = f"orders/{order.id}/stock-sale"
        payload = dict(amount="150", pool_id=1, occurred_on="2026-11-02")
    else:
        path = "installments/stock-sale"
        payload = dict(order_id=order.id, principal="150", down_payment="50", periods=1,
                       per_period="100", first_due_on="2026-12-04", paid_on="2026-11-02", pool_id=1)
    payload["operator_user_ids"] = [1]
    before = _state(seeded_db, order)
    for invalid in (True, "1", 1.0, 2147483648):
        value = [invalid] if field == "operator_user_ids" else invalid
        rejected = submit(path, **{**payload, field: value})
        assert rejected.status_code == 422, rejected.text
    assert _state(seeded_db, order) == before
    assert seeded_db.scalar(select(Installment.id)) is None
    saved = submit(path, **payload)
    assert saved.status_code == 201, saved.text


@pytest.mark.parametrize("mode,field", [
    ("installment", "refund_pool_id"), ("installment", "operator_user_ids"),
    ("offsale", "offset_event_id"), ("offsale", "operator_user_ids"),
    ("event", "offset_event_id"), ("event", "operator_user_ids"),
])
def test_refund_rejects_invalid_reference(seeded_db, submit, mode, field):
    """分期取消、取消入库和订单退款不得误认退款账户、原事件或操作人。"""
    order, buy = _stock(seeded_db)
    if mode == "installment":
        contract = _installment(seeded_db, submit, order)
        path = f"installments/{contract.id}/cancel"
        payload = dict(cancelled_on="2026-11-03", refund_amount="50", refund_pool_id=1, reason="终止分期")
    else:
        path = f"orders/{order.id}/" + ("inventory-offsale" if mode == "offsale" else "events")
        payload = dict(occurred_on="2026-11-03", amount="50", pool_id=1, offset_event_id=buy.id, reason="买入退款")
        if mode == "offsale":
            payload["unlisted_at"] = "2026-11-03T12:00"
        else:
            payload["event_type"] = "CANCEL"
    payload["operator_user_ids"] = [1]
    before = _state(seeded_db, order)
    for invalid in (True, "1", 1.0, 2147483648):
        value = [invalid] if field == "operator_user_ids" else invalid
        rejected = submit(path, **{**payload, field: value})
        assert rejected.status_code == 422, rejected.text
    assert _state(seeded_db, order) == before
    saved = submit(path, **payload)
    assert saved.status_code == (201 if mode == "event" else 200), saved.text


def test_refund_requires_boolean_return_confirmation(seeded_db, submit):
    """部分退款不能把字符串或数字当作确认回库。"""
    order, _ = _stock(seeded_db)
    sale = _sell(seeded_db, order)
    before = _state(seeded_db, order)
    for invalid in ("yes", "true", 1):
        rejected = _refund(submit, sale, 50, finalize=invalid)
        assert rejected.status_code == 422, rejected.text
    assert _state(seeded_db, order) == before
    assert _refund(submit, sale, 50, finalize=True).status_code == 201
    assert _state(seeded_db, order)[2] == "IN_STOCK"
