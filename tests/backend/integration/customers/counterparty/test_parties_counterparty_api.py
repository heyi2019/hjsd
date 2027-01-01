"""PARTY-01 parties 客户/合作方契约测试（CUS-01 / BAS-02-05 / BAS-04）。

与 test_parties.py 的分工：既有文件已覆盖编号域、联系方式原值输出、停用/合并参与方校验、
合并迁移主路径、字段停用保留历史值、以及创建客户/合作方/字段端点；
本文件补建单必填校验、查重空条件、查询三过滤+作用域、
客户更新（含已合并冲突与联系方式审计分流）、状态机 MERGED 守卫、
合并同源/已合并/重复角色去重、合作方查询与更新、字段定义三项校验与停用过滤、
表单扩展字段覆写，以及 7 个未测路由端点。
"""
from __future__ import annotations

from datetime import date
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser
from app.domain.enums import (
    AuditAction,
    CounterpartyStatus,
    CustomerStatus)
from app.domain.foundation import AuditLog
from app.domain.parties import (
    OrderCounterpartyRole)
from app.business.installments.creation import create as inst_create
from app.business.orders.creation.create import create_order
from app.customers.counterparty.counterparties import (
    create_counterparty,
    get_counterparty,
    set_counterparty_status,
    update_counterparty,
)
from app.customers.counterparty.counterparty_queries import list_counterparties
from app.customers.profiles.customer_ops.writes import create_customer

CUSTOMERS = "/api/customers"
COUNTERPARTIES = "/api/counterparties"


def _scoped_user() -> CurrentUser:
    """非 admin、SELF 作用域用户（可见集只有自己）。"""
    return CurrentUser.build(
        id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
    )

def _customer(seeded_db, name: str, **kwargs):
    return create_customer(seeded_db, display_name=name, actor="pytest", **kwargs)

def _audit_actions(seeded_db, action: AuditAction) -> list[str]:
    rows = seeded_db.scalars(
        select(AuditLog).where(AuditLog.action == action.value)
    ).all()
    return [row.entity_id for row in rows]

class TestCounterpartyGuards:
    def test_custom_counterparty_type_is_available_to_orders(self, seeded_client, seeded_db, headers):
        from app.settings.field_definitions.catalog_seed import seed_catalog
        from app.customers.counterparty.counterparties import assert_counterparty_usable
        seed_catalog(seeded_db, actor="pytest")
        seeded_db.commit()
        created = seeded_client.post("/api/option-sets/COUNTERPARTY_TYPE/items", headers=headers,
                                     json={"label": "合作商"})
        assert created.status_code == 201, created.text
        option = next(item for item in created.json()["options"] if item["label"] == "合作商")
        party = seeded_client.post(COUNTERPARTIES, headers=headers, json={"display_name": "新合作商", "type": option["value"]})
        assert party.status_code == 201, party.text
        party_id = party.json()["id"]
        assert assert_counterparty_usable(seeded_db, party_id).id == party_id
        choices = seeded_client.get(f"{COUNTERPARTIES}/options", headers=headers)
        assert any(item["id"] == party_id for item in choices.json())
        from app.business.orders.participant_schema import CounterpartyDraftInput
        from app.business.orders.participants import resolve_counterparty
        admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
        selected = CounterpartyDraftInput(display_name="新合作商", type="PEER", role="PEER",
                                          resolution={"action": "USE", "record_id": party_id})
        assert resolve_counterparty(seeded_db, selected, admin, update_contacts=True) == party_id
        order = create_order(seeded_db, order_type="TH", trade_date=date(2026, 10, 4), actor="pytest",
                             account_snapshot={"game_account": "custom-counterparty-order", "game_type": "fixture-game",
                                               "channel_region": "fixture-channel", "game_password": "fixture-password"},
                             counterparty_roles=[(party_id, "PEER")], form_extra={"business_responsible_ids": [1]})
        assert order.id > 0
        seeded_db.commit()
        url = "/api/option-sets/COUNTERPARTY_TYPE"
        snapshot = seeded_client.get(url, headers=headers).json()
        assert option["value"] in snapshot["used_values"]
        removed = [item for item in snapshot["options"] if item["value"] != option["value"]]
        result = seeded_client.put(url, headers=headers, json={"options": removed, "expected_options": snapshot["options"]})
        assert result.status_code in (400, 409, 422)
        disabled = [{**item, "disabled": True} if item["value"] == option["value"] else item for item in snapshot["options"]]
        assert seeded_client.put(url, headers=headers, json={"options": disabled, "expected_options": snapshot["options"]}).status_code == 200
        choices = seeded_client.get(f"{COUNTERPARTIES}/options", headers=headers)
        assert all(item["id"] != party_id for item in choices.json())
        with pytest.raises(Validation):
            assert_counterparty_usable(seeded_db, party_id)
    def test_order_counterparty_role_is_constrained_in_database(self, seeded_db):
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 10, 4), actor="pytest"
        )
        counterparty = create_counterparty(
            seeded_db, display_name="同行A", type="PEER", actor="pytest"
        )
        seeded_db.add(
            OrderCounterpartyRole(
                order_id=order.id,
                counterparty_id=counterparty.id,
                role="INVALID",
            )
        )
        with pytest.raises(IntegrityError):
            seeded_db.flush()
        seeded_db.rollback()

    def test_empty_display_name_rejected(self, seeded_db):
        with pytest.raises(Validation) as exc:
            create_counterparty(
                seeded_db, display_name="  ", type="PEER", actor="pytest"
            )
        assert "合作方名称必填" in str(exc.value)

    def test_counterparty_active_must_be_boolean_in_service(self, seeded_db):
        peer = create_counterparty(
            seeded_db, display_name="布尔状态校验", type="PEER", actor="pytest"
        )
        with pytest.raises(Validation, match="active 必须为布尔值"):
            set_counterparty_status(
                seeded_db, peer.id, "false", actor="pytest"
            )
        seeded_db.commit()
        seeded_db.refresh(peer)
        assert peer.status == CounterpartyStatus.ACTIVE.value

    def test_list_filters_by_type_and_status(self, seeded_db):
        peer = create_counterparty(
            seeded_db, display_name="同行A", type="PEER", actor="pytest"
        )
        supplier = create_counterparty(
            seeded_db, display_name="供货方B", type="SUPPLIER", actor="pytest"
        )
        set_counterparty_status(seeded_db, supplier.id, False, actor="pytest")

        by_type = list_counterparties(seeded_db, type="PEER", limit=10)
        assert [p.id for p in by_type] == [peer.id]
        by_status = list_counterparties(
            seeded_db, status=CounterpartyStatus.ACTIVE.value, limit=10
        )
        assert [p.id for p in by_status] == [peer.id]


    def test_counterparty_page_query_filters_by_created_by(self, seeded_client, seeded_db):
        mine = create_counterparty(
            seeded_db, display_name="接口创建人甲", type="PEER", actor="alice"
        )
        create_counterparty(
            seeded_db, display_name="接口创建人乙", type="SUPPLIER", actor="bob"
        )

        response = seeded_client.get(
            f"{COUNTERPARTIES}/page",
            params=[("created_by", "alice")],
            headers={"X-Dev-User": "admin"},
        )

        assert response.status_code == 200, response.text
        assert response.json()["total"] == 1
        assert response.json()["items"][0]["id"] == mine.id

    def test_counterparty_page_search_filters_before_pagination_and_counts(self, seeded_client, seeded_db):
        create_counterparty(seeded_db, display_name="搜索同行甲", type="PEER", actor="pytest", phone="13712345678")
        create_counterparty(seeded_db, display_name="搜索同行乙", type="PEER", actor="pytest")
        create_counterparty(seeded_db, display_name="其他合作方", type="PEER", actor="pytest")
        response = seeded_client.get(f"{COUNTERPARTIES}/page", params={"keyword": "搜索同行", "limit": 1}, headers={"X-Dev-User": "admin"})
        assert response.status_code == 200, response.text
        assert response.json()["total"] == 2
        assert len(response.json()["items"]) == 1
        response = seeded_client.get(f"{COUNTERPARTIES}/page", params={"keyword": "13712345678"}, headers={"X-Dev-User": "admin"})
        assert response.json()["total"] == 1
        assert response.json()["items"][0]["display_name"] == "搜索同行甲"

    def test_counterparty_options_limit_search_and_exact_name_by_type_and_status(self, seeded_client, seeded_db):
        from app.domain.parties import Counterparty

        seeded_db.add_all([
            Counterparty(counterparty_no=f"CPX{index:04d}", display_name=f"渠道相似{index:02d}", type="PLATFORM")
            for index in range(25)
        ])
        exact = Counterparty(counterparty_no="CPXEXACT", display_name="渠道", type="PLATFORM", wechat="studio1234")
        same_name = Counterparty(counterparty_no="CPXDUP", display_name="渠道", type="PLATFORM")
        seeded_db.add_all([exact, same_name, Counterparty(counterparty_no="CPXOTHER", display_name="渠道", type="PEER"),
                           Counterparty(counterparty_no="CPXINACTIVE", display_name="渠道", type="PLATFORM", status="DISABLED")])
        seeded_db.flush()
        headers = {"X-Dev-User": "admin"}
        options = seeded_client.get(f"{COUNTERPARTIES}/options", params={"type": "PLATFORM", "keyword": "渠道"}, headers=headers)
        assert options.status_code == 200, options.text
        assert len(options.json()) == 20
        assert exact.id not in {row["id"] for row in options.json()}
        match = seeded_client.get(f"{COUNTERPARTIES}/options", params={"type": "PLATFORM", "keyword": "渠道", "exact": "true"}, headers=headers)
        assert match.status_code == 200, match.text
        assert match.json() == [{"id": exact.id, "counterparty_no": "CPXEXACT", "display_name": "渠道"},
                                {"id": same_name.id, "counterparty_no": "CPXDUP", "display_name": "渠道"}]
        hints = seeded_client.get(
            f"{COUNTERPARTIES}/options",
            params={"type": "PLATFORM", "keyword": "渠道", "exact": True, "include_contact_hint": True},
            headers=headers,
        )
        assert hints.status_code == 200, hints.text
        assert hints.json() == [
            {**match.json()[0], "contact_hint": "微信 ····1234",
             "revision": seeded_client.get(f"{COUNTERPARTIES}/{exact.id}", headers=headers).json()["revision"]},
            {**match.json()[1], "contact_hint": None,
             "revision": seeded_client.get(f"{COUNTERPARTIES}/{same_name.id}", headers=headers).json()["revision"]},
        ]
        literal = seeded_client.get(f"{COUNTERPARTIES}/options", params={"type": "PLATFORM", "keyword": "%"}, headers=headers)
        assert literal.json() == []

    def test_counterparty_options_across_types_rank_full_number_before_name_matches(self, seeded_client, seeded_db, headers):
        from app.domain.parties import Counterparty

        disabled = Counterparty(counterparty_no="CP0015", display_name="cp0016", type="PEER", status="DISABLED")
        seeded_db.add(disabled)
        seeded_db.add_all([
            Counterparty(counterparty_no=f"CP{index:04d}", display_name=f"cp0016 渠道 {index}", type="SUPPLIER")
            for index in range(20, 45)
        ])
        exact = Counterparty(counterparty_no="CP0016", display_name="平台甲", type="PLATFORM")
        seeded_db.add(exact)
        seeded_db.flush()
        options = seeded_client.get(f"{COUNTERPARTIES}/options", params={"keyword": "cp0016"}, headers=headers)
        assert options.status_code == 200, options.text
        rows = options.json()
        assert len(rows) == 20
        assert rows[0] == {"id": exact.id, "counterparty_no": "CP0016", "display_name": "平台甲"}
        assert disabled.id not in {row["id"] for row in rows}

    def test_get_counterparty_notfound(self, seeded_db):
        with pytest.raises(NotFound):
            get_counterparty(seeded_db, 999999)


    @pytest.mark.parametrize("new_type", [None, "", "UNKNOWN", "SUPPLIER"])
    def test_update_counterparty_rejects_invalid_or_disabled_type(self, seeded_db, new_type):
        from app.domain.options import OptionSet
        peer = create_counterparty(seeded_db, display_name="原档案", type="PEER", actor="pytest")
        options = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "COUNTERPARTY_TYPE"))
        if options is None:
            options = OptionSet(code="COUNTERPARTY_TYPE", label="合作方类型", options=[])
            seeded_db.add(options)
        options.options = [{"value": "PEER", "label": "同行"},
                           {"value": "SUPPLIER", "label": "供货方", "disabled": True}]
        seeded_db.flush()
        with pytest.raises(Validation):
            update_counterparty(seeded_db, peer.id, actor="pytest", type=new_type, display_name="不应保存")
        assert peer.type == "PEER"
        assert peer.display_name == "原档案"

    def test_update_counterparty_retains_disabled_current_type(self, seeded_db):
        from app.domain.options import OptionSet
        peer = create_counterparty(seeded_db, display_name="历史档案", type="PEER", actor="pytest")
        options = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "COUNTERPARTY_TYPE"))
        if options is None:
            options = OptionSet(code="COUNTERPARTY_TYPE", label="合作方类型", options=[])
            seeded_db.add(options)
        options.options = [{"value": "PEER", "label": "同行", "disabled": True},
                           {"value": "CUSTOM", "label": "合作商"}]
        seeded_db.flush()
        update_counterparty(seeded_db, peer.id, actor="pytest", type="PEER", note="保留历史类型")
        assert peer.type == "PEER"
        update_counterparty(seeded_db, peer.id, actor="pytest", type="CUSTOM")
        assert peer.type == "CUSTOM"

    def test_counterparty_update_validates_all_fields_before_mutating(self, seeded_db):
        peer = create_counterparty(
            seeded_db, display_name="原合作方", type="PEER", actor="pytest"
        )

        with pytest.raises(Validation, match="合作方更新字段不受支持"):
            update_counterparty(
                seeded_db,
                peer.id,
                actor="operator",
                display_name="不应保存的新合作方",
                unsupported_field="invalid",
            )

        seeded_db.commit()
        seeded_db.refresh(peer)
        assert peer.display_name == "原合作方"
        assert peer.updated_by == "pytest"

class TestPartiesApi:
    def test_list_customers_endpoint(self, seeded_client, seeded_db, headers):
        customer = _customer(seeded_db, "阿甲", phone="13800001111")
        response = seeded_client.get(
            CUSTOMERS, params={"keyword": "阿甲"}, headers=headers
        )
        assert response.status_code == 200, response.text
        assert response.json()["items"][0]["phone"] == "13800001111"
        assert response.json()["items"][0]["id"] == customer.id
        assert response.json()["items"][0]["order_roles"] == []
        assert response.json()["items"][0]["active_order_count"] == 0

    def test_customer_detail_endpoint_returns_four_tabs(self, seeded_client, seeded_db, headers):
        customer = _customer(seeded_db, "详情接口客户", owner_id=9)
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="TH",
            trade_date=date(2026, 10, 12),
            customer_roles=[(customer.id, "BUYER")],
            actor="pytest",
        )
        inst_create.create_installment(
            seeded_db,
            order_id=order.id,
            contract_type="PICKUP_SALE",
            principal=300,
            down_payment=100,
            periods=1,
            per_period=200,
            first_due_on=date(2026, 10, 12),
            actor="pytest",
        )

        response = seeded_client.get(
            f"{CUSTOMERS}/{customer.id}/detail", headers=headers
        )

        assert response.status_code == 200, response.text
        body = response.json()
        assert set(body) == {"customer", "overview", "business", "installments", "audit"}
        assert body["customer"]["id"] == customer.id
        assert body["business"][0]["order_no"] == order.order_no
        assert body["installments"][0]["total_receivable"] == "300.00"

    def test_update_customer_endpoint(self, seeded_client, seeded_db, headers):
        customer = _customer(seeded_db, "阿甲")
        response = seeded_client.patch(
            f"{CUSTOMERS}/{customer.id}",
            json={"expected_revision": seeded_client.get(f"{CUSTOMERS}/{customer.id}", headers=headers).json()["revision"],
                  "display_name": "阿甲2", "note": "回头客"},
            headers=headers,
        )
        assert response.status_code == 200, response.text
        assert response.json()["display_name"] == "阿甲2"

    def test_update_customer_status_endpoint(self, seeded_client, seeded_db, headers):
        customer = _customer(seeded_db, "阿甲")
        response = seeded_client.patch(
            f"{CUSTOMERS}/{customer.id}/status",
            json={"status": "DISABLED", "expected_revision": seeded_client.get(
                f"{CUSTOMERS}/{customer.id}", headers=headers).json()["revision"]},
            headers=headers,
        )
        assert response.status_code == 200, response.text
        assert response.json()["status"] == CustomerStatus.DISABLED.value

    def test_merge_customer_endpoint(self, seeded_client, seeded_db, headers, merge_payload):
        source = _customer(seeded_db, "源")
        target = _customer(seeded_db, "目标")
        response = seeded_client.post(
            f"{CUSTOMERS}/{source.id}/merge",
            json=merge_payload(source.id, target.id, "同一微信"),
            headers=headers,
        )
        assert response.status_code == 200, response.text
        assert response.json()["id"] == target.id


    def test_list_counterparties_page_endpoint(self, seeded_client, seeded_db, headers):
        peer = create_counterparty(
            seeded_db, display_name="分页同行", type="PEER", actor="pytest"
        )
        response = seeded_client.get(
            f"{COUNTERPARTIES}/page",
            params={"type": "PEER", "limit": 10, "offset": 0},
            headers=headers,
        )
        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload["total"] == 1
        assert payload["limit"] == 10
        assert payload["offset"] == 0
        assert [item["counterparty_no"] for item in payload["items"]] == [
            peer.counterparty_no
        ]

    def test_update_counterparty_endpoint(self, seeded_client, seeded_db, headers):
        peer = create_counterparty(
            seeded_db, display_name="同行A", type="PEER", actor="pytest"
        )
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 10, 4), actor="pytest")
        relation = OrderCounterpartyRole(order_id=order.id, counterparty_id=peer.id, role="PEER")
        seeded_db.add(relation)
        seeded_db.flush()
        response = seeded_client.patch(
            f"{COUNTERPARTIES}/{peer.id}", json={"expected_revision": seeded_client.get(f"{COUNTERPARTIES}/{peer.id}", headers=headers).json()["revision"],
            "display_name": "同行A2", "note": "长期合作", "type": "SUPPLIER", "phone": None}, headers=headers
        )
        assert response.status_code == 200, response.text
        assert response.json()["display_name"] == "同行A2"
        assert response.json()["note"] == "长期合作"
        assert response.json()["type"] == "SUPPLIER"
        assert response.json()["counterparty_no"] == peer.counterparty_no
        audit = seeded_db.scalars(select(AuditLog).where(
            AuditLog.action == AuditAction.CUSTOMER_UPDATE.value,
            AuditLog.entity_id == peer.counterparty_no)).all()[-1]
        assert audit.before_json["type"] == "PEER"
        assert audit.after_json["type"] == "SUPPLIER"
        seeded_db.refresh(relation)
        assert relation.role == "PEER"
        assert relation.counterparty_id == peer.id


class TestCounterpartyMerge:
    def test_counterparty_merge_rejects_oversized_target(self, seeded_client, seeded_db, headers, merge_payload):
        """越界的合作方合并目标编号须在查询前拒绝，档案和审计保持不变。"""
        source, target = [create_counterparty(seeded_db, display_name=name, type="PEER", actor="pytest")
                          for name in ("来源同行", "目标同行")]
        body = merge_payload(source.id, target.id, "重复同行", counterparty=True)
        url = f"{COUNTERPARTIES}/{source.id}/merge"
        rejected = seeded_client.post(url, headers=headers, json={**body, "target_counterparty_id": 2147483648})
        assert rejected.status_code == 422, rejected.text
        seeded_db.refresh(source)
        assert source.status == "ACTIVE" and source.merged_into_id is None
        assert not _audit_actions(seeded_db, AuditAction.COUNTERPARTY_MERGE)
        assert seeded_client.post(url, headers=headers, json=body).status_code == 200

    def test_merge_preserves_deposits_and_deduplicates_order_roles(self, seeded_client, seeded_db, headers, merge_payload):
        from app.domain.foundation import Pool
        from app.domain.trade_models.deposit_rebate import Deposit
        from app.customers.counterparty.counterparties import assert_counterparty_usable

        source, target = [create_counterparty(seeded_db, display_name=name, type="PEER", actor="pytest")
                          for name in ("同行旧档", "同行主档")]
        orders = [create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 10, day), actor="pytest")
                  for day in (1, 2)]
        for order, party in [(orders[0], source), (orders[0], target), (orders[1], source)]:
            seeded_db.add(OrderCounterpartyRole(order_id=order.id, counterparty_id=party.id, role="PEER"))
        pool_id = seeded_db.scalar(select(Pool.id).limit(1))
        for ledger in ("BUSINESS", "STUDIO"):
            seeded_db.add(Deposit(pool_id=pool_id, counterparty_id=source.id, paid_amount=100,
                                  ledger_type=ledger, paid_on=date(2026, 10, 1), created_by="pytest"))
        seeded_db.commit()
        url = f"{COUNTERPARTIES}/{source.id}"
        payload = merge_payload(source.id, target.id, "同一同行重复建档", counterparty=True)
        result = seeded_client.post(f"{url}/merge", headers=headers, json=payload)
        assert result.status_code == 200, result.text
        assert result.json()["id"] == target.id
        seeded_db.expire_all()
        detail = seeded_client.get(url, headers=headers).json()
        assert detail["status"] == "MERGED" and detail["merged_into_no"] == target.counterparty_no
        assert detail["merged_into_id"] == target.id
        assert [row["id"] for row in seeded_client.get(f"{COUNTERPARTIES}/page?status=MERGED", headers=headers).json()["items"]] == [source.id]
        assert source.id not in {row["id"] for row in seeded_client.get(f"{COUNTERPARTIES}/options", headers=headers).json()}
        roles = seeded_db.scalars(select(OrderCounterpartyRole).where(
            OrderCounterpartyRole.counterparty_id.in_([source.id, target.id]))).all()
        assert sorted((r.order_id, r.counterparty_id, r.role) for r in roles) == [(o.id, target.id, "PEER") for o in orders]
        deposits = seeded_db.scalars(select(Deposit).where(Deposit.counterparty_id == target.id)).all()
        assert sorted((d.ledger_type, d.paid_amount) for d in deposits) == [("BUSINESS", 100), ("STUDIO", 100)]
        assert _audit_actions(seeded_db, AuditAction.COUNTERPARTY_MERGE) == [source.counterparty_no]
        with pytest.raises(Validation):
            assert_counterparty_usable(seeded_db, source.id)
        assert seeded_client.post(f"{url}/merge", headers=headers, json=payload).status_code in (400, 409, 422)
        assert seeded_client.patch(f"{url}/status?active=true", headers=headers).status_code in (400, 409, 422)
        assert seeded_client.patch(url, headers=headers, json={"display_name": "误改"}).status_code in (400, 409, 422)

    def test_reject_invalid_merge_targets_and_blank_reason(self, seeded_client, seeded_db, headers, merge_payload):
        source, target, other = [create_counterparty(seeded_db, display_name=name, type=kind, actor="pytest")
                                 for name, kind in (("甲", "PEER"), ("乙", "PEER"), ("丙", "SUPPLIER"))]
        seeded_db.commit()
        url = f"{COUNTERPARTIES}/{source.id}/merge"
        def merge(to, reason="重复"):
            return seeded_client.post(url, headers=headers, json=merge_payload(source.id, to.id, reason, counterparty=True))
        assert merge(source).status_code in (400, 422)
        assert merge(other).status_code in (400, 422)
        assert merge(target, "  ").status_code == 422
        disabled = seeded_client.patch(f"{COUNTERPARTIES}/{target.id}/status?active=false", headers=headers,
                                       json={"expected_revision": seeded_client.get(f"{COUNTERPARTIES}/{target.id}", headers=headers).json()["revision"]})
        assert disabled.json()["status"] == "DISABLED"
        assert merge(target).status_code in (400, 422)
        seeded_db.refresh(source)
        assert source.status == "ACTIVE" and source.merged_into_id is None
        assert not _audit_actions(seeded_db, AuditAction.COUNTERPARTY_MERGE)


@pytest.mark.db
def test_counterparty_by_number_returns_original_detail(seeded_client, seeded_db, headers):
    party = create_counterparty(seeded_db, display_name="审计合作方", type="PEER", actor="pytest")
    seeded_db.commit()
    exact = seeded_client.get(f"{COUNTERPARTIES}/by-number/{party.counterparty_no}", headers=headers)
    detail = seeded_client.get(f"{COUNTERPARTIES}/{party.id}", headers=headers)
    assert exact.status_code == 200
    assert exact.json() == detail.json()
    assert seeded_client.get(f"{COUNTERPARTIES}/by-number/{party.counterparty_no[:-1]}", headers=headers).status_code == 404
