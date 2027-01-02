"""API-01 订单查询/事件校验契约：TestGetAndListOrders + TestPostEventValidation。"""

from __future__ import annotations

from integration.business.orders.order_contract_test_data import _order, _scoped_user
from integration.shared.query_counts import count_selects

from datetime import date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select
from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser, DEV_USERS
from app.domain.enums import (
    AccountStatus,
    OrderStatus)
from app.customers.profiles.customer_ops.queries import list_customers, customer_page
from app.customers.profiles.customer_ops.writes import create_customer
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent
from app.domain.users import User
from app.shared.orders.order_access import get_order, lock_visible_order
from app.business.shared.cancellation.cancellation_model import cancel_order
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.orders.editing.mutations import update_order
from app.business.orders.querying.queries import list_orders
from app.business.orders.querying.query_summaries import workbench_order_counts

D = date(2026, 10, 4)


class TestGetAndListOrders:
    def test_order_and_inventory_lists_include_linkable_counterparties(self, seeded_client, seeded_db, headers):
        from app.domain.parties import Counterparty, OrderCounterpartyRole

        order = _order(seeded_db)
        party = Counterparty(counterparty_no="CP_LINK_01", display_name="测试合作方", type="PEER", status="ACTIVE", created_by="pytest", updated_by="pytest")
        seeded_db.add(party)
        seeded_db.flush()
        seeded_db.add(OrderCounterpartyRole(order_id=order.id, counterparty_id=party.id, role="PEER"))
        seeded_db.commit()
        expected = {"id": party.id, "name": "测试合作方", "role": "PEER"}
        orders = seeded_client.get("/api/orders", headers=headers).json()["items"]
        order_row = next(row for row in orders if row["id"] == order.id)
        assert expected in order_row["counterparties"]
        inventory = seeded_client.get("/api/stocks/inventory/ledger", headers=headers).json()["items"]
        inventory_row = next(row["order"] for row in inventory if row["order"]["id"] == order.id)
        assert expected in inventory_row["counterparties"]

        from app.business.orders.router_outputs.list_payload import order_list_payload
        from app.domain.options import OptionSet

        party.source = "peer_link"
        order.option_label_snapshot = {f"party_source:counterparty:{party.id}": "原渠道"}
        seeded_db.flush()
        with count_selects(seeded_db) as reads:
            row, = order_list_payload(seeded_db, [order])
        assert row["party_source_label"] == "原渠道"
        assert not any("FROM option_sets" in sql for sql, _ in reads)

        # 同一页旧单缺少快照时，字典回退与分润起算日只查一次。
        legacy = _order(seeded_db)
        legacy.status = "COMPLETED"
        seeded_db.add(OrderCounterpartyRole(order_id=legacy.id, counterparty_id=party.id, role="PEER"))
        sources = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "SUPPLIER_SOURCE"))
        if sources is None:
            sources = OptionSet(code="SUPPLIER_SOURCE", label="合作方来源")
            seeded_db.add(sources)
        sources.options = [{"value": party.source, "label": "新渠道"}]
        seeded_db.flush()
        with count_selects(seeded_db) as reads:
            rows = order_list_payload(seeded_db, [order, legacy])
        assert [row["party_source_label"] for row in rows] == ["原渠道", "新渠道"]
        assert sum(n for (sql, _), n in reads.items() if "FROM option_sets" in sql) == 1

    def test_outbound_uses_last_sale_and_valid_historical_time(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        order.status = "COMPLETED"
        seeded_db.get(Account, order.account_id).status = "SOLD"
        seeded_db.add_all([
            OrderEvent(event_no="OUT-OLD", order_id=order.id, event_type="SELL", amount=0,
                occurred_on=date(2026, 10, 8), posted_at=datetime(2026, 10, 8, 9), is_posted=True, created_by="pytest", updated_by="pytest"),
            OrderEvent(event_no="OUT-NEW", order_id=order.id, event_type="SELL", amount=0,
                occurred_on=date(2026, 10, 5), posted_at=datetime(2026, 10, 5, 9), form_extra={"historical_sale_at": "2026-10-05T19:23:00"},
                is_posted=True, created_by="pytest", updated_by="pytest"),
        ])
        seeded_db.commit()
        row = seeded_client.get("/api/orders", headers=headers, params={"sort_desc": True}).json()["items"][0]
        assert row["outbound_at"] == row["sale_at"] == "2026-10-05T19:23:00"

    def test_ledger_orders_by_outbound_time_including_offsale_and_returns(self, seeded_client, seeded_db, headers):
        import csv
        import io
        from app.business.inventory.account_create import create_account
        older, newer, returned, unshipped = [_order(seeded_db) for _ in range(4)]
        for item, sale_time in ((older, datetime(2026, 10, 3, 16, 30)), (newer, datetime(2026, 10, 5, 9, 15)), (returned, datetime(2026, 10, 7, 8))):
            item.status = "COMPLETED" if item is not returned else "ACTIVE"
            account = seeded_db.get(Account, item.account_id)
            account.status = "SOLD" if item is not returned else "WAITING"
            seeded_db.add(OrderEvent(event_no=f"SORT-{item.id}", order_id=item.id, event_type="SELL", amount=0,
                occurred_on=sale_time.date(), posted_at=sale_time, is_posted=True, created_by="pytest", updated_by="pytest"))
        seeded_db.get(Account, returned.account_id).inventory_entry_at = datetime(2026, 10, 2, 10)
        seeded_db.get(Account, unshipped.account_id).inventory_entry_at = datetime(2026, 10, 1, 10)
        account = create_account(seeded_db, game_account="offsort", inventory_type="CONSIGNMENT", business_mode="DISTRIBUTION", actor="pytest")
        consigned = _order(seeded_db, order_type="DG", account_id=account.id)
        consigned.status = "CANCELLED"
        consigned.form_extra = {"platform_unlist_scope": "SYSTEM", "platform_unlisted_at": "2026-10-04T12:30:00"}
        account.status = "VOID"
        platform_account = create_account(seeded_db, game_account="platformsort", inventory_type="CONSIGNMENT", business_mode="DISTRIBUTION", actor="pytest")
        platform_only = _order(seeded_db, order_type="DG", account_id=platform_account.id)
        platform_account.inventory_entry_at = datetime(2026, 9, 30, 10)
        platform_only.form_extra = {"platform_unlist_scope": "PLATFORM", "platform_unlisted_at": "2026-10-09T10:00:00"}
        seeded_db.commit()
        expected = [newer, consigned, older, returned, unshipped, platform_only]
        rows = seeded_client.get("/api/orders", headers=headers, params={"sort_desc": True, "limit": 2}).json()
        assert [row["id"] for row in rows["items"]] == [item.id for item in expected[:2]]
        assert rows["total"] == len(expected)
        assert rows["items"][0]["outbound_at"] == "2026-10-05T09:15:00"
        assert rows["items"][1]["outbound_at"] == "2026-10-04T12:30:00"
        next_page = seeded_client.get("/api/orders", headers=headers, params={"sort_desc": True, "limit": 10, "offset": 2}).json()
        assert [row["id"] for row in next_page["items"]] == [item.id for item in expected[2:]]
        assert all(row["outbound_at"] is None for row in next_page["items"][1:])
        ascending = seeded_client.get("/api/orders", headers=headers, params={"sort_desc": False}).json()
        assert [row["id"] for row in ascending["items"]] == [item.id for item in [older, consigned, newer, returned, unshipped, platform_only]]
        for params in ({"sort_desc": False}, {}):
            full = seeded_client.get("/api/orders", headers=headers, params=params).json()
            part = seeded_client.get("/api/orders", headers=headers, params={**params, "limit": 3, "offset": 1}).json()
            assert [row["id"] for row in part["items"]] == [row["id"] for row in full["items"][1:4]]
            assert part["total"] == full["total"]
        export = seeded_client.get("/api/orders/export.csv", headers=headers, params={"sort_desc": True, "mode": "visible"})
        exported = list(csv.DictReader(io.StringIO(export.content.decode("utf-8-sig"))))
        assert [row["订单号"] for row in exported] == [item.order_no for item in expected]
        assert "出库时间" in exported[0]

    def test_profit_start_date_settings_save_validation_and_clear(self, seeded_client, seeded_db, headers):
        from app.domain.options import OptionSet

        setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_OVERVIEW_REMINDERS"))
        if setting is None:
            setting = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="业务提醒", group="SYSTEM", editable=True, options=[], created_by="pytest", updated_by="pytest")
            seeded_db.add(setting)
            seeded_db.flush()
        url = "/api/option-sets/BUSINESS_OVERVIEW_REMINDERS"
        current = seeded_client.get(url, headers=headers).json()["options"]
        invalid = seeded_client.put(url, headers=headers, json={"options": [*current, {"value": "profit_start_date", "label": "2026-02-30"}], "expected_options": current})
        assert invalid.status_code == 422
        saved = seeded_client.put(url, headers=headers, json={"options": [*current, {"value": "profit_start_date", "label": "2026-10-16"}, {"value": "profit_pending_enabled", "label": "1"}, {"value": "profit_allocated_enabled", "label": "1"}], "expected_options": current})
        assert saved.status_code == 200, saved.text
        assert any(item["value"] == "profit_start_date" and item["label"] == "2026-10-16" for item in saved.json()["options"])
        cleared = seeded_client.put(url, headers=headers, json={"options": current, "expected_options": saved.json()["options"]})
        assert cleared.status_code == 200, cleared.text

    def test_profit_rule_start_date_can_be_changed_without_overwriting_reminders(self, seeded_client, seeded_db, headers):
        from sqlalchemy import select
        from app.domain.foundation import AuditLog
        from app.domain.options import OptionSet

        row = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_OVERVIEW_REMINDERS"))
        if row is None:
            row = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="业务提醒", group="SYSTEM", editable=True, created_by="pytest", updated_by="pytest")
            seeded_db.add(row)
        row.options = [{"value": "inventory_aging_days", "label": "7"}]
        seeded_db.commit()
        url = "/api/profit-allocation/start-date"
        manager = {"X-Dev-User": "auditor"}
        assert seeded_client.get(url, headers=manager).json() == {"start_date": None}
        saved = seeded_client.put(url, headers=manager, json={"start_date": "2026-10-16", "expected_start_date": None})
        assert saved.status_code == 200, saved.text
        assert saved.json() == {"start_date": "2026-10-16"}
        audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "profit_allocation_rule", AuditLog.entity_id == "start_date"))
        assert audit is not None and audit.after_json["profit_start_date"] == "2026-10-16"
        seeded_db.refresh(row)
        assert {item["value"]: item["label"] for item in row.options} == {"inventory_aging_days": "7", "profit_start_date": "2026-10-16"}
        assert seeded_client.put(url, headers=manager, json={"start_date": None, "expected_start_date": None}).status_code == 409
        assert seeded_client.put(url, headers=manager, json={"start_date": "2026-02-30", "expected_start_date": "2026-10-16"}).status_code == 422
        assert seeded_client.get(url, headers={"X-Dev-User": "viewer"}).status_code == 403
        assert seeded_client.put(url, headers={"X-Dev-User": "viewer"}, json={"start_date": None, "expected_start_date": "2026-10-16"}).status_code == 403
        assert seeded_client.put(url, headers=manager, json={"start_date": None, "expected_start_date": "2026-10-16"}).status_code == 200

    def test_profit_start_date_can_be_set_when_reminder_config_is_missing(self, seeded_client, seeded_db, headers):
        from sqlalchemy import delete
        from app.domain.options import OptionSet

        seeded_db.execute(delete(OptionSet).where(OptionSet.code == "BUSINESS_OVERVIEW_REMINDERS"))
        seeded_db.commit()
        response = seeded_client.put("/api/profit-allocation/start-date", headers=headers, json={"start_date": "2026-10-16", "expected_start_date": None})
        assert response.status_code == 200, response.text
        assert seeded_client.get("/api/profit-allocation/start-date", headers=headers).json() == {"start_date": "2026-10-16"}

    def test_profit_start_date_excludes_earlier_sales_from_pending(self, seeded_client, seeded_db, headers):
        from app.business.profit_allocation.ledger_status import matching_allocation_orders
        from app.domain.options import OptionSet
        from app.domain.trade_models.order import Order

        setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_OVERVIEW_REMINDERS"))
        if setting is None:
            setting = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="业务提醒", group="SYSTEM", editable=True, options=[], created_by="pytest", updated_by="pytest")
            seeded_db.add(setting)
        setting.options = [*(setting.options or []), {"value": "profit_start_date", "label": "2026-10-16"}]
        early, later = _order(seeded_db), _order(seeded_db)
        for order, day in ((early, date(2026, 10, 15)), (later, date(2026, 10, 16))):
            order.status = "COMPLETED"
            seeded_db.add(OrderEvent(event_no=f"SALE-{order.id}", order_id=order.id, event_type="SELL",
                                     amount=0, occurred_on=day, is_posted=True, created_by="pytest", updated_by="pytest"))
        seeded_db.flush()
        pending = matching_allocation_orders(seeded_db, select(Order).where(Order.id.in_([early.id, later.id])), "pending")
        assert [order.id for order in pending] == [later.id]
        response = seeded_client.get("/api/orders", headers=headers, params={"allocation_status": "pending"})
        assert response.status_code == 200, response.text
        assert [row["id"] for row in response.json()["items"]] == [later.id]
        response = seeded_client.get("/api/orders", headers=headers)
        states = {row["id"]: row["allocation_status"] for row in response.json()["items"]}
        assert states[early.id] is None
        assert states[later.id] == "pending"
        setting.options = [{"value": "profit_start_date", "label": "2026-10-15"}]
        seeded_db.flush()
        pending = matching_allocation_orders(seeded_db, select(Order).where(Order.id.in_([early.id, later.id])), "pending")
        assert {order.id for order in pending} == {early.id, later.id}
        setting.options = []
        seeded_db.flush()
        pending = matching_allocation_orders(seeded_db, select(Order).where(Order.id.in_([early.id, later.id])), "pending")
        assert {order.id for order in pending} == {early.id, later.id}

    def test_pending_cutoff_skips_historical_profit_but_keeps_missing_sale_dates(self, seeded_db, monkeypatch):
        """待分润先排除历史订单，已分润仍能查到已确认的历史分配。"""
        from app.business.profit_allocation.ledger_status import LedgerAllocations, matching_allocation_orders
        from app.domain.options import OptionSet
        from app.domain.trade_models.cashflow import OrderProfitAllocation
        from app.domain.trade_models.order import Order
        from app.domain.trade_models.profit_rule import ProfitAllocationRule

        setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_OVERVIEW_REMINDERS"))
        if setting is None:
            setting = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="业务提醒", group="SYSTEM", editable=True)
            seeded_db.add(setting)
        setting.options = [{"value": "profit_start_date", "label": "2026-10-01"}]
        rule = seeded_db.scalar(select(ProfitAllocationRule).where(
            ProfitAllocationRule.rule_type == "profit_allocation_rule_01"))
        early, boundary, undated = [_order(seeded_db, trade_date=date(2026, 9, 29)) for _ in range(3)]
        for order in (early, boundary, undated):
            order.status = "COMPLETED"
            order.profit_rule_id = rule.id
            seeded_db.add(OrderProfitAllocation(order_id=order.id, role="OWNER", allocation_type="COMPANY",
                                                allocation_rate=100 if order is early else 40, allocation_amount=0))
        for order, day in ((early, date(2026, 9, 30)), (boundary, date(2026, 10, 1))):
            seeded_db.add(OrderEvent(event_no=f"SALE-{order.id}", order_id=order.id, event_type="SELL",
                                     amount=0, occurred_on=day, is_posted=True))
        seeded_db.flush()
        basis = LedgerAllocations()
        # 检查实际从数据库取回的候选，避免历史单先参与排序再交给 Python 丢弃。
        fetched = []
        execute = seeded_db.execute

        def record_candidates(*args, **kwargs):
            result = execute(*args, **kwargs)
            if "order_no" in result.keys():
                frozen = result.freeze()
                fetched.extend(row.id for row in frozen())
                return frozen()
            return result

        monkeypatch.setattr(seeded_db, "execute", record_candidates)
        pending = matching_allocation_orders(seeded_db, select(Order), "pending", basis=basis)
        assert {order.id for order in pending} == {boundary.id, undated.id}
        assert sorted(fetched) == sorted([boundary.id, undated.id])
        assert set(basis.profits) == {boundary.id, undated.id}
        allocated = matching_allocation_orders(seeded_db, select(Order), "allocated")
        assert [order.id for order in allocated] == [early.id]

    @pytest.mark.parametrize("status", ["pending", "allocated"])
    @pytest.mark.parametrize("sort_desc", [None, True, False])
    def test_allocation_pagination_loads_only_page_entities(self, seeded_db, status, sort_desc):
        """分润筛选不加载分配实体，深分页只回查当页订单编号，绑定参数数量不随订单数展开。"""
        from sqlalchemy import event, insert
        from app.domain.trade_models.order import Order
        from app.domain.trade_models.cashflow import OrderProfitAllocation
        from app.domain.trade_models.profit_rule import ProfitAllocationRule

        size = 300
        rule_id = seeded_db.scalar(select(ProfitAllocationRule.id).where(
            ProfitAllocationRule.rule_type == "profit_allocation_rule_01"))
        seeded_db.execute(insert(Order), [
            {"order_no": f"HS{i:04d}", "order_type": "HS", "status": "COMPLETED", "trade_date": D,
             "profit_rule_id": rule_id}
            for i in range(1, size + 1)
        ])
        if status == "allocated":
            # 第一单只有公司，其余每单两行，同一订单的分配记录可能跨批次。
            ids = list(seeded_db.scalars(select(Order.id).order_by(Order.id)))
            seeded_db.execute(insert(OrderProfitAllocation), [
                {"order_id": oid, "allocation_type": "COMPANY", "role": "OWNER",
                 "allocation_rate": 100 if oid == ids[0] else 80} for oid in ids
            ])
            seeded_db.execute(insert(OrderProfitAllocation), [
                {"order_id": oid, "user_id": 1, "allocation_type": "OPERATION", "role": "OWNER",
                 "allocation_rate": 20} for oid in ids[1:]
            ])
        connection = seeded_db.connection()
        loaded, allocations, widths, page_ids = [], [], [], []

        def record_order(_session, obj):
            if isinstance(obj, Order):
                loaded.append(obj.id)
            elif isinstance(obj, OrderProfitAllocation):
                allocations.append(obj.id)

        def record_params(_connection, _cursor, statement, parameters, context, _many):
            if statement.lstrip().startswith("SELECT"):
                widths.append(len(parameters))
                columns = context.compiled.statement.column_descriptions
                if len(columns) == 1 and columns[0]["expr"] is Order:
                    for value in parameters.values():
                        if isinstance(value, list):
                            page_ids.extend(value)

        event.listen(seeded_db, "loaded_as_persistent", record_order)
        event.listen(connection, "before_cursor_execute", record_params)
        try:
            page = list_orders(seeded_db, allocation_status=status, sort_desc=sort_desc, limit=5,
                               offset=size - 5, include_summary=True)
        finally:
            event.remove(connection, "before_cursor_execute", record_params)
            event.remove(seeded_db, "loaded_as_persistent", record_order)
        assert page.total == page.summary["total_count"] == size
        assert [order.order_no for order in page.orders] == [f"HS{i:04d}" for i in range(5, 0, -1)]
        assert sorted(loaded) == sorted(order.id for order in page.orders)
        assert not allocations
        assert sorted(page_ids) == sorted(loaded)
        assert max(widths) < size

    def test_allocation_page_uses_current_installment_before_cancelled_history(self, seeded_client, seeded_db, headers):
        """台账分润筛选、汇总和列表优先使用有效分期，后补的取消历史不能覆盖当前合约。"""
        from app.domain.trade_models.installment import Installment

        order = _order(seeded_db)
        order.status = "INSTALLMENT"
        current = Installment(order_id=order.id, inst_no="FQ-CURRENT", contract_type="STOCK_SALE",
                              periods=1, status="ACTIVE")
        seeded_db.add(current)
        seeded_db.flush()
        seeded_db.add(Installment(order_id=order.id, inst_no="FQ-OLD", contract_type="STOCK_SALE",
                                  periods=1, status="CANCELLED"))
        seeded_db.flush()
        params = {"allocation_status": "pending", "include_summary": True, "sort_desc": True}
        assert seeded_client.get("/api/orders", headers=headers, params=params).json()["total"] == 0
        current.status = "DELIVERED"
        seeded_db.flush()
        page = seeded_client.get("/api/orders", headers=headers, params=params).json()
        assert page["total"] == page["summary"]["total_count"] == 1
        row, = page["items"]
        assert (row["id"], row["installment_status"], row["allocation_status"]) == (order.id, "DELIVERED", "pending")

    def test_ledger_filters_pending_and_confirmed_allocations(self, seeded_client, seeded_db, headers):
        from app.domain.trade_models.cashflow import OrderProfitAllocation
        from app.domain.trade_models.profit_rule import ProfitAllocationRule

        _order(seeded_db)
        pending, adjusted, confirmed = [_order(seeded_db) for _ in range(3)]
        rule = seeded_db.scalars(select(ProfitAllocationRule).where(
            ProfitAllocationRule.rule_type == "profit_allocation_rule_01")).first()
        for order in (pending, adjusted, confirmed):
            order.status = "COMPLETED"
            order.profit_rule_id = rule.id
        for order, rate in ((adjusted, 40), (confirmed, 100)):
            seeded_db.add(OrderProfitAllocation(order_id=order.id, role="OWNER", allocation_type="COMPANY",
                                                allocation_rate=rate, allocation_amount=0))
        seeded_db.flush()
        for status, expected in (("pending", [pending.id, adjusted.id]), ("allocated", [confirmed.id])):
            params = {"allocation_status": status}
            response = seeded_client.get("/api/orders", headers=headers,
                                         params={**params, "limit": 1, "sort_desc": False})
            assert response.status_code == 200, response.text
            assert response.json()["items"][0]["allocation_status"] == status
            assert response.json()["total"] == len(expected)
            assert response.json()["items"][0]["id"] in expected
            summary = seeded_client.get("/api/orders/ledger-summary", headers=headers, params=params)
            assert summary.json()["total_count"] == len(expected)
            exported = seeded_client.get("/api/orders/export.csv", headers=headers, params={**params, "mode": "visible"})
            assert exported.status_code == 200, exported.text
            assert "分润状态" in exported.text
            assert ("已分润" if status == "allocated" else "待分润") in exported.text
            for order in (pending, adjusted, confirmed):
                assert (order.order_no in exported.text) == (order.id in expected)

    @pytest.mark.parametrize("status", ["pending", "allocated"])
    def test_allocation_page_reuses_filtered_profit_and_count(
        self, seeded_client, seeded_db, headers, status, monkeypatch,
    ):
        from app.shared.orders import order_amounts
        from app.business.profit_allocation.write import set_allocations

        day = date(2026, 11, 17)
        orders = [_order(seeded_db, trade_date=day, owner_id=9 if i < 2 else 1) for i in range(4)]
        for i, order in enumerate(orders):
            for kind, amount in (("BUY", "100"), ("SELL", "160.01")):
                post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount),
                           occurred_on=day, actor="pytest", pool_id=1)
            sale = seeded_db.scalar(select(OrderEvent).where(
                OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL",
            ))
            sale.form_extra = {"historical_sale_at": f"{day}T{16 - i}:30:00"}
            if i % 2:
                set_allocations(seeded_db, order.id, items=[
                    {"user_id": 1, "role": "OWNER", "allocation_rate": "20"},
                ], actor="pytest")
        expected = orders[1::2] if status == "allocated" else orders[::2]
        seeded_db.flush()
        scoped = list_orders(seeded_db, user=_scoped_user(), allocation_status=status, sort_desc=True)
        assert scoped.total == 1 and scoped.orders == expected[:1]
        # 历史售出时间与编号顺序相反，过滤后再切页。不限条数的导出沿用相同顺序。
        for descending, ordered in ((True, expected), (False, expected[::-1])):
            filters = {"allocation_status": status, "sort_desc": descending, "include_summary": True}
            all_rows = list_orders(seeded_db, **filters, limit=None)
            assert all_rows.orders == ordered
            second = list_orders(seeded_db, **filters, limit=1, offset=1)
            assert second.orders == ordered[1:]
            assert second.total == second.summary["total_count"] == 2

        # 候选集和当前页的参数可能不同，仍须保证同一订单只汇总一次利润。
        calculated = []
        aggregate = order_amounts.cashflow_buckets_by_order

        def track_profit(db, *, order_ids, **kwargs):
            ids = list(order_ids)
            calculated.extend(ids)
            return aggregate(db, order_ids=ids, **kwargs)

        monkeypatch.setattr(order_amounts, "cashflow_buckets_by_order", track_profit)
        params = {"allocation_status": status, "limit": 1, "include_summary": True}
        summary = seeded_client.get("/api/orders/ledger-summary", headers=headers,
                                    params={"allocation_status": status}).json()
        first_page = seeded_client.get("/api/orders", headers=headers,
                                       params={"allocation_status": status, "limit": 1}).json()
        assert "summary" not in first_page
        for offset, order in enumerate(reversed(expected)):
            calculated.clear()
            with count_selects(seeded_db) as queries:
                response = seeded_client.get("/api/orders", headers=headers, params={**params, "offset": offset})
            assert response.status_code == 200, response.text
            page = response.json()
            assert page["total"] == 2
            assert page["summary"] == summary
            if offset == 0:
                assert page == {**first_page, "summary": summary}
            row, = page["items"]
            assert (row["id"], row["allocation_status"], Decimal(row["profit_base"])) == (
                order.id, status, Decimal("60.01"),
            )
            assert queries.total() > 0
            assert queries.total() == len(queries)
            assert order.id in calculated
            assert len(calculated) == len(set(calculated))
        empty = seeded_client.get("/api/orders", headers=headers, params={**params, "offset": 2}).json()
        assert empty["total"] == 2 and empty["items"] == []
        assert empty["summary"] == summary

    def test_ledger_page_summary_keeps_type_and_status_facets(self, seeded_client, seeded_db, headers):
        """分润卡片保留其他类型数量，列表状态和权限范围不得改变统计口径。"""
        for kind, owner in (("HS", 9), ("TH", 9), ("HS", 1)):
            order = _order(seeded_db, order_type=kind, owner_id=owner)
            order.status = "COMPLETED"
        seeded_db.flush()
        filters = {"allocation_status": "pending", "order_type": "HS", "status": "IN_PROGRESS"}
        plain = seeded_client.get("/api/orders", headers=headers, params=filters).json()
        assert "summary" not in plain
        combined = seeded_client.get("/api/orders", headers=headers, params={**filters, "include_summary": True}).json()
        summary = combined.pop("summary")
        assert combined == plain and combined["total"] == 0
        assert summary == seeded_client.get("/api/orders/ledger-summary", headers=headers, params=filters).json()
        assert summary["type_counts"] == {"HS": 2, "TH": 1}
        assert summary["status_counts"] == {"COMPLETED": 2}
        scoped = list_orders(seeded_db, user=_scoped_user(), include_summary=True,
                             order_type="HS", allocation_status="pending", status="COMPLETED")
        assert scoped.total == 1 and scoped.orders[0].business_operator_ids[0] == 9
        assert scoped.summary["type_counts"] == {"HS": 1, "TH": 1}
        assert scoped.summary["total_count"] == 1

    def test_direct_ledger_row_matches_list_and_checks_owner(self, seeded_client, seeded_db):
        from app.settings.auth.session import get_current_user

        order = _order(seeded_db, owner_id=2)
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=D, actor="pytest")
        seeded_db.commit()
        endpoint = f"/api/orders/{order.id}/ledger-row"
        headers = {"X-Dev-User": "admin"}
        listed = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers).json()["items"][0]
        response = seeded_client.get(endpoint, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json() == listed

        reader = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], owner_scope="SELF")
        seeded_client.app.dependency_overrides[get_current_user] = lambda: reader
        try:
            assert seeded_client.get(endpoint).status_code == 404
        finally:
            seeded_client.app.dependency_overrides.pop(get_current_user, None)

    def test_unbound_imported_orders_expose_and_filter_business_modes(self, seeded_client, seeded_db):
        for number in ("HS0980", "TH0980", "DG0980"):
            create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=number[:2], trade_date=D, actor="pytest",
                         imported_order_no=number, bind_inventory=False)
        seeded_db.commit()
        expected = {"SELF": {"HS0980"}, "DISTRIBUTION": {"TH0980", "DG0980"}}
        for mode, numbers in expected.items():
            result = seeded_client.get("/api/orders", headers={"X-Dev-User": "admin"}, params={"business_mode": mode})
            assert result.status_code == 200, result.text
            assert result.json()["total"] == len(numbers)
            assert {row["order_no"] for row in result.json()["items"]} == numbers
            assert all(row["business_mode"] == mode for row in result.json()["items"])
        item = seeded_client.get("/api/orders", headers={"X-Dev-User": "admin"}, params={"keyword": "TH0980"}).json()["items"][0]
        detail = seeded_client.get(f"/api/orders/{item['id']}", headers={"X-Dev-User": "admin"})
        assert detail.status_code == 200 and detail.json()["business_mode"] == "DISTRIBUTION"
        assert detail.json()["business_type"] == "PICKUP"

    def test_order_password_requires_grant_within_data_scope(self, seeded_client, seeded_db):
        from app.settings.auth.session import get_current_user

        order = create_order(seeded_db, order_type="DG", trade_date=D, actor="pytest", form_extra={"business_responsible_ids": [2]},
                             account_snapshot={"game_account": "scope-account", "game_password": "secret-value"})
        seeded_db.commit()
        app = seeded_client.app
        reader = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], owner_scope="ALL")
        app.dependency_overrides[get_current_user] = lambda: reader
        try:
            detail = seeded_client.get(f"/api/orders/{order.id}")
            assert detail.status_code == 200, detail.text
            assert detail.json()["account_snapshot"]["game_account"] == "scope-account"
            assert "game_password" not in detail.json()["account_snapshot"]
            assert "secret-value" not in detail.text
        finally:
            app.dependency_overrides.pop(get_current_user, None)
        admin = seeded_client.get(f"/api/orders/{order.id}", headers={"X-Dev-User": "admin"})
        assert admin.json()["account_snapshot"]["game_password"] == "secret-value"

    def test_order_and_execution_details_limit_financial_rows_to_authorized_pools(self, seeded_db):
        from app.business.orders.router_outputs.detail import _order_details_output
        from app.business.shared.order_detail.view.execution import load_order_execution_detail
        from app.domain.foundation import Pool
        from app.finance.cashflow.writes.create import create_cashflow

        allowed = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
        hidden = Pool(code="scope-hidden", name="未授权账户", created_by="pytest", updated_by="pytest")
        seeded_db.add(hidden)
        seeded_db.flush()
        order = _order(seeded_db, owner_id=2)
        post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D, actor="pytest", pool_id=allowed.id)
        sell, _ = post_event(seeded_db, order.id, event_type="SELL", amount="200", occurred_on=D, actor="pytest", pool_id=hidden.id)
        create_cashflow(seeded_db, pool_id=allowed.id, occurred_on=D, direction="IN", category="SELL",
                        amount="30", actor="pytest", order_id=order.id, source_type="ORDER_EVENT", source_id=sell.event_no)
        user = CurrentUser.build(id=2, username="operator", roles=["OPERATOR"], owner_scope="SELF", pool_ids=frozenset({allowed.id}))

        ordinary = _order_details_output(seeded_db, [order], user)[0]
        assert {flow.pool_id for flow in ordinary.cashflows} == {allowed.id}
        execution = load_order_execution_detail(seeded_db, order.id, user)
        event_flows = [flow for event in execution.orders[0].events for flow in event.cashflows]
        assert {flow.pool_id for flow in event_flows} == {allowed.id}
        assert len(event_flows) == 2
        assert all(row.pool_id == allowed.id for row in execution.detail_view.finance_rows)
        assert len(execution.detail_view.finance_rows) == 2
        # 不能把部分流水当作整单利润，也不能借整单汇总推算其他账户。
        assert execution.finance_summary is None
        from app.business.orders.router_outputs.list_payload import order_list_payload
        from app.operations.reports.profit import order_profit_detail

        row = order_list_payload(seeded_db, [order], user=user)[0]
        assert row["cost_amount"] is None and row["profit_base"] is None
        assert order_profit_detail(seeded_db, from_date=D, to_date=D, user=user)["items"] == []

        admin = load_order_execution_detail(seeded_db, order.id, DEV_USERS["admin"])
        assert len(admin.detail_view.finance_rows) == 3
        sell_event = next(event for event in admin.orders[0].events if event.event_type == "SELL")
        assert len(sell_event.cashflows) == 2
        assert "cashflow" not in sell_event.model_dump()
        assert admin.finance_summary.net_amount == Decimal("130.00")

    def test_rebate_details_and_exports_follow_pool_scope_without_changing_whole_profit(self, seeded_db, seeded_client):
        from io import BytesIO
        from openpyxl import load_workbook
        from app.business.orders.router_outputs.detail import _order_details_output
        from app.business.shared.order_detail.view.execution import load_order_execution_detail
        from app.domain.foundation import Pool
        from app.finance.rebates.rebate_create import create_rebate
        from app.settings.auth.session import get_current_user

        default = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
        other = Pool(code="rebate-hidden", name="其他账户", created_by="pytest", updated_by="pytest")
        seeded_db.add(other)
        seeded_db.flush()
        order = create_order(seeded_db, order_type="DG", trade_date=D, actor="pytest", form_extra={"business_responsible_ids": [2]},
                             account_snapshot={"game_account": "rebate-scope"})
        rebate = create_rebate(seeded_db, pool_id=default.id, source_order_id=order.id, amount="12", collected_on=D,
                               actor="pytest", rebate_type="SELL")
        seeded_db.commit()
        visible = CurrentUser.build(id=2, username="operator", roles=["OPERATOR"], owner_scope="SELF", pool_ids=frozenset({default.id}))
        restricted = CurrentUser.build(id=2, username="operator", roles=["OPERATOR"], owner_scope="SELF", pool_ids=frozenset({other.id}))
        assert [item.rebate_no for item in _order_details_output(seeded_db, [order], visible)[0].rebates] == [rebate.rebate_no]
        assert not _order_details_output(seeded_db, [order], restricted)[0].rebates
        visible_detail = load_order_execution_detail(seeded_db, order.id, visible)
        assert visible_detail.finance_summary.rebate_income == Decimal("12.00")
        detail = load_order_execution_detail(seeded_db, order.id, restricted)
        assert not detail.orders[0].rebates and not detail.detail_view.finance_rows
        assert detail.finance_summary is None
        assert not any(event.event_type == "REBATE" for event in detail.orders[0].events)

        app = seeded_client.app
        app.dependency_overrides[get_current_user] = lambda: restricted
        try:
            response = seeded_client.get("/api/orders/export.xlsx", params={"mode": "full", **{"keyword": order.order_no}})
            assert response.status_code == 200, response.text
            # write_only 生成的 xlsx 不写 sheet dimension，read_only 模式下
            # max_row 会是 None；用实际迭代行数判定，兼容流式导出且不误判。
            workbook = load_workbook(BytesIO(response.content), read_only=True)
            for sheet_name in ("资金明细", "返点明细"):
                rows_with_content = [
                    row for row in workbook[sheet_name].iter_rows(values_only=True)
                    if any(cell is not None for cell in row)
                ]
                assert len(rows_with_content) == 1, f"{sheet_name} 应只有表头，实际 {len(rows_with_content)} 行"
        finally:
            app.dependency_overrides.pop(get_current_user, None)

    def test_execution_summary_counts_only_active_rebates_as_income_component(self, seeded_db):
        from app.business.shared.order_detail.view.execution import load_order_execution_detail
        from app.finance.rebates.rebate_create import create_rebate
        from integration.shared.historical_reversal import historical_reversal

        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=D, actor="pytest",
                             account_snapshot={"game_account": "rebate-summary"})
        create_rebate(seeded_db, pool_id=1, source_order_id=order.id, amount="12", collected_on=D,
                      actor="pytest", rebate_type="SELL")
        mistaken = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, amount="7", collected_on=D,
                                actor="pytest", rebate_type="SELL")
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == mistaken.rebate_no))
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
        historical_reversal(seeded_db, flow.id, reversed_on=D, actor="pytest", reason="返点误登记撤销")
        detail = load_order_execution_detail(seeded_db, order.id, DEV_USERS["admin"])
        assert detail.finance_summary.rebate_income == Decimal("12.00")
        assert detail.finance_summary.cashflow_income == Decimal("19.00")
        assert detail.finance_summary.total_income == Decimal("19.00")
        assert detail.finance_summary.total_expense == Decimal("7.00")
        assert detail.finance_summary.net_amount == Decimal("12.00")

    def test_ledger_cards_are_aggregated_by_backend_and_respect_type_filter(self, seeded_client, seeded_db, headers):
        _order(seeded_db)
        installment = _order(seeded_db)
        completed = _order(seeded_db)
        cancelled = _order(seeded_db, order_type="TH")
        installment.status = "INSTALLMENT"
        completed.status = "COMPLETED"
        cancelled.status = "CANCELLED"
        seeded_db.flush()
        result = seeded_client.get("/api/orders/ledger-summary", headers=headers, params={"order_type": "HS"})
        assert result.status_code == 200, result.text
        body = result.json()
        assert body["total_count"] == 3
        assert (body["in_progress_count"], body["completed_count"], body["cancelled_count"]) == (2, 1, 0)
        assert body["type_counts"] == {"HS": 3, "TH": 1}
        assert body["type_total"] == 4
        page = seeded_client.get("/api/orders", headers=headers, params={
            "include_summary": True, "order_type": "HS", "status": "IN_PROGRESS", "limit": 1,
        }).json()
        assert page["summary"] == body
        assert page["total"] == 2 and len(page["items"]) == 1

    def test_exact_order_number_excludes_note_matches(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        other = _order(seeded_db)
        other.note = f"关联 {order.order_no}"
        seeded_db.commit()
        response = seeded_client.get("/api/orders", params={
            "keyword": order.order_no, "order_no": order.order_no, "limit": 1,
        }, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()["total"] == 1
        assert [item["id"] for item in response.json()["items"]] == [order.id]

    def test_keyword_matches_buy_and_sale_prices(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="5432.10", occurred_on=D, actor="pytest")
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="6543.21", occurred_on=D, actor="pytest")
        for keyword in ("5,432.10", "6543.21"):
            response = seeded_client.get("/api/orders", params={"keyword": keyword}, headers=headers)
            assert response.status_code == 200, response.text
            assert [item["id"] for item in response.json()["items"]] == [order.id]

    def test_keyword_matches_consignment_sale_price_not_commission(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db, order_type="DG")
        event, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="200", occurred_on=D, actor="pytest", portion="GROSS")
        event.form_extra = {"sale_amount": "7800.00"}
        seeded_db.flush()
        response = seeded_client.get("/api/orders", params={"keyword": "7,800"}, headers=headers)
        assert response.status_code == 200, response.text
        assert [item["id"] for item in response.json()["items"]] == [order.id]
        assert Decimal(str(response.json()["items"][0]["sale_amount"])) == Decimal("7800")
        # 回库再售必须经重新买入，否则会命中「缺少账号成本」利润守卫；
        # 本用例只验证关键字匹配金额，补一条 BUY 让事件序列合法。
        seeded_db.add(OrderEvent(
            order_id=order.id, event_type="BUY", event_no="EV-AMOUNT-REBUY", is_posted=True,
            amount=Decimal("10"), portion="GROSS", occurred_on=D,
            created_by="pytest", updated_by="pytest",
        ))
        seeded_db.add(OrderEvent(
            order_id=order.id, event_type="SELL", event_no="EV-AMOUNT-SECOND", is_posted=True,
            amount=Decimal("15"), portion="GROSS", occurred_on=D,
            form_extra={"sale_amount": "200.00"}, created_by="pytest", updated_by="pytest",
        ))
        seeded_db.flush()
        response = seeded_client.get("/api/orders", params={"keyword": "8000"}, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()["items"] == []
        response = seeded_client.get("/api/orders", params={"keyword": "200"}, headers=headers)
        assert response.status_code == 200, response.text
        assert [item["id"] for item in response.json()["items"]] == [order.id]
        assert Decimal(str(response.json()["items"][0]["sale_amount"])) == Decimal("200")

    def test_active_order_note_edit_does_not_allow_clearing_trade_date(self, seeded_db):
        order = _order(seeded_db)
        updated = update_order(
            seeded_db, order.id, actor="operator", note="补充客户备注"
        )
        assert updated.note == "补充客户备注"
        with pytest.raises(Validation, match="订单日期不能清空"):
            update_order(
                seeded_db, order.id, actor="operator", trade_date=None
            )
        assert (order.trade_date, order.note) == (D, "补充客户备注")

    def test_posted_order_can_shift_trade_date_and_accounting_dates(self, seeded_db):
        """成交日期放开后：有登记事件的订单也能改日期，事件/资金流水按天数差平移。"""
        order = _order(seeded_db, order_type="DG")
        post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="SELL",
            amount=Decimal("200"),
            occurred_on=D,
            actor="pytest",
            portion="GROSS",
        )
        # 补一条「成交日后第 2 天」的事件，验证平移保留相对时间关系而非统一改日期。
        seeded_db.add(OrderEvent(
            order_id=order.id,
            event_type="DELIVER",
            event_no="EV-SHIFT-01",
            is_posted=False,
            amount=Decimal("0"),
            portion="PRINCIPAL",
            occurred_on=D + timedelta(days=2),
            created_by="pytest",
            updated_by="pytest",
        ))
        seeded_db.flush()
        new_date = D + timedelta(days=5)

        updated = update_order(
            seeded_db, order.id, actor="operator", trade_date=new_date
        )
        assert updated.trade_date == new_date
        events = list(seeded_db.scalars(
            select(OrderEvent).where(OrderEvent.order_id == order.id)
        ).all())
        shifted = {e.event_no: e.occurred_on for e in events}
        assert shifted["EV-SHIFT-01"] == D + timedelta(days=7)
        assert all(value in {new_date, D + timedelta(days=7)} for value in shifted.values())
        flows = list(seeded_db.scalars(
            select(Cashflow).where(Cashflow.order_id == order.id)
        ).all())
        assert flows, "SELL 事件应派生资金流水，用于验证账期联动"
        assert all(f.occurred_on == new_date for f in flows)

        # 只改备注不传日期时不触发平移，日期保持新值。
        unchanged = update_order(
            seeded_db, order.id, actor="operator", note="仅改备注"
        )
        assert unchanged.note == "仅改备注"
        assert unchanged.trade_date == new_date

    def test_order_cancel_requires_no_posted_events(self, seeded_db):
        order = _order(seeded_db)
        cancelled = cancel_order(
            seeded_db, order.id, actor="operator", reason="客户撤单"
        )
        assert cancelled.status == "CANCELLED"

        posted = _order(seeded_db)
        post_event(
            seeded_db, posted.id, pool_id=1, event_type="BUY", amount=Decimal("100"),
            occurred_on=D, actor="pytest"
        )
        with pytest.raises(Validation, match="登记事件"):
            cancel_order(
                seeded_db, posted.id, actor="operator", reason="不能直接取消"
            )

    def test_system_offsale_cancels_dg_order_and_removes_account_from_inventory(self, seeded_db):
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="DG",
            trade_date=D,
            actor="pytest",
            account_snapshot={"game_account": "system-offsale-dg"},
        )
        account = seeded_db.get(Account, order.account_id)
        assert account is not None
        assert account.status == AccountStatus.WAITING.value

        cancelled = cancel_order(
            seeded_db,
            order.id,
            actor="operator",
            reason="代挂结束",
            form_extra_scope="INVOID",
            form_extra={"platform_unlist_scope": "SYSTEM"},
        )

        assert cancelled.status == OrderStatus.CANCELLED.value
        assert account.status == AccountStatus.VOID.value

    def test_order_write_lock_rechecks_owner_and_skips_redundant_admin_read(self, seeded_db):
        from sqlalchemy import update
        from app.domain.trade_models.order import Order

        user = _scoped_user()
        order = _order(seeded_db, owner_id=user.id)
        order_id = order.id
        # 模拟交接后会话仍持有旧负责人。锁后必须刷新，不能沿用首次可见性。
        seeded_db.execute(update(Order).where(Order.id == order_id).values(form_extra={"business_responsible_ids": [1]})
                          .execution_options(synchronize_session=False))
        assert order.business_operator_ids[0] == user.id
        with pytest.raises(NotFound):
            lock_visible_order(seeded_db, order_id, user)
        assert order.business_operator_ids[0] == 1
        with count_selects(seeded_db) as denied, pytest.raises(NotFound):
            lock_visible_order(seeded_db, order_id, user)
        assert not any("FOR UPDATE" in sql for sql, _ in denied)

        seeded_db.expunge(order)
        with count_selects(seeded_db) as queries:
            assert lock_visible_order(seeded_db, order_id, DEV_USERS["admin"]).business_operator_ids[0] == 1
        assert sum(queries.values()) == 1
        assert "FOR UPDATE" in next(iter(queries))[0]

    def test_owner_scope_hides_foreign_orders_even_with_pool_access(self, seeded_db):
        user = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF", pool_ids=frozenset({1}),
        )
        mine = _order(seeded_db, owner_id=9)
        foreign = _order(seeded_db, owner_id=1)
        assert get_order(seeded_db, mine.id, user).id == mine.id
        for order_id in (foreign.id, 999999):
            with pytest.raises(NotFound):
                get_order(seeded_db, order_id, user)
        with pytest.raises(NotFound):
            post_event(
                seeded_db, foreign.id, pool_id=1, event_type="BUY", amount=Decimal("10"),
                occurred_on=D, actor="operator", user=user,
            )
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == foreign.id)) is None

    @pytest.mark.parametrize(("kind", "allowed"), [("HS", {2}), ("TH", set())])
    def test_scoped_user_cannot_post_event_to_foreign_pool(self, seeded_db, kind, allowed):
        order = _order(seeded_db, owner_id=9, order_type=kind)
        scoped = CurrentUser.build(
            id=9,
            username="operator",
            roles=["OPERATOR"],
            owner_scope="SELF",
            pool_ids=frozenset(allowed),
        )
        with pytest.raises(NotFound, match="资金账户不存在"):
            post_event(
                seeded_db,
                order.id,
                event_type="BUY",
                amount=Decimal("10"),
                occurred_on=D,
                actor="operator",
                pool_id=1,
                user=scoped,
            )

    def test_list_orders_filters_and_scope(self, seeded_db):
        mine = _order(seeded_db, owner_id=9)
        _order(seeded_db, order_type="TH", owner_id=1)
        post_event(
            seeded_db, mine.id, pool_id=1, event_type="BUY", amount="100.00",
            occurred_on=D, actor="pytest",
        )

        by_type = list_orders(seeded_db, order_type="HS").orders
        assert [o.id for o in by_type] == [mine.id]
        by_status = list_orders(seeded_db, status="ACTIVE").orders
        assert mine.id in [o.id for o in by_status]  # 创建即 ACTIVE，登记不翻转状态

        scoped = list_orders(seeded_db, user=_scoped_user()).orders
        assert [o.id for o in scoped] == [mine.id]
        # 无 user 不过滤：两张单都可见
        assert len(list_orders(seeded_db).orders) == 2

    def test_order_operator_filters_respect_sale_overrides(self, seeded_db):
        """台账售卖操作人优先显示分润覆盖字段 sell_responsible_ids，无覆盖值回退售出事件操作人。"""
        users = list(seeded_db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.id)).all())
        for user in users[:2]:
            stock = _order(seeded_db, form_extra={"business_responsible_ids": [user.id]})
            assert {item.id for item in list_orders(seeded_db, inventory_operator_ids=[user.id]).orders} == {stock.id}
        # 售出事件操作人是 users[0]，但覆盖字段 sell_responsible_ids 改成 users[1]。
        overridden = _order(seeded_db)
        post_event(seeded_db, overridden.id, pool_id=1, event_type="BUY", amount="80.00", occurred_on=D, actor="pytest")
        post_event(seeded_db, overridden.id, pool_id=1, event_type="SELL", amount="100.00", occurred_on=D, actor="pytest", operator_user_ids=[users[0].id])
        # 分润覆盖发生在售出后，售出时的显式选择会重置旧售出人。
        overridden.form_extra = {**(overridden.form_extra or {}), "sell_responsible_ids": [users[1].id]}
        seeded_db.flush()
        # 无覆盖值：回退售出事件操作人 users[0]。
        plain = _order(seeded_db)
        post_event(seeded_db, plain.id, pool_id=1, event_type="BUY", amount="80.00", occurred_on=D, actor="pytest")
        post_event(seeded_db, plain.id, pool_id=1, event_type="SELL", amount="100.00", occurred_on=D, actor="pytest", operator_user_ids=[users[0].id])

        # 按售出操作人 users[1] 筛选：覆盖字段优先命中。
        assert {order.id for order in list_orders(seeded_db, sale_operator_ids=[users[1].id]).orders} == {overridden.id}
        # 按售出操作人 users[0] 筛选：无覆盖订单回退事件操作人命中，覆盖订单不再命中。
        assert {order.id for order in list_orders(seeded_db, sale_operator_ids=[users[0].id]).orders} == {plain.id}

    def test_list_orders_mine_uses_inventory_or_sale_operator(self, seeded_db):
        users = list(seeded_db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.id)).all())
        inventory_by_me = _order(seeded_db, form_extra={"business_responsible_ids": [users[0].id]})
        sold_by_me = _order(seeded_db, owner_id=users[1].id)
        post_event(
            seeded_db, sold_by_me.id, pool_id=1, event_type="BUY", amount="50.00",
            occurred_on=D, actor="pytest",
        )
        post_event(
            seeded_db, sold_by_me.id, pool_id=1, event_type="SELL", amount="100.00",
            occurred_on=D, actor="operator", operator_user_ids=[users[0].id],
        )
        both_by_me = _order(seeded_db, form_extra={"business_responsible_ids": [users[0].id]})
        post_event(
            seeded_db, both_by_me.id, pool_id=1, event_type="BUY", amount="50.00",
            occurred_on=D, actor="pytest",
        )
        post_event(
            seeded_db, both_by_me.id, pool_id=1, event_type="SELL", amount="100.00",
            occurred_on=D, actor="operator", operator_user_ids=[users[0].id],
        )
        foreign = _order(seeded_db, owner_id=users[1].id)

        operator = CurrentUser.build(
            id=users[0].id, username=users[0].username, roles=["ADMIN"], owner_scope="ALL"
        )
        personal = list_orders(seeded_db, user=operator, mine=True).orders
        personal_ids = {order.id for order in personal}
        assert {inventory_by_me.id, sold_by_me.id, both_by_me.id}.issubset(personal_ids)
        assert foreign.id not in personal_ids

    def test_list_orders_mine_ignores_non_inventory_and_non_sale_operators(self, seeded_db):
        """我的订单只认入库和售出两个操作人，不把其他事件参与人算进来。"""
        users = list(
            seeded_db.scalars(
                select(User).where(User.is_active.is_(True)).order_by(User.id)
            ).all()
        )
        me, other = users[0], users[1]

        buy_by_me = _order(seeded_db, owner_id=other.id)
        post_event(
            seeded_db, buy_by_me.id, pool_id=1, event_type="BUY", amount="80.00",
            occurred_on=D, actor=me.username,
        )
        assigned_as_operator = _order(seeded_db, owner_id=other.id)
        post_event(
            seeded_db, assigned_as_operator.id, pool_id=1, event_type="BUY", amount="90.00",
            occurred_on=D, actor="pytest", operator_user_ids=[me.id],
        )
        foreign = _order(seeded_db, owner_id=other.id)
        post_event(
            seeded_db, foreign.id, pool_id=1, event_type="BUY", amount="70.00",
            occurred_on=D, actor="pytest",
        )
        inventory_by_me = _order(seeded_db, owner_id=other.id, form_extra={"business_responsible_ids": [me.id]})

        operator = CurrentUser.build(
            id=me.id, username=me.username, roles=["OPERATOR"], owner_scope="ALL"
        )
        personal_ids = {
            order.id for order in list_orders(seeded_db, user=operator, mine=True).orders
        }
        assert buy_by_me.id not in personal_ids
        assert assigned_as_operator.id not in personal_ids
        assert inventory_by_me.id in personal_ids
        assert foreign.id not in personal_ids

    def test_order_customer_count_deduplicates_customers_for_mine_orders(self, seeded_db):
        users = list(seeded_db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.id)).all())
        customer_a = create_customer(seeded_db, display_name="客户A", actor=users[0].username)
        customer_b = create_customer(seeded_db, display_name="客户B", actor=users[0].username)
        first = _order(seeded_db, form_extra={"business_responsible_ids": [users[0].id]})
        second = _order(seeded_db, form_extra={"business_responsible_ids": [users[0].id]})
        for order in (first, second):
            seeded_db.add(OrderCustomerRole(order_id=order.id, customer_id=customer_a.id, role="BUYER"))
        seeded_db.add(OrderCustomerRole(order_id=second.id, customer_id=customer_b.id, role="BUYER"))
        seeded_db.flush()
        operator = CurrentUser.build(id=users[0].id, username=users[0].username, roles=["ADMIN"], owner_scope="ALL")
        assert workbench_order_counts(seeded_db, user=operator) == (2, 2, 2)
        filtered = list_customers(seeded_db, user=operator, mine_orders=True, trade_date_from=D, trade_date_to=D)
        assert {customer.id for customer in filtered} == {customer_a.id, customer_b.id}
        assert customer_page(seeded_db, limit=1, user=operator, mine_orders=True, trade_date_from=D, trade_date_to=D)[1] == 2
        assert customer_page(seeded_db, limit=1, user=operator, mine_orders=True, trade_date_from=D + timedelta(days=1), trade_date_to=D + timedelta(days=1))[1] == 0
        other = users[1]
        visible = create_customer(seeded_db, display_name="可见客户", actor=other.username, owner_id=other.id)
        hidden = create_customer(seeded_db, display_name="不可见客户", actor=other.username, owner_id=users[0].id)
        scoped_order = _order(seeded_db, owner_id=other.id, form_extra={"business_responsible_ids": [other.id]})
        seeded_db.add_all([
            OrderCustomerRole(order_id=scoped_order.id, customer_id=visible.id, role="BUYER"),
            OrderCustomerRole(order_id=scoped_order.id, customer_id=hidden.id, role="BUYER"),
        ])
        seeded_db.flush()
        scoped_user = CurrentUser.build(id=other.id, username=other.username, roles=["OPERATOR"], owner_scope="SELF")
        assert workbench_order_counts(seeded_db, user=scoped_user, trade_date_from=D, trade_date_to=D) == (1, 1, 1)
        assert [customer.id for customer in list_customers(seeded_db, user=scoped_user, mine_orders=True, trade_date_from=D, trade_date_to=D)] == [visible.id]
        hidden_order_customer = create_customer(seeded_db, display_name="仅关联越权订单", actor=other.username, owner_id=other.id)
        hidden_order = _order(seeded_db, owner_id=users[0].id, form_extra={"sell_responsible_ids": [other.id]})
        seeded_db.add(OrderCustomerRole(order_id=hidden_order.id, customer_id=hidden_order_customer.id, role="BUYER"))
        seeded_db.flush()
        assert hidden_order.id not in {order.id for order in list_orders(seeded_db, user=scoped_user, mine=True).orders}
        assert workbench_order_counts(seeded_db, user=scoped_user, trade_date_from=D, trade_date_to=D) == (1, 1, 1)
        assert [customer.id for customer in list_customers(seeded_db, user=scoped_user, mine_orders=True, trade_date_from=D, trade_date_to=D)] == [visible.id]

    def test_unbound_historical_order_counts_in_personal_customer_views(self, seeded_client, seeded_db, headers):
        admin = DEV_USERS["admin"]
        customer = create_customer(seeded_db, display_name="未绑定库存的客户", actor="pytest")
        order = create_order(seeded_db, order_type="HS", trade_date=D, actor="pytest", imported_order_no="HS0989",
                             bind_inventory=False, form_extra={"business_responsible_ids": [admin.id]})
        seeded_db.add(OrderCustomerRole(order_id=order.id, customer_id=customer.id, role="BUYER"))
        seeded_db.flush()
        assert order.account_id is None
        dates = {"trade_date_from": D.isoformat(), "trade_date_to": D.isoformat()}
        orders = seeded_client.get("/api/orders", params={**dates, "mine": "true"}, headers=headers)
        customers = seeded_client.get("/api/customers", params={**dates, "mine_orders": "true"}, headers=headers)
        workbench = seeded_client.get("/api/workbench/summary", params={"from": D.isoformat(), "to": D.isoformat()}, headers=headers)
        assert orders.status_code == customers.status_code == workbench.status_code == 200
        assert order.id in {item["id"] for item in orders.json()["items"]}
        assert customer.id in {item["id"] for item in customers.json()["items"]}
        assert workbench.json()["personal_customers"] == customers.json()["total"] == 1

    def test_workbench_customer_list_and_export_match_personal_order_count(self, seeded_client, seeded_db, headers):
        admin = DEV_USERS["admin"]
        customer = create_customer(seeded_db, display_name="当期客户", actor="pytest")
        outside = create_customer(seeded_db, display_name="其他周期客户", actor="pytest")
        for trade_day, party in [(D, customer), (D, customer), (D + timedelta(days=1), outside)]:
            order = _order(seeded_db, trade_date=trade_day, form_extra={"business_responsible_ids": [admin.id]})
            seeded_db.add(OrderCustomerRole(order_id=order.id, customer_id=party.id, role="BUYER"))
        seeded_db.flush()
        params = {"mine_orders": "true", "trade_date_from": D.isoformat(), "trade_date_to": D.isoformat()}
        listing = seeded_client.get("/api/customers", params=params, headers=headers)
        dashboard = seeded_client.get("/api/workbench/summary", params={"from": D.isoformat(), "to": D.isoformat()}, headers=headers)
        assert listing.status_code == dashboard.status_code == 200
        assert listing.json()["total"] == dashboard.json()["personal_customers"] == 1
        assert [item["id"] for item in listing.json()["items"]] == [customer.id]
        exported = seeded_client.get("/api/customers/export.csv", params=params, headers=headers)
        assert exported.status_code == 200
        assert "当期客户" in exported.text and "其他周期客户" not in exported.text
        all_customers = seeded_client.get("/api/customers", params={"mine_orders": "true"}, headers=headers)
        all_dashboard = seeded_client.get("/api/workbench/summary", params={"all_time": "true"}, headers=headers)
        assert all_customers.status_code == 200
        assert all_customers.json()["total"] == all_dashboard.json()["personal_customers"] == 2
        assert seeded_client.get("/api/customers", params={"mine_orders": "true", "trade_date_from": D.isoformat()}, headers=headers).status_code == 422

    def test_list_orders_supports_workbench_date_owner_keyword_filters(
        self, seeded_client, seeded_db, headers
    ):
        mine = _order(seeded_db, owner_id=9, trade_date=date(2026, 10, 3))
        # 2026-10-28 去冗余：订单侧账号关键词走 account_snapshot JSON 检索
        mine.account_snapshot = {"game_account": "workbench-keyword-account"}
        _order(seeded_db, order_type="TH", owner_id=1, trade_date=date(2026, 10, 4))
        seeded_db.flush()

        response = seeded_client.get(
            "/api/orders",
            params={
                "trade_date_from": "2026-10-03",
                "trade_date_to": "2026-10-03",
                "inventory_operator_ids": [9],
                "keyword": "workbench-keyword",
                "limit": 10,
                "offset": 0,
            },
            headers=headers,
        )

        assert response.status_code == 200, response.text
        assert response.json()["total"] == 1
        assert [item["id"] for item in response.json()["items"]] == [mine.id]

    @pytest.mark.parametrize(
        ("keyword", "account", "decoy"),
        [("abc_123", "abc_123", "abcX123"), ("50%", "50%off", "50Xoff")],
    )
    def test_order_keyword_search_treats_wildcards_literally(
        self, seeded_client, seeded_db, headers, keyword, account, decoy,
    ):
        hit = _order(seeded_db, order_type="TH", owner_id=9)
        hit.account_snapshot = {"game_account": account}
        other = _order(seeded_db, order_type="TH", owner_id=9)
        other.account_snapshot = {"game_account": decoy}
        seeded_db.flush()
        response = seeded_client.get("/api/orders", params={"keyword": keyword}, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()["total"] == 1
        assert [item["id"] for item in response.json()["items"]] == [hit.id]


class TestPostEventValidation:
    def test_invalid_portion_rejected_before_event_write(self, seeded_db):
        order = _order(seeded_db)

        with pytest.raises(Validation, match="portion"):
            post_event(
                seeded_db,
                order.id,
                pool_id=1, event_type="BUY",
                amount=Decimal("100"),
                occurred_on=D,
                actor="pytest",
                portion="INVALID",
            )

        assert not seeded_db.scalar(
            select(OrderEvent.id).where(OrderEvent.order_id == order.id)
        )

    def test_invalid_event_type_rejected(self, seeded_db):
        """未知事件及已退役的划转事件均不得过账。"""
        order = _order(seeded_db)
        for event_type in ("BOGUS", "TRANSFER"):
            with pytest.raises(Validation, match="事件类型"):
                post_event(seeded_db, order.id, event_type=event_type, amount="1.00", occurred_on=D, actor="pytest")


    def test_post_event_to_missing_pool_rejected(self, seeded_db):
        order = _order(seeded_db)
        with pytest.raises(NotFound):
            post_event(
                seeded_db, order.id, event_type="BUY", amount="1.00",
                occurred_on=D, actor="pytest", pool_id=999999,
            )


def test_ledger_resolves_all_operators_in_one_read(seeded_db):
    """台账批量翻译入库、售出覆盖、运营和交付人员，保持人员顺序和事件回退。"""
    from app.business.orders.router_outputs.list_payload import order_list_payload

    for uid, name in ((1, "甲"), (2, "乙")):
        seeded_db.get(User, uid).display_name = name
    first, second = _order(seeded_db), _order(seeded_db)
    for order in (first, second):
        post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D, actor="pytest", pool_id=1)
        post_event(seeded_db, order.id, event_type="SELL", amount="150", occurred_on=D, actor="pytest",
                   pool_id=1, operator_user_ids=[1])
    first.form_extra = {"business_responsible_ids": [2, 1], "sell_responsible_ids": [2],
                        "operation_responsible_ids": [1], "delivery_responsible_ids": [2]}
    second.form_extra = {"delivery_responsible_ids": [2], "sell_delivery_responsible_ids": [2, 1]}
    seeded_db.flush()
    with count_selects(seeded_db) as queries:
        rows = order_list_payload(seeded_db, [first, second])
    assert rows[0]["inventory_operator"] == "乙、甲"
    assert [row["sale_operator"] for row in rows] == ["乙", "甲"]
    assert [row["operation_operator"] for row in rows] == ["甲", "乙、甲"]
    assert sum(n for (sql, _), n in queries.items() if "FROM users " in sql) == 1


def test_detail_reuses_loaded_rebate_events_and_operators(seeded_db):
    """同一批订单详情共享事件和流水操作人，返点按本单已过账事件还原业务时刻。"""
    from app.business.orders.router_outputs.detail import _order_details_output
    from app.finance.rebates.rebate_create import create_rebate

    order = _order(seeded_db, order_type="DG")
    seeded_db.get(User, 1).display_name = "经办甲"
    rebate = create_rebate(seeded_db, source_order_id=order.id, amount="12", collected_on=D, pool_id=1,
                           actor="pytest", rebate_type="SELL", operator_user_ids=[1])
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == rebate.rebate_no))
    event.posted_at = datetime(2026, 10, 6, 15, 31, 12)
    rebate.created_at = datetime(2026, 10, 4, 11, 12, 13)
    # 跨过原先每 500 条事件查询一次姓名的边界。
    seeded_db.add_all([
        OrderEvent(order_id=order.id, event_no=f"OP-BATCH-{i}", event_type="OPERATE", occurred_on=D,
                   is_posted=True, operator_user_ids=[1], created_by="pytest", updated_by="pytest")
        for i in range(500)
    ])
    seeded_db.flush()
    with count_selects(seeded_db) as queries:
        detail, = _order_details_output(seeded_db, [order], DEV_USERS["admin"])
    assert detail.rebates[0].collected_at == datetime(2026, 10, 4, 15, 31, 12)
    assert detail.events[0].operator == detail.cashflows[0].operator == "经办甲"
    reads = [sum(n for (sql, _), n in queries.items() if sql.startswith(prefix))
             for prefix in ("SELECT users.id,", "SELECT order_events.id,")]
    assert reads == [1, 1]
    # 两条已入账回指有歧义时沿用登记时刻。缺失回指时才回查创建审计。
    duplicate = OrderEvent(order_id=order.id, event_no="REBATE-DUP", event_type="REBATE", occurred_on=D,
                           source_type="REBATE", source_id=rebate.rebate_no, is_posted=True,
                           created_by="pytest", updated_by="pytest")
    seeded_db.add(duplicate)
    seeded_db.flush()
    assert _order_details_output(seeded_db, [order], DEV_USERS["admin"])[0].rebates[0].collected_at == rebate.created_at
    duplicate.is_posted = False
    event.source_id = None
    seeded_db.flush()
    recovered, = _order_details_output(seeded_db, [order], DEV_USERS["admin"])
    assert recovered.rebates[0].collected_at == datetime(2026, 10, 4, 15, 31, 12)


def test_detail_skips_unreadable_financial_and_installment_rows(seeded_db):
    """仅能查看订单和资金概览时保留业务事件，不加载流水、返点、分期和账户资料。"""
    from app.business.orders.router_outputs.detail import _order_details_output

    order = _order(seeded_db)
    post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D, actor="pytest", pool_id=1)
    user = CurrentUser.build(id=2, username="reader", roles=["CUSTOM_READ"],
                             custom_permissions=frozenset({"order.read", "finance.read"}), pool_ids=frozenset({1}))
    with count_selects(seeded_db) as queries:
        detail, = _order_details_output(seeded_db, [order], user)
    assert detail.events[0].event_type == "BUY" and detail.events[0].pool_id == 1
    assert not detail.cashflows and not detail.rebates and detail.installment is None
    row_queries = ("SELECT cashflow.id,", "SELECT rebate_records.id,", "SELECT installments.id,", "SELECT pools.id,")
    assert not [sql.split(",")[0] for sql, _ in queries if sql.startswith(row_queries)]


def test_ledger_short_page_count_and_empty_overflow(seeded_db):
    """末页不足一页时复用已读条数，翻过末页仍取真实总数。"""
    first, *_ = [_order(seeded_db) for _ in range(3)]
    with count_selects(seeded_db) as reads:
        page = list_orders(seeded_db, limit=2, offset=2)
    assert page.total == 3
    assert [row.id for row in page.orders] == [first.id]
    assert not any("count(orders.id)" in sql for sql, _ in reads)
    assert list_orders(seeded_db, limit=2, offset=4).total == 3
    assert list_orders(seeded_db, limit=2).total == 3
    with count_selects(seeded_db) as reads:
        page = list_orders(seeded_db, limit=2, status="IN_PROGRESS", include_summary=True)
    assert page.total == 3 and len(page.orders) == 2
    assert sum("count(orders.id)" in sql for sql, _ in reads) == 1
    assert list_orders(seeded_db, limit=2, offset=4, include_summary=True).total == 3
    assert list_orders(seeded_db, limit=2, status="COMPLETED", include_summary=True).total == 0


def test_ledger_batches_account_and_outbound(seeded_db):
    """已售订单账号和出库时间一起取，进行中代挂不查询利润核算日期。"""
    from app.business.orders.router_outputs.list_payload import order_list_payload

    sold = _order(seeded_db)
    post_event(seeded_db, sold.id, event_type="BUY", amount="100", occurred_on=D, actor="pytest", pool_id=1)
    post_event(seeded_db, sold.id, event_type="SELL", amount="150", occurred_on=D, actor="pytest", pool_id=1)
    active = _order(seeded_db, order_type="DG")
    seeded_db.flush()
    with count_selects(seeded_db) as reads:
        rows = order_list_payload(seeded_db, [sold, active])
    assert rows[0]["outbound_at"].date() == D
    assert rows[0]["account_game_account"] is not None
    assert rows[1]["consignment_profit_recognition_date"] is None
    assert not any("final_cancellation" in sql for sql, _ in reads)
    assert not any(sql.startswith("SELECT stocks.id, stocks.stock_no") for sql, _ in reads)
