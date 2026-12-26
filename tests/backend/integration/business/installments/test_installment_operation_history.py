"""API-01 分期操作历史、导出与重复请求的可见范围。"""

from __future__ import annotations

from datetime import date, timedelta

import pytest
from sqlalchemy import select

from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from integration.shared.installment_service_data import _account, _buy, _contract, _order


def test_installment_action_details_keep_waiver_day_and_each_payment_extra(seeded_db, seeded_client, headers, monkeypatch):
    import io
    from uuid import uuid4
    from openpyxl import load_workbook
    from app.core.security import CurrentUser
    from app.business.installments.schemas.outputs import InstallmentOut
    from app.business.installments.routers.replay import visible_replay
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

    db = seeded_db
    day = date.today()
    waived = (day - timedelta(days=2)).isoformat()
    item = _contract(db, _order(db).id, down_payment="0", periods=1, per_period="100")
    create_order_form_field(db, order_type_code="INSTPAY", field_key="voucher", label="回款凭据",
                            actor="pytest", required=True)
    db.commit()

    def post(action, **payload):
        result = seeded_client.post(f"/api/installments/{item.id}/{action}", json=payload,
                                    headers={**headers, "Idempotency-Key": uuid4().hex})
        assert result.status_code == 200, result.text

    post("schedules/1/waive", amount="10", waived_on=waived, reason="协商")
    for pool_id, value in enumerate(("第一笔回款", "第二笔回款"), 1):
        post("payments", amount="20", paid_on=day.isoformat(), pool_id=pool_id, form_extra={"voucher": value})
    row, = seeded_client.get("/api/installments", headers=headers).json()["items"]
    operations = row["operation_operators"]
    assert next(op["occurred_at"] for op in operations if op["operation_key"].startswith("WAIVE:"))[:10] == waived
    payments = sorted((op for op in operations if op["flow_no"]), key=lambda op: op["flow_no"])
    assert [op["form_extra"]["voucher"] for op in payments] == ["第一笔回款", "第二笔回款"]
    csv = seeded_client.get("/api/installments/export.csv", headers=headers).content.decode("utf-8-sig")
    xlsx = seeded_client.get("/api/installments/export.xlsx", headers=headers)
    book = load_workbook(io.BytesIO(xlsx.content), read_only=True)
    supplement = str(list(book["补充明细"].values))
    for op in payments:
        for data in (csv, supplement):
            assert op["flow_no"] in data and op["form_extra"]["voucher"] in data
            assert data.count(op["form_extra"]["voucher"]) == 1

    # 收回第二个账户的可见权限后，旧响应和合约上的最近一次值也不得泄露该笔回款。
    monkeypatch.setattr(CurrentUser, "can_see_pool", lambda self, pool_id: pool_id == 1)
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    replay = visible_replay(db, InstallmentOut.model_validate(row), user)
    for data in (replay.model_dump_json(), seeded_client.get("/api/installments", headers=headers).text,
                 seeded_client.get("/api/installments/export.csv", headers=headers).content.decode("utf-8-sig")):
        assert "第一笔回款" in data and "第二笔回款" not in data


def test_overdue_is_read_only_and_keeps_historical_audits(seeded_db, seeded_client, headers):
    """按实际到期日统计，无批量改写入口，历史审计继续可查。"""
    from app.shared.audit import record_audit

    first = date.today() - timedelta(days=45)
    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=2, per_period="50", first_due_on=first)
    record_audit(seeded_db, action="INSTALLMENT_OVERDUE", entity_type="installment", entity_id=item.inst_no,
                 actor="admin", after={"overdue_periods": 1})
    seeded_db.commit()
    status = item.status
    assert seeded_client.post("/api/installments/mark-overdue", headers=headers).status_code == 404
    assert "/api/installments/mark-overdue" not in seeded_client.app.openapi()["paths"]
    row, = seeded_client.get("/api/installments?status=OVERDUE", headers=headers).json()["items"]
    assert row["status"] == status and row["display_status"] == "OVERDUE"
    assert [s["period_no"] for s in row["schedules"] if s["display_status"] == "OVERDUE"] == [1, 2]
    assert {"default", "recover"} <= set(row["available_actions"])
    actions = [op for op in row["operation_operators"] if op["operation_key"].startswith("OVERDUE:")]
    assert len(actions) == 1 and actions[0]["historical_action"]


@pytest.mark.parametrize("action", ["delivery", "replay", "confirmation"])
def test_installment_delivery_and_non_cash_confirmation_access(seeded_db, seeded_client, headers, monkeypatch, action):
    """交付及重试要求分期查看权限，确认追偿结清不依赖历史收款账户。"""
    from uuid import uuid4
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "recovery-replay").id)
    _buy(db, order.id, "70")
    db.commit()
    day = (date.today() - timedelta(days=5)).isoformat()

    def post(path, key=None, **data):
        return client.post("/api/installments/" + path, headers={**headers, "Idempotency-Key": key or uuid4().hex},
                           json=data)

    sale = post("stock-sale", order_id=order.id, principal="100", periods=1, per_period="100",
                first_due_on=day, paid_on=day)
    assert sale.status_code == 201, sale.text
    path = str(sale.json()["id"]) + "/"
    assert post(path + "default", reason="逾期未还").status_code == 200
    assert post(path + "payments", amount="100", paid_on=day, pool_id=2).status_code == 200
    db.commit()

    def login(grants, pools):
        user = CurrentUser(id=1, username="admin", owner_scope="ALL", permissions=frozenset(grants),
                           pool_ids=frozenset(pools), legacy_grants=False)
        monkeypatch.setitem(client.app.dependency_overrides, get_current_user, lambda: user)

    grants = {"installment.read", "installment.settle", "order.event.post"}
    login(grants, {1, 2})
    key = uuid4().hex
    result = post(path + "settle-early", key, confirm_recovery=True, paid_on=day)
    assert result.status_code == 200, result.text
    assert result.json()["last_payment_pool_id"] == 2
    db.commit()
    if action == "confirmation":
        login(grants, {1})
        for route in ("settle-early/confirmation", "settle-early"):
            receipt = post(path + route, key, confirm_recovery=True, paid_on=day)
            assert receipt.status_code == 200, receipt.text
            data = receipt.json()
            assert data["status"] == "SETTLED" and data["last_payment_pool_id"] is None
            assert not any(op["flow_no"] for op in data["operation_operators"])
        assert len(db.scalars(select(Cashflow).where(Cashflow.source_id == sale.json()["inst_no"])).all()) == 1
        return
    delivery_key = uuid4().hex
    if action == "replay":
        assert post(path + "deliver", delivery_key, delivered_on=day, note="已换绑").status_code == 200
        db.commit()
    login({"order.read", "order.event.post"}, {1, 2})
    assert client.get("/api/installments", headers=headers).status_code == 403
    assert post(path + "deliver", delivery_key, delivered_on=day, note="已换绑").status_code == 403
    assert db.get(Installment, sale.json()["id"]).status == ("DELIVERED" if action == "replay" else "SETTLED")


@pytest.mark.parametrize("action", ["deliver", "cancel", "recover"])
def test_contract_history_fields_and_export_follow_each_action(seeded_client, seeded_db, headers, action, monkeypatch):
    """分期违约、追偿、交付或处置用同名字段时，逐条查看和导出仍能还原。"""
    import io
    from uuid import uuid4
    from openpyxl import load_workbook
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

    db = seeded_db
    order = _order(db, order_type="HS", account_id=_account(db, "distinct-actions").id)
    _buy(db, order.id, "70")
    day = date.today() - timedelta(days=8)
    for scope in ("INSTPAY", "INSTDEFAULT", "INSTSETTLE", "INSTDELIVER", "INSTCANCEL", "INSTRECOVER"):
        create_order_form_field(db, order_type_code=scope, field_key="voucher", label="凭据", actor="pytest", required=True)
    db.commit()

    def post(route, value=None, **values):
        if value:
            values["form_extra"] = {"voucher": value}
        response = seeded_client.post("/api/installments/" + route, json=values,
                                      headers={**headers, "Idempotency-Key": uuid4().hex})
        assert response.status_code in (200, 201), response.text
        return response.json()

    contract = post("stock-sale", order_id=order.id, principal="100", down_payment="0", periods=1, per_period="100",
                    paid_on=day.isoformat(), first_due_on=day.isoformat())
    path = str(contract["id"]) + "/"

    def listing():
        return seeded_client.get("/api/installments", headers=headers).json()["items"][0]

    def exports():
        csv = seeded_client.get("/api/installments/export.csv", headers=headers).content.decode("utf-8-sig")
        response = seeded_client.get("/api/installments/export.xlsx", headers=headers)
        book = load_workbook(io.BytesIO(response.content), read_only=True)
        return csv, str(list(book["分期合约"].values)), str(list(book["补充明细"].values))

    expected = {"PAY": "独立收款凭据"}
    if action != "cancel":
        post(path + "default", "独立违约凭据", reason="未按期还款")
        expected["DEFAULT"] = "独立违约凭据"
    post(path + "payments", expected["PAY"], amount="100" if action == "deliver" else "20",
         paid_on=(day + timedelta(days=1)).isoformat(), pool_id=1)
    business_day = (day + timedelta(days=3)).isoformat()
    if action == "deliver":
        assert listing()["status"] == "DEFAULTED"
        assert all("待确认结清" in output for output in exports()[:2])
        post(path + "settle-early", "独立确认凭据", paid_on=business_day, confirm_recovery=True)
        post(path + action, "独立交付凭据", delivered_on=business_day, note="凭证")
        expected.update(CONFIRM_RECOVERY="独立确认凭据", DELIVER="独立交付凭据")
    elif action == "cancel":
        post(path + action, "独立终止凭据", cancelled_on=business_day, refund_amount="20", refund_pool_id=2, reason="协商")
        expected["CANCEL"] = "独立终止凭据"
    else:
        post(path + action, "独立回收凭据", occurred_on=business_day, recovery_cost="30", note="登记回收")
        expected["RECOVER"] = "独立回收凭据"
    ops = {op["operation_key"].split(":")[0]: op for op in listing()["operation_operators"]}
    for key, value in expected.items():
        assert ops[key]["form_extra"] == {"voucher": value}
    csv, _, supplemental = exports()
    for value in expected.values():
        assert value in csv and value in supplemental
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    actions = {r["action"]: r for r in detail["detail_view"]["execution_rows"] if r["category"] == "INSTALLMENT"}
    if action != "cancel":
        assert "登记违约" in actions and "登记坏账" not in actions
    label = {"deliver": "确认追偿结清", "cancel": "取消分期退款", "recover": "分期回收"}[action]
    assert actions[label]["occurred_at"][:10] == business_day
    if action == "cancel":
        from app.core.security import CurrentUser

        # 终止表单字段存于操作审计。失去退款账户权限后，合约最近值不能绕过逐笔权限。
        monkeypatch.setattr(CurrentUser, "can_see_pool", lambda self, pool_id: pool_id == 1)
        hidden = listing()
        assert all(op["operation_key"] != "CANCEL" for op in hidden["operation_operators"])
        for data in (str(hidden), *exports()[::2]):
            assert "独立收款凭据" in data and "独立终止凭据" not in data


@pytest.mark.parametrize("legacy", [False, True])
def test_early_settlement_details_follow_receipt_access(seeded_db, seeded_client, headers, monkeypatch, legacy):
    """提前结清及其历史凭据按各次收款账户过滤，合约、回放和导出均不能泄露隐藏账户内容。"""
    import io
    from uuid import uuid4
    from openpyxl import load_workbook
    from app.business.installments.schemas.outputs import InstallmentOut
    from app.business.installments.routers.replay import visible_replay
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    from app.core.security import CurrentUser
    from app.domain.foundation import AuditLog
    from app.settings.auth.session import get_current_user

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "settlement-access").id)
    _buy(db, order.id, "70")
    create_order_form_field(db, order_type_code="INSTSETTLE", field_key="voucher", label="结清凭据",
                            actor="pytest", required=True)
    db.commit()
    day = date.today().isoformat()

    def post(path, **data):
        result = client.post("/api/installments/" + path, json=data, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert result.status_code in (200, 201), result.text
        return result.json()

    item = post("stock-sale", order_id=order.id, principal="100", periods=2, per_period="50",
                first_due_on=day, paid_on=day)
    path = f"{item['id']}/settle-early"
    first = post(path, paid_on=day, pool_id=2, form_extra={"voucher": "账户二凭据"}, note="账户二备注")
    if legacy:
        log = db.scalar(select(AuditLog).where(AuditLog.entity_id == item["inst_no"],
                                                AuditLog.action == "INSTALLMENT_EARLY_SETTLE"))
        log.after_json = {k: v for k, v in log.after_json.items() if k != "pool_id"}
        db.commit()

    def check(snapshot, allowed=None):
        user = CurrentUser(id=1, username="reader", owner_scope="ALL", pool_ids=frozenset({1}),
                           permissions=frozenset({"installment.read", "installment.export", "order.update"}), legacy_grants=False)
        with monkeypatch.context() as patch:
            patch.setitem(client.app.dependency_overrides, get_current_user, lambda: user)
            listing = client.get("/api/installments", headers=headers).json()["items"][0]
            csv = client.get("/api/installments/export.csv", headers=headers).content.decode("utf-8-sig")
            xlsx = client.get("/api/installments/export.xlsx", headers=headers)
            book = load_workbook(io.BytesIO(xlsx.content), read_only=True)
            replay = visible_replay(db, InstallmentOut.model_validate(snapshot), user)
            for data in (str(listing), csv, str(list(book["补充明细"].values)), replay.model_dump_json()):
                assert "账户二凭据" not in data and "账户二备注" not in data
                if allowed:
                    assert allowed in data
            assert all(not op["operation_key"].startswith("SETTLE:history:") for op in listing["operation_operators"])
            if not allowed:
                edited = client.put(f"/api/installments/{item['id']}/operation-operators/SETTLE",
                                    headers=headers, json={"operator_user_ids": [2]})
                assert edited.status_code == 404, edited.text

    assert first["form_extra"]["voucher"] == "账户二凭据"
    check(first)
    flow = db.scalar(select(Cashflow).where(Cashflow.source_id == item["inst_no"]).order_by(Cashflow.id))
    edited = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "30", "expected": {"amount": "50.00"}}],
    })
    assert edited.status_code == 200, edited.text
    second = post(path, paid_on=day, pool_id=1, form_extra={"voucher": "账户一凭据"}, note="补收")
    assert any(op["historical_action"] and op["note"] == "账户二备注" for op in second["operation_operators"])
    check(second, "账户一凭据")
    assert "账户二凭据" not in visible_replay(db, InstallmentOut.model_validate(first),
        CurrentUser(id=1, username="reader", pool_ids=frozenset({1}))).model_dump_json()


def test_order_and_stock_lists_respect_installment_read(seeded_db, seeded_client, headers, monkeypatch):
    """订单与库存独立查看权限不授予分期本金、实收、期数或合约状态。"""
    from uuid import uuid4
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "ledger-permission").id)
    _buy(db, order.id, "70")
    db.commit()
    day = date.today().isoformat()
    result = client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
                         json={"order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
                               "per_period": "150", "first_due_on": day, "paid_on": day, "pool_id": 1})
    assert result.status_code == 201, result.text

    def check(path, permission):
        with monkeypatch.context() as patch:
            reader = CurrentUser(id=1, username="reader", owner_scope="ALL", roles=(),
                                 permissions=frozenset({permission}), legacy_grants=False)
            patch.setitem(client.app.dependency_overrides, get_current_user, lambda: reader)
            assert client.get("/api/installments", headers=headers).status_code == 403
            response = client.get(path, headers=headers)
            assert response.status_code == 200, response.text
            row, = response.json()["items"]
            data = row.get("order", row)
            assert data["id"] == order.id
            assert all(data.get("installment_" + key) is None
                       for key in ("principal", "paid", "periods", "status", "display_status"))
        visible, = client.get(path, headers=headers).json()["items"]
        assert visible.get("order", visible)["installment_paid"] == "50.00"

    check("/api/orders", "order.read")
    cancelled = client.post(f"/api/installments/{result.json()['id']}/cancel",
                            headers={**headers, "Idempotency-Key": uuid4().hex},
                            json={"cancelled_on": day, "refund_amount": "50", "refund_pool_id": 1, "reason": "回库"})
    assert cancelled.status_code == 200, cancelled.text
    check("/api/orders", "order.read")
    check("/api/stocks/inventory/ledger", "inventory.read")
