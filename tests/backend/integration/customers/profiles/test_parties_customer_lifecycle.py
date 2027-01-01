"""PARTY-01 parties 客户/合作方契约测试（CUS-01 / BAS-02-05 / BAS-04）。

与 test_parties.py 的分工：既有文件已覆盖编号域、联系方式原值输出、停用/合并参与方校验、
合并迁移主路径、字段停用保留历史值、以及创建客户/合作方/字段端点；
本文件补建单必填校验、查重空条件、查询三过滤+作用域、
客户更新（含已合并冲突与联系方式审计分流）、状态机 MERGED 守卫、
合并同源/已合并/重复角色去重、合作方查询与更新、字段定义三项校验与停用过滤、
表单扩展字段覆写，以及 7 个未测路由端点。
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
import re
import pytest
from sqlalchemy import event, select

from app.shared.audit import record_audit
from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.enums import (
    AuditAction,
    CustomerStatus,
    ScheduleStatus)
from app.domain.foundation import AuditLog
from app.domain.users import User
from app.domain.wechat import WechatConversation, WechatConversationCustomer
from app.domain.parties import (
    OrderCustomerRole)
from app.domain.trade_models.installment import InstallmentSchedule
from app.domain.trade_models.order import OrderEvent
from app.domain.trade_models.form_config import OrderFormField
from app.business.installments.creation import create as inst_create
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.inventory.account_create import create_account
from app.customers.counterparty.counterparties import (
    create_counterparty,
    update_counterparty)
from app.customers.profiles.customer_detail import get_customer_activity_summary, get_customer_detail
from app.customers.profiles.customer_merge import duplicate_candidates, merge_customers
from app.customers.profiles.customer_ops.queries import get_customer, list_customers
from app.customers.profiles.customer_ops.status import set_customer_status
from app.customers.profiles.customer_ops.writes import create_customer, update_customer
from app.shared.forms.form_values import set_extra_values

CUSTOMERS = "/api/customers"
COUNTERPARTIES = "/api/counterparties"


def _scoped_user() -> CurrentUser:
    """非 admin、SELF 作用域用户（可见集只有自己）。"""
    return CurrentUser.build(
        id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
    )

def _customer(seeded_db, name: str, **kwargs):
    return create_customer(seeded_db, display_name=name, actor="pytest", **kwargs)


def _link_wechat(db, customer, source, *, account="wxid_Staff", owner_id=9, kind="PRIVATE"):
    conversation = WechatConversation(
        owner_id=owner_id, account=account, source_id=source, name="会话备注", kind=kind,
    )
    db.add(conversation)
    db.flush()
    db.add(WechatConversationCustomer(conversation_id=conversation.id, customer_id=customer.id))
    db.flush()
    return conversation


def _audit_actions(seeded_db, action: AuditAction) -> list[str]:
    rows = seeded_db.scalars(
        select(AuditLog).where(AuditLog.action == action.value)
    ).all()
    return [row.entity_id for row in rows]


def test_consignment_offsale_profit_is_shared_by_customer_and_counterparty(seeded_db, seeded_client):
    from uuid import uuid4
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.core.security import DEV_USERS
    from app.customers.counterparty.counterparty_detail import get_counterparty_detail
    from app.finance.cashflow.writes.create import create_cashflow

    customer = _customer(seeded_db, "代挂客户")
    counterparty = create_counterparty(seeded_db, display_name="代挂平台", type="PLATFORM", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         customer_roles=[(customer.id, "CONSIGNOR")], counterparty_roles=[(counterparty.id, "PLATFORM")],
                         account_snapshot={"game_account": "customer-offsale-profit"})
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1),
                    actor="pytest", direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="100")
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=date(2026, 11, 1),
                    actor="pytest", direction="OUT", category="OTHER", accounting_attribute="OTHER_EXPENSE", amount="20")
    assert get_customer_detail(seeded_db, customer.id)["overview"]["cumulative_profit"] == 0
    assert get_counterparty_detail(seeded_db, counterparty.id)["overview"]["cumulative_profit"] == 0
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=date(2026, 12, 3), unlisted_at="2026-12-03T12:00")
    inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.flush()
    assert get_customer_detail(seeded_db, customer.id)["overview"]["cumulative_profit"] == Decimal("80")
    assert get_counterparty_detail(seeded_db, counterparty.id)["overview"]["cumulative_profit"] == Decimal("80")
    customer_rows = seeded_client.get(CUSTOMERS, headers={"X-Dev-User": "admin"}).json()["items"]
    counterparty_rows = seeded_client.get(f"{COUNTERPARTIES}/page", headers={"X-Dev-User": "admin"}).json()["items"]
    assert Decimal(next(row["cumulative_profit"] for row in customer_rows if row["id"] == customer.id)) == Decimal("80")
    assert Decimal(next(row["cumulative_profit"] for row in counterparty_rows if row["id"] == counterparty.id)) == Decimal("80")
    import csv
    import io
    exported = seeded_client.get(f"{CUSTOMERS}/export.csv", headers={"X-Dev-User": "admin"})
    assert exported.status_code == 200
    rows = csv.DictReader(io.StringIO(exported.content.decode("utf-8-sig")))
    assert Decimal(next(row["累计利润"] for row in rows if row["名字"] == "代挂客户")) == Decimal("80")

class TestCreateCustomerGuards:

    def test_extra_values_require_object_with_string_keys(self, seeded_db):
        with pytest.raises(Validation, match="表单扩展字段值必须为对象"):
            create_customer(
                seeded_db,
                display_name="表单扩展字段结构错误",
                actor="pytest",
                extra_values=["not-an-object"],
            )
        with pytest.raises(Validation, match="表单扩展字段键必须为非空字符串"):
            create_customer(
                seeded_db,
                display_name="表单扩展字段键错误",
                actor="pytest",
                extra_values={1: "value"},
            )

    def test_customer_owner_must_exist(self, seeded_db):
        with pytest.raises(Validation, match="客户负责人不存在"):
            create_customer(
                seeded_db, display_name="负责人校验", actor="pytest", owner_id=999999
            )

    def test_create_names_reject_non_text_values(self, seeded_db):
        with pytest.raises(Validation, match="称呼/昵称必填"):
            create_customer(seeded_db, display_name=123, actor="pytest")
        with pytest.raises(Validation, match="称呼/昵称必填"):
            create_customer(seeded_db, display_name="   ", actor="pytest")
        with pytest.raises(Validation, match="合作方名称必填"):
            create_counterparty(
                seeded_db, display_name=123, type="PEER", actor="pytest"
            )

    def test_duplicate_candidates_without_conditions_returns_empty(self, seeded_db):
        # 150：无任何联系方式入参 → 直接返回空候选，不查库
        assert duplicate_candidates(seeded_db) == []

    def test_duplicate_candidates_reject_non_text_contact_values(self, seeded_db):
        with pytest.raises(Validation, match="联系方式必须为文本"):
            duplicate_candidates(seeded_db, phone=123)

    def test_scoped_user_cannot_assign_created_customer_to_other_owner(
        self, seeded_client, seeded_db
    ):
        user = _scoped_user()
        response = seeded_client.post(
            CUSTOMERS,
            json={"display_name": "归属测试", "owner_id": 1},
            headers={"Authorization": f"Bearer {build_access_token(user)}"},
        )
        assert response.status_code == 201, response.text
        assert response.json()["customer"]["owner_id"] == user.id

    def test_duplicate_candidates_respect_owner_scope(
        self, seeded_client, seeded_db
    ):
        other = _customer(
            seeded_db, "他人同名联系方式", wechat="wx-scope", owner_id=1
        )
        user = _scoped_user()
        response = seeded_client.post(
            CUSTOMERS,
            json={"display_name": "我的客户", "wechat": "wx-scope"},
            headers={"Authorization": f"Bearer {build_access_token(user)}"},
        )

        assert response.status_code == 201, response.text
        assert all(
            item["customer_id"] != other.id
            for item in response.json()["duplicate_candidates"]
        )

class TestListAndGetCustomers:
    def test_profile_uid_respects_wechat_team_and_all_without_expanding_customer_scope(self, seeded_db):
        """档案 UID 随微信团队和全部权限变化，仍排除范围外档案。"""
        from app.customers.profiles.customer_ops.queries import get_customer_wechat_uids
        from app.domain.users import Team
        team = Team(code="CHAT", name="私信组", is_active=True)
        seeded_db.add(team)
        seeded_db.flush()
        seeded_db.get(User, 1).team_ids = [team.id]
        customer = _customer(seeded_db, "可见客户", owner_id=9)
        hidden = _customer(seeded_db, "其他客户", owner_id=1)
        _link_wechat(seeded_db, customer, "wxid_Team", owner_id=1)
        _link_wechat(seeded_db, customer, "wxid_Other", owner_id=2)
        _link_wechat(seeded_db, hidden, "wxid_Hidden", owner_id=1)
        def uids(scope):
            actor = CurrentUser(id=9, username="operator", team_ids=frozenset({team.id}), owner_scope="SELF",
                permissions=frozenset({"customer.read", "customer.contact.read", "wechat.read", scope}))
            return get_customer_wechat_uids(seeded_db, [customer.id, hidden.id], actor)
        assert uids("wechat.read.team") == {customer.id: ["wxid_Team"]}
        assert uids("wechat.read.all") == {customer.id: ["wxid_Other", "wxid_Team"]}
        team.is_active = False
        seeded_db.flush()
        assert uids("wechat.read.team") == {}

    def test_customer_wechat_uids_are_scoped_private_and_read_only(self, seeded_db, seeded_client, headers, monkeypatch):
        """客户列表批量展示可见私信 UID，排除自己的账号、群聊和手填微信号。"""
        from app.settings.auth.session import get_current_user

        customer = _customer(seeded_db, "关联客户", owner_id=9, wechat="wxid_Manual")
        other = _customer(seeded_db, "未关联客户", owner_id=9, wechat="wxid_Another")
        hidden = _customer(seeded_db, "他人客户", owner_id=1)
        _link_wechat(seeded_db, customer, "wxid_B2")
        _link_wechat(seeded_db, customer, "wxid_A1")
        _link_wechat(seeded_db, customer, "wxid_A1", account="wxid_Other")
        _link_wechat(seeded_db, customer, "wxid_Staff")
        _link_wechat(seeded_db, customer, "wxid_Staff", account="wxid_Staff_aB09")
        _link_wechat(seeded_db, customer, "wxid_Group", kind="GROUP")
        _link_wechat(seeded_db, customer, "wxid_bad-value")
        _link_wechat(seeded_db, customer, "wxid_C3", owner_id=1)
        _link_wechat(seeded_db, hidden, "wxid_Hidden")
        mine = {"Authorization": f"Bearer {build_access_token(_scoped_user())}"}
        path = f"{CUSTOMERS}/{customer.id}"
        # 业务经办人仅能查看自己的会话，即使他人的会话关联了同一客户。
        expected = ["wxid_A1", "wxid_B2"]
        reads = []

        def count_links(_conn, _cursor, statement, _parameters, _context, _many):
            if "wechat_conversation_customers" in statement:
                reads.append(statement)

        bind = seeded_db.get_bind()
        event.listen(bind, "before_cursor_execute", count_links)
        try:
            listing = seeded_client.get(CUSTOMERS, headers=mine)
        finally:
            event.remove(bind, "before_cursor_execute", count_links)
        assert listing.status_code == 200, listing.text
        by_id = {row["id"]: row for row in listing.json()["items"]}
        assert by_id[customer.id].get("wechat_uids") == expected
        assert by_id[other.id]["wechat_uids"] == [] and hidden.id not in by_id
        assert len(reads) == 1
        assert seeded_client.get(path, headers=mine).json()["wechat_uids"] == expected
        assert seeded_client.get(path + "/detail", headers=mine).json()["customer"]["wechat_uids"] == expected
        editable = seeded_client.patch(path, json={"wechat": "新微信号", "expected_revision": by_id[customer.id]["revision"]}, headers=headers).json()
        assert editable["wechat"] == "新微信号" and editable["wechat_uids"] == [*expected, "wxid_C3"]
        assert seeded_client.patch(path, json={"wechat_uids": ["wxid_Fake"], "expected_revision": editable["revision"]}, headers=headers).status_code == 422
        assert "wxid_A1" not in seeded_client.get(CUSTOMERS + "/export.csv", headers=headers).text
        self_only = CurrentUser(id=9, username="self", owner_scope="SELF",
                                permissions=frozenset({"customer.read", "customer.contact.read", "wechat.read"}))
        monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: self_only)
        assert seeded_client.get(path, headers=mine).json()["wechat_uids"] == ["wxid_A1", "wxid_B2"]
        limited = CurrentUser(id=9, username="limited", permissions=frozenset({"customer.read"}))
        monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: limited)
        assert "wechat_uids" not in seeded_client.get(path, headers=mine).json()

    def test_customer_wechat_uids_follow_merge_and_unlink(self, seeded_client, seeded_db, headers, merge_payload):
        """客户合并迁移 UID，解除会话关联后不留缓存或改写微信号。"""
        first = _customer(seeded_db, "归并前")
        target = _customer(seeded_db, "归并后", wechat="原微信号")
        chat = _link_wechat(seeded_db, first, "wxid_Customer")
        merged = seeded_client.post(f"{CUSTOMERS}/{first.id}/merge", headers=headers,
                                    json=merge_payload(first.id, target.id, "合并重复客户"))
        assert merged.status_code == 200, merged.text
        assert merged.json().get("wechat_uids") == ["wxid_Customer"]
        assert seeded_client.get(f"{CUSTOMERS}/{first.id}", headers=headers).json()["wechat_uids"] == []
        detached = seeded_client.put(f"/api/wechat/conversations/{chat.id}/customers", headers=headers,
                                    json={"customer_ids": [], "expected_customer_ids": [target.id]})
        assert detached.status_code == 200, detached.text
        item = seeded_client.get(f"{CUSTOMERS}/{target.id}", headers=headers).json()
        assert item["wechat_uids"] == [] and item["wechat"] == "原微信号"


    def test_list_filters_keyword_status_and_scope(self, seeded_db):
        mine = _customer(seeded_db, "阿甲", phone="13800001111", owner_id=9)
        other = _customer(seeded_db, "阿乙", phone="13900002222", owner_id=1)
        set_customer_status(seeded_db, other.id, "DISABLED", actor="pytest")

        by_status = list_customers(seeded_db, status=CustomerStatus.ACTIVE.value)
        assert [c.id for c in by_status] == [mine.id]

        by_name = list_customers(seeded_db, keyword="阿甲")
        assert [c.id for c in by_name] == [mine.id]
        # 关键词同时匹配客户编号/手机/微信/QQ
        by_phone = list_customers(seeded_db, keyword="13800001111")
        assert [c.id for c in by_phone] == [mine.id]

        scoped = list_customers(seeded_db, user=_scoped_user())
        assert [c.id for c in scoped] == [mine.id]
        assert other.id not in [c.id for c in scoped]

    def test_customer_list_activity_summary_comes_from_order_relations(self, seeded_db):
        customer = _customer(seeded_db, "列表汇总客户", owner_id=9)
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="HS",
            trade_date=date(2026, 10, 12),
            customer_roles=[
                (customer.id, "SELLER"),
                (customer.id, "BUYER"),
            ],
            actor="pytest",
        )

        summary = get_customer_activity_summary(seeded_db, [customer.id])

        assert summary[customer.id]["order_roles"] == ["BUYER", "SELLER"]
        assert summary[customer.id]["active_order_count"] == 1
        assert summary[customer.id]["last_interaction_at"] == order.created_at

        latest = order.created_at + timedelta(days=2)
        seeded_db.add_all([
            OrderEvent(
                order_id=order.id, event_no=f"activity-{days}", event_type="BUY",
                occurred_on=order.trade_date, created_at=order.created_at + timedelta(days=days),
            )
            for days in (2, 1)
        ])
        seeded_db.flush()
        queries = []

        def record_query(_conn, _cursor, statement, _params, _context, _many):
            queries.append(statement)

        connection = seeded_db.connection()
        event.listen(connection, "before_cursor_execute", record_query)
        try:
            activity = get_customer_activity_summary(seeded_db, [customer.id])
        finally:
            event.remove(connection, "before_cursor_execute", record_query)

        assert len(queries) == 1
        assert activity[customer.id] == {**summary[customer.id], "last_interaction_at": latest}

    def test_profile_activity_agrees_with_visible_list_and_detail(self, seeded_client, seeded_db):
        """同一订单的两个角色只计一笔，并排除本人范围外的订单及互动。"""
        customer = _customer(seeded_db, "档案汇总客户", owner_id=9)
        visible = create_order(
            seeded_db, order_type="HS", trade_date=date(2026, 10, 12), form_extra={"business_responsible_ids": [9]},
            customer_roles=[(customer.id, "SELLER"), (customer.id, "BUYER")], actor="pytest",
        )
        create_order(
            seeded_db, order_type="DG", trade_date=date(2026, 10, 13), form_extra={"business_responsible_ids": [1]},
            customer_roles=[(customer.id, "CONSIGNOR")], actor="pytest",
        )
        mine = {"Authorization": f"Bearer {build_access_token(_scoped_user())}"}
        path = f"{CUSTOMERS}/{customer.id}"
        listing = seeded_client.get(CUSTOMERS, headers=mine).json()["items"]
        record = seeded_client.get(path, headers=mine).json()
        detail = seeded_client.get(path + "/detail", headers=mine).json()
        assert detail["overview"]["active_order_count"] == 1
        for row in (listing[0], record, detail["customer"]):
            assert row["active_order_count"] == 1
            assert row["order_roles"] == ["BUYER", "SELLER"]
            assert row["last_interaction_at"] == visible.created_at.isoformat()

    def test_get_customer_notfound_and_scope_forbidden(self, seeded_db):
        with pytest.raises(NotFound):
            get_customer(seeded_db, 999999)
        # 他人 owner 的客户对 SELF 作用域同样 404（不泄露存在性）
        other = _customer(seeded_db, "阿丙", owner_id=1)
        with pytest.raises(NotFound):
            get_customer(seeded_db, other.id, _scoped_user())
        mine = _customer(seeded_db, "团队客户", owner_id=9)
        from app.settings.users.teams.writes import create_team
        team = create_team(seeded_db, name="客户组", description=None, actor="admin")
        team_user = CurrentUser.build(id=9, username="operator", roles=["OPERATOR"], owner_scope="TEAM",
                                      team_ids=frozenset({team.id}), pool_ids=frozenset({1}))
        from sqlalchemy import event
        team_queries = []

        def capture(_conn, _cursor, statement, _params, _context, _many):
            if "from users" in statement.lower() and "team_ids" in statement.lower():
                team_queries.append(statement)

        event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
        try:
            assert get_customer(seeded_db, mine.id, team_user, for_update=True).id == mine.id
        finally:
            event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
        assert len(team_queries) == 1

    def test_customer_detail_keeps_all_audit_records(self, seeded_db):
        customer = _customer(seeded_db, "审计完整客户", owner_id=9)
        for index in range(101):
            record_audit(seeded_db, action=AuditAction.CUSTOMER_UPDATE, entity_type="customer", entity_id=customer.customer_no, actor="pytest", reason=f"记录{index}")
        seeded_db.flush()
        detail = get_customer_detail(seeded_db, customer.id)
        assert {item["reason"] for item in detail["audit"] if item["reason"]} >= {f"记录{index}" for index in range(101)}

    def test_customer_detail_aggregates_business_installments_and_audit(self, seeded_db):
        customer = _customer(seeded_db, "详情客户", owner_id=9)
        request_id = "customer-detail-trace-20261017"
        record_audit(
            seeded_db,
            action=AuditAction.CUSTOMER_UPDATE,
            entity_type="customer",
            entity_id=customer.customer_no,
            actor="pytest",
            request_id=request_id,
        )
        dg_order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="DG",
            trade_date=date(2026, 10, 10),
            customer_roles=[(customer.id, "CONSIGNOR")],
            actor="pytest",
        )
        th = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="TH",
            trade_date=date(2026, 10, 11),
            customer_roles=[(customer.id, "BUYER")],
            actor="pytest",
        )
        installment = inst_create.create_installment(
            seeded_db,
            order_id=th.id,
            contract_type="PICKUP_SALE",
            principal=500,
            down_payment=100,
            periods=4,
            per_period=100,
            first_due_on=date.today() + timedelta(days=30),
            actor="pytest",
        )
        overdue = seeded_db.scalar(
            select(InstallmentSchedule).where(
                InstallmentSchedule.installment_id == installment.id,
                InstallmentSchedule.period_no == 1,
            )
        )
        overdue.status = ScheduleStatus.OVERDUE.value
        overdue.due_on = date.today() - timedelta(days=1)
        second = seeded_db.scalar(select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == installment.id,
            InstallmentSchedule.period_no == 2,
        ))
        second.status = ScheduleStatus.OVERDUE.value
        second.due_on = date.today() - timedelta(days=1)
        seeded_db.flush()
        from sqlalchemy import event
        schedule_rows = []
        order_queries = []

        def record_rows(_conn, cursor, statement, _params, _context, _many):
            sql = " ".join(statement.lower().split())
            if "from installment_schedules" in sql:
                schedule_rows.append(cursor.rowcount)
            if "from order_customer_roles join orders" in sql:
                order_queries.append(sql)

        connection = seeded_db.connection()
        event.listen(connection, "after_cursor_execute", record_rows)
        try:
            detail = get_customer_detail(seeded_db, customer.id)
        finally:
            event.remove(connection, "after_cursor_execute", record_rows)

        assert detail["overview"]["order_count"] == 2
        assert "cancelled_order_count" not in detail["overview"]
        assert detail["overview"]["active_order_count"] == 2
        assert detail["overview"]["last_trade_date"] == date(2026, 10, 11)
        assert detail["overview"]["installment_paid_total"] == 0
        assert detail["overview"]["installment_receivable_total"] == 500
        assert detail["overview"]["overdue_period_count"] == 2
        assert detail["installments"][0]["overdue_periods"] == 2
        assert schedule_rows == [1]
        assert len(order_queries) == 1
        assert "orders.account_snapshot" not in order_queries[0]
        # 可在 SQL 中提取下架日期核算利润，但不能把整份扩展字段取回。
        assert not re.search(r"\borders\.form_extra(?:\s*,|\s+as\s+\w+|\s+from\b)", order_queries[0])
        assert {item["order_no"] for item in detail["business"]} == {
            dg_order.order_no, th.order_no,
        }
        assert detail["business"][0]["roles"]
        assert next(item for item in detail["business"] if item["order_id"] == th.id)["profit"] is None
        assert detail["installments"][0]["inst_no"] == installment.inst_no
        assert detail["installments"][0]["remaining_amount"] == 500
        assert any(item["action"] == AuditAction.CUSTOMER_CREATE.value for item in detail["audit"])
        assert any(item["request_id"] == request_id for item in detail["audit"])

        installment.status = "DEFAULTED"
        second.received_amount = 100
        installment.paid_amount = 100
        seeded_db.flush()
        detail = get_customer_detail(seeded_db, customer.id)
        assert detail["overview"]["overdue_period_count"] == 1
        assert detail["installments"][0]["overdue_periods"] == 1
        assert detail["installments"][0]["display_status"] == "DEFAULTED"

    def test_customer_detail_includes_cumulative_profit(self, seeded_db, seeded_client):
        customer = _customer(seeded_db, "利润客户")
        profitable_account = create_account(
            seeded_db, game_account="customer-profit-account", business_mode="SELF",
            inventory_type="RECOVERY", actor="pytest",
        )
        loss_account = create_account(
            seeded_db, game_account="customer-loss-account", business_mode="SELF",
            inventory_type="RECOVERY", actor="pytest",
        )
        profitable = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="HS",
            trade_date=date(2026, 10, 10),
            customer_roles=[(customer.id, "BUYER")],
            actor="pytest",
            account_id=profitable_account.id,
        )
        loss = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="HS",
            trade_date=date(2026, 10, 11),
            customer_roles=[(customer.id, "BUYER")],
            actor="pytest",
            account_id=loss_account.id,
        )
        post_event(seeded_db, profitable.id, event_type="BUY", amount=100, occurred_on=date(2026, 10, 10), actor="pytest", pool_id=1)
        post_event(seeded_db, profitable.id, event_type="SELL", amount=400, occurred_on=date(2026, 10, 10), actor="pytest", pool_id=1)
        post_event(seeded_db, loss.id, event_type="BUY", amount=200, occurred_on=date(2026, 10, 11), actor="pytest", pool_id=1)
        page = seeded_client.get(CUSTOMERS, params={"limit": 100}, headers={"X-Dev-User": "admin"}).json()
        listed = next(row for row in page["items"] if row["id"] == customer.id)
        assert Decimal(listed["cumulative_profit"]) == 300
        assert listed["active_order_count"] == 1
        before_sale = get_customer_detail(seeded_db, customer.id)
        assert before_sale["overview"]["cumulative_profit"] == 300
        before_orders = {item["order_id"]: item for item in before_sale["business"]}
        assert before_orders[profitable.id]["profit"] == 300
        assert before_orders[loss.id]["profit"] is None
        post_event(seeded_db, loss.id, event_type="SELL", amount=150, occurred_on=date(2026, 10, 11), actor="pytest", pool_id=1)

        detail = get_customer_detail(seeded_db, customer.id)

        assert detail["overview"]["cumulative_profit"] == 250
        order_profits = {item["order_id"]: item["profit"] for item in detail["business"]}
        assert order_profits == {profitable.id: 300, loss.id: -50}
        detail_response = seeded_client.get(f"{CUSTOMERS}/{customer.id}/detail", headers={"X-Dev-User": "admin"})
        assert detail_response.status_code == 200
        assert {item["order_id"]: Decimal(item["profit"]) for item in detail_response.json()["business"]} == order_profits
        page = seeded_client.get(CUSTOMERS, headers={"X-Dev-User": "admin"}).json()
        row = next(row for row in page["items"] if row["id"] == customer.id)
        assert Decimal(row["cumulative_profit"]) == detail["overview"]["cumulative_profit"]

    def test_counterparty_detail_includes_order_summary_profit_and_order_rows(self, seeded_client, seeded_db):
        counterparty = seeded_client.post(
            COUNTERPARTIES,
            json={"display_name": "成单同行", "type": "PEER"},
            headers={"X-Dev-User": "admin"},
        ).json()
        order = create_order(
            seeded_db,
            order_type="TH",
            trade_date=date(2026, 10, 18),
            form_extra={"business_responsible_ids": [6]},
            counterparty_roles=[(counterparty["id"], "PEER")],
            actor="pytest",
        )
        older_order = create_order(
            seeded_db,
            order_type="TH",
            trade_date=date(2026, 10, 17),
            form_extra={"business_responsible_ids": [1]},
            counterparty_roles=[(counterparty["id"], "PEER")],
            actor="pytest",
        )
        post_event(
            seeded_db, order.id, event_type="BUY", amount=100, occurred_on=date(2026, 10, 18), actor="pytest", pool_id=1
        )
        post_event(
            seeded_db, order.id, event_type="SELL", amount=450, occurred_on=date(2026, 10, 18), actor="pytest", pool_id=1
        )
        post_event(
            seeded_db, older_order.id, event_type="BUY", amount=20, occurred_on=date(2026, 10, 17), actor="pytest", pool_id=1
        )

        from sqlalchemy import event
        from app.customers.counterparty.counterparty_detail import get_counterparty_detail
        order_queries = []

        def record_query(_conn, _cursor, statement, _params, _context, _many):
            sql = " ".join(statement.lower().split())
            if "from order_counterparty_roles join orders" in sql:
                order_queries.append(sql)

        connection = seeded_db.connection()
        event.listen(connection, "after_cursor_execute", record_query)
        try:
            detail = get_counterparty_detail(seeded_db, counterparty["id"])
        finally:
            event.remove(connection, "after_cursor_execute", record_query)
        assert detail["overview"]["cumulative_profit"] == Decimal("350.00")
        assert len(order_queries) == 1
        assert "orders.account_snapshot" not in order_queries[0]
        assert not re.search(r"\borders\.form_extra(?:\s*,|\s+as\s+\w+|\s+from\b)", order_queries[0])

        response = seeded_client.get(
            f"{COUNTERPARTIES}/{counterparty['id']}", headers={"X-Dev-User": "admin"}
        )

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["overview"]["order_count"] == 2
        assert body["overview"]["active_order_count"] == 1
        assert "extra_fields" not in body
        assert body["overview"]["completed_order_count"] == 1
        assert body["overview"]["cumulative_profit"] == "350.00"
        page = seeded_client.get(f"{COUNTERPARTIES}/page", headers={"X-Dev-User": "admin"}).json()
        row = next(row for row in page["items"] if row["id"] == counterparty["id"])
        assert row["cumulative_profit"] == body["overview"]["cumulative_profit"]
        assert body["orders"][0]["order_no"] == order.order_no
        assert body["orders"][1]["order_no"] == older_order.order_no
        assert body["orders"][0]["roles"] == ["PEER"]
        assert body["orders"][0]["profit"] == "350.00"
        assert body["orders"][0]["profit_recognized"] is True
        assert body["orders"][1]["profit_recognized"] is False
        scoped = seeded_client.get(f"{COUNTERPARTIES}/{counterparty['id']}", headers={"X-Dev-User": "employee"})
        assert scoped.status_code == 200, scoped.text
        assert scoped.json()["overview"]["order_count"] == 1
        assert scoped.json()["overview"]["cumulative_profit"] is None
        assert scoped.json()["orders"][0]["profit"] is None
        assert [row["order_no"] for row in scoped.json()["orders"]] == [order.order_no]
        no_orders = get_counterparty_detail(seeded_db, counterparty["id"], _scoped_user())
        assert no_orders["orders"] == []
        assert no_orders["overview"]["cumulative_profit"] == 0
        member = seeded_db.get(User, 6)
        from app.settings.users.teams.writes import create_team
        team = create_team(seeded_db, name="客户组", description=None, actor="admin")
        team_user = CurrentUser.build(id=9, username="operator", roles=["OPERATOR"], owner_scope="TEAM",
                                      team_ids=frozenset({team.id}), pool_ids=frozenset({1}))
        member.team_ids = [team.id]
        seeded_db.get(User, 1).team_ids = []
        seeded_db.flush()
        team_detail = get_counterparty_detail(seeded_db, counterparty["id"], team_user)
        assert [row["order_no"] for row in team_detail["orders"]] == [order.order_no]
        assert team_detail["overview"]["cumulative_profit"] == Decimal("350.00")

    def test_customer_detail_applies_order_owner_scope(self, seeded_db):
        customer = _customer(seeded_db, "范围客户", owner_id=9)
        mine = create_order(
            seeded_db,
            order_type="HS",
            trade_date=date(2026, 10, 10),
            form_extra={"business_responsible_ids": [9]},
            customer_roles=[(customer.id, "BUYER")],
            actor="pytest",
        )
        foreign = create_order(
            seeded_db,
            order_type="TH",
            trade_date=date(2026, 10, 11),
            form_extra={"business_responsible_ids": [1]},
            customer_roles=[(customer.id, "BUYER")],
            actor="pytest",
        )

        detail = get_customer_detail(seeded_db, customer.id, _scoped_user())
        summary = get_customer_activity_summary(
            seeded_db, [customer.id], _scoped_user()
        )

        assert {item["order_id"] for item in detail["business"]} == {mine.id}
        assert summary[customer.id]["active_order_count"] == 1
        assert foreign.id not in {item["order_id"] for item in detail["business"]}

    def test_customer_list_activity_uses_same_order_scope_as_detail(self, seeded_client, seeded_db):
        customer = _customer(seeded_db, "范围汇总客户", owner_id=9)
        mine = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 10), form_extra={"business_responsible_ids": [9]}, customer_roles=[(customer.id, "BUYER")], actor="pytest")
        create_order(seeded_db, order_type="TH", trade_date=date(2026, 10, 11), form_extra={"business_responsible_ids": [1]}, customer_roles=[(customer.id, "BUYER")], actor="pytest")
        headers = {"Authorization": f"Bearer {build_access_token(_scoped_user())}"}
        listing = seeded_client.get(CUSTOMERS, headers=headers)
        detail = seeded_client.get(f"{CUSTOMERS}/{customer.id}/detail", headers=headers)
        assert listing.status_code == detail.status_code == 200
        row = next(item for item in listing.json()["items"] if item["id"] == customer.id)
        assert row["active_order_count"] == 1
        assert [item["order_id"] for item in detail.json()["business"]] == [mine.id]

class TestUpdateCustomer:
    @pytest.mark.parametrize("kind", ["customer", "counterparty"])
    def test_profile_audit_records_changed_fields_and_extra_values(self, seeded_db, kind):
        scope = "CUSTOMER" if kind == "customer" else "COUNTERPARTY"
        seeded_db.add(OrderFormField(order_type_code=scope, field_key="audit_note", label="扩展说明", field_type="TEXT", is_active=True, is_custom=True, created_by="pytest", updated_by="pytest"))
        seeded_db.flush()
        kwargs = {"display_name": "原名称", "phone": "13800001111", "source": "原来源", "extra_values": {"audit_note": "原值"}, "actor": "pytest"}
        if kind == "customer":
            item = create_customer(seeded_db, **kwargs)
            update_customer(seeded_db, item.id, display_name="新名称", phone="13800002222", source="新来源", extra_values={"audit_note": "新值"}, actor="pytest")
            number = item.customer_no
        else:
            item = create_counterparty(seeded_db, type="PEER", **kwargs)
            update_counterparty(seeded_db, item.id, display_name="新名称", phone="13800002222", source="新来源", extra_values={"audit_note": "新值"}, actor="pytest")
            number = item.counterparty_no
        audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == kind, AuditLog.entity_id == number).order_by(AuditLog.id.desc()))
        assert {key: audit.before_json[key] for key in ("display_name", "phone", "source", "extra_values")} == {
            "display_name": "原名称", "phone": "13800001111", "source": "原来源", "extra_values": {"audit_note": "原值"},
        }
        assert {key: audit.after_json[key] for key in ("display_name", "phone", "source", "extra_values")} == {
            "display_name": "新名称", "phone": "13800002222", "source": "新来源", "extra_values": {"audit_note": "新值"},
        }

    def test_customer_revision_and_single_write_lock(self, seeded_db, seeded_client, headers):
        """编辑和拉黑共用一次行锁，过期版本不能覆盖新状态。"""
        customer = _customer(seeded_db, "版本校验客户", owner_id=1)
        path = f"{CUSTOMERS}/{customer.id}"
        revision = seeded_client.get(path, headers=headers).json()["revision"]
        locks = []

        def record_lock(_conn, _cursor, statement, *_args):
            if "FROM customers " in statement and "FOR UPDATE" in statement:
                locks.append(statement)

        bind = seeded_db.get_bind()
        event.listen(bind, "before_cursor_execute", record_lock)
        try:
            edited = seeded_client.patch(path, headers=headers, json={
                "display_name": "修改后客户", "expected_revision": revision,
            })
            assert edited.status_code == 200, edited.text
            status = seeded_client.patch(path + "/status", headers=headers, json={
                "status": "DISABLED", "expected_revision": edited.json()["revision"],
            })
            assert status.status_code == 200, status.text
        finally:
            event.remove(bind, "before_cursor_execute", record_lock)
        assert len(locks) == 2
        stale = seeded_client.patch(path + "/status", headers=headers, json={
            "status": "ACTIVE", "expected_revision": edited.json()["revision"],
        })
        assert stale.status_code == 409
        assert seeded_client.get(path, headers=headers).json()["status"] == "DISABLED"

    def test_customer_update_validates_all_fields_before_mutating(self, seeded_db):
        customer = _customer(seeded_db, "原客户")

        with pytest.raises(Validation, match="客户更新字段不受支持"):
            update_customer(
                seeded_db,
                customer.id,
                actor="operator",
                display_name="不应保存的新名称",
                unsupported_field="invalid",
            )

        seeded_db.commit()
        seeded_db.refresh(customer)
        assert customer.display_name == "原客户"
        assert customer.updated_by == "pytest"

    def test_customer_and_counterparty_names_cannot_be_blank_on_update(self, seeded_db):
        customer = _customer(seeded_db, "客户名")
        with pytest.raises(Validation, match="称呼/昵称不能清空"):
            update_customer(
                seeded_db, customer.id, actor="pytest", display_name="   "
            )

        counterparty = create_counterparty(
            seeded_db, display_name="合作方名", type="PEER", actor="pytest"
        )
        with pytest.raises(Validation, match="合作方名称不能清空"):
            update_counterparty(
                seeded_db, counterparty.id, actor="pytest", display_name="   "
            )

    def test_customer_mutations_respect_owner_scope(self, seeded_db):
        other = _customer(seeded_db, "他人客户", owner_id=1)

        with pytest.raises(NotFound):
            update_customer(
                seeded_db,
                other.id,
                actor="operator",
                user=_scoped_user(),
                note="越权修改",
            )
        with pytest.raises(NotFound):
            set_customer_status(
                seeded_db,
                other.id,
                CustomerStatus.DISABLED.value,
                actor="operator",
                user=_scoped_user(),
            )

    def test_scoped_user_cannot_reassign_customer_to_other_owner(
        self, seeded_client, seeded_db
    ):
        customer = _customer(seeded_db, "归属不可转移", owner_id=9)
        response = seeded_client.patch(
            f"{CUSTOMERS}/{customer.id}",
            json={"owner_id": 1, "expected_revision": seeded_client.get(
                f"{CUSTOMERS}/{customer.id}", headers={"X-Dev-User": "admin"}).json()["revision"]},
            headers={"Authorization": f"Bearer {build_access_token(_scoped_user())}"},
        )
        assert response.status_code == 200, response.text
        assert response.json()["owner_id"] == 9

    def test_team_customer_edit_preserves_existing_owner(self, seeded_db):
        """团队员工编辑同事的客户时，回传负责人或清空字段都不能转移归属。"""
        from app.domain.users import Team

        team = Team(code="customer_team", name="客户团队")
        seeded_db.add(team)
        seeded_db.flush()
        for employee_id in (1, 2):
            seeded_db.get(User, employee_id).team_ids = [team.id]
        editor = CurrentUser.build(id=2, username="editor", roles=["OPERATOR"], owner_scope="TEAM",
                                   team_ids=frozenset({team.id}))
        customer = _customer(seeded_db, "同事的客户", owner_id=1)
        for submitted in (1, None, 2):
            saved = update_customer(seeded_db, customer.id, actor=editor.username, user=editor,
                                    display_name="更正后的名称", owner_id=submitted)
            seeded_db.refresh(saved)
            assert saved.owner_id == 1 and saved.display_name == "更正后的名称"

    @pytest.mark.parametrize("action", ["create", "update"])
    def test_customer_owner_requires_integer_id(self, seeded_client, seeded_db, headers, action):
        """客户建档与编辑不得将非法负责人编号转换为真实员工。"""
        path = CUSTOMERS
        payload = {"display_name": "负责人校验"}
        if action == "update":
            customer = _customer(seeded_db, "原客户", owner_id=2)
            path += f"/{customer.id}"
            payload["expected_revision"] = seeded_client.get(path, headers=headers).json()["revision"]
        send = seeded_client.post if action == "create" else seeded_client.patch
        for invalid in (True, "1", 1.0, 2147483648):
            rejected = send(path, headers=headers, json={**payload, "owner_id": invalid})
            assert rejected.status_code == 422, rejected.text
        assert [row.owner_id for row in list_customers(seeded_db)] == ([] if action == "create" else [2])
        saved = send(path, headers=headers, json={**payload, "owner_id": 1})
        assert saved.status_code == (201 if action == "create" else 200), saved.text
        assert [row.owner_id for row in list_customers(seeded_db)] == [1]

    def test_merged_customer_cannot_be_updated(self, seeded_db):
        source = _customer(seeded_db, "源")
        target = _customer(seeded_db, "目标")
        merge_customers(
            seeded_db,
            source_customer_id=source.id,
            target_customer_id=target.id,
            reason="同一微信",
            actor="admin",
        )
        with pytest.raises(Conflict) as exc:
            update_customer(seeded_db, source.id, actor="pytest", note="x")
        assert "已合并客户不可修改" in str(exc.value)

        with pytest.raises(Validation, match="已合并客户不可修改状态"):
            set_customer_status(
                seeded_db, source.id, CustomerStatus.ACTIVE.value, actor="pytest"
            )

    def test_contact_change_writes_contact_audit(self, seeded_db):
        customer = _customer(seeded_db, "阿甲", phone="13800001111")
        update_customer(
            seeded_db, customer.id, actor="pytest", phone="13800009999", note=None
        )
        assert customer.phone == "13800009999"
        assert customer.note is None  # None 入参被跳过，不覆写（224）
        assert _audit_actions(seeded_db, AuditAction.CONTACT_WRITE) == [
            customer.customer_no
        ]
        assert _audit_actions(seeded_db, AuditAction.CUSTOMER_UPDATE) == []

    def test_non_contact_change_writes_customer_audit(self, seeded_db):
        customer = _customer(seeded_db, "阿甲")
        update_customer(seeded_db, customer.id, actor="pytest", source="转介绍")
        assert customer.source == "转介绍"
        assert _audit_actions(seeded_db, AuditAction.CUSTOMER_UPDATE) == [
            customer.customer_no
        ]
        assert _audit_actions(seeded_db, AuditAction.CONTACT_WRITE) == []

    def test_status_cannot_be_set_to_merged_manually(self, seeded_db):
        customer = _customer(seeded_db, "阿甲")
        with pytest.raises(Validation) as exc:
            set_customer_status(
                seeded_db, customer.id, CustomerStatus.MERGED.value, actor="pytest"
            )
        assert "MERGED 只能由合并动作产生" in str(exc.value)

    def test_status_rejects_unknown_value_in_service(self, seeded_db):
        customer = _customer(seeded_db, "阿甲")
        with pytest.raises(Validation) as exc:
            set_customer_status(
                seeded_db, customer.id, "PENDING", actor="pytest"
            )
        assert "客户状态无效" in str(exc.value)

class TestMergeGuards:
    def test_customer_merge_requires_integer_target(self, seeded_client, seeded_db, headers, merge_payload):
        """即使双方版本正确，非法目标编号也不能合并客户。"""
        target = _customer(seeded_db, "目标档案")
        source = _customer(seeded_db, "来源档案")
        body = merge_payload(source.id, target.id, "重复客户")
        url = f"{CUSTOMERS}/{source.id}/merge"
        for invalid in (True, str(target.id), float(target.id), 2147483648):
            rejected = seeded_client.post(url, headers=headers, json={**body, "target_customer_id": invalid})
            assert rejected.status_code == 422, rejected.text
        seeded_db.refresh(source)
        assert source.status == "ACTIVE" and source.merged_into_id is None
        assert not _audit_actions(seeded_db, AuditAction.CUSTOMER_MERGE)
        assert seeded_client.post(url, headers=headers, json=body).status_code == 200

        assert seeded_db.scalars(select(AuditLog.reason).where(
            AuditLog.action == AuditAction.CUSTOMER_MERGE.value, AuditLog.entity_id == source.customer_no,
        )).one() == "重复客户"

    def test_merge_requires_non_blank_reason(self, seeded_db):
        source = _customer(seeded_db, "源")
        target = _customer(seeded_db, "目标")
        with pytest.raises(Validation, match="客户合并必须填写原因"):
            merge_customers(
                seeded_db,
                source_customer_id=source.id,
                target_customer_id=target.id,
                reason="  ",
                actor="admin",
            )

    def test_merge_does_not_load_foreign_customer_for_scoped_user(self, seeded_db):
        source = _customer(seeded_db, "他人来源", owner_id=1)
        target = _customer(seeded_db, "我的目标", owner_id=9)
        with pytest.raises(NotFound):
            merge_customers(
                seeded_db,
                source_customer_id=source.id,
                target_customer_id=target.id,
                reason="越权合并",
                actor="operator",
                user=_scoped_user(),
            )

    def test_same_source_and_target_rejected(self, seeded_db):
        customer = _customer(seeded_db, "阿甲")
        with pytest.raises(Validation) as exc:
            merge_customers(
                seeded_db,
                source_customer_id=customer.id,
                target_customer_id=customer.id,
                reason="自查",
                actor="admin",
            )
        assert "来源与目标不能是同一客户" in str(exc.value)

    def test_already_merged_source_rejected(self, seeded_db):
        source = _customer(seeded_db, "源")
        target = _customer(seeded_db, "目标")
        third = _customer(seeded_db, "第三方")
        merge_customers(
            seeded_db,
            source_customer_id=source.id,
            target_customer_id=target.id,
            reason="重复建档",
            actor="admin",
        )
        with pytest.raises(Validation) as exc:
            merge_customers(
                seeded_db,
                source_customer_id=source.id,
                target_customer_id=third.id,
                reason="再合一次",
                actor="admin",
            )
        assert "来源客户已合并" in str(exc.value)

    def test_duplicate_role_is_dropped_on_merge(self, seeded_db):
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest"
        )
        source = _customer(seeded_db, "源")
        target = _customer(seeded_db, "目标")
        seeded_db.add_all(
            [
                OrderCustomerRole(order_id=order.id, customer_id=source.id, role="SELLER"),
                OrderCustomerRole(order_id=order.id, customer_id=target.id, role="SELLER"),
            ]
        )
        seeded_db.flush()

        merge_customers(
            seeded_db,
            source_customer_id=source.id,
            target_customer_id=target.id,
            reason="同订单重复角色",
            actor="admin",
        )
        # 目标已有同订单同角色 → 来源角色被丢弃而非迁移（309-310）
        roles = seeded_db.scalars(
            select(OrderCustomerRole).where(
                OrderCustomerRole.order_id == order.id,
                OrderCustomerRole.role == "SELLER",
            )
        ).all()
        assert [r.customer_id for r in roles] == [target.id]

    @pytest.mark.parametrize("removed", ["source", "target"])
    def test_merge_conflicts_with_order_role_removal_and_rechecks_on_retry(self, concurrent_customer_factory, removed):
        """订单编辑正在删除任一方的角色时，合并退回；重试按删除后的角色去重。"""
        from app.business.orders.editing.parties import apply_party_edits
        from app.business.orders.editing.schemas import ExecutionPartyEditItem
        from app.domain.parties import Customer
        from app.domain.trade_models.order import Order

        factory = concurrent_customer_factory
        with factory() as db:
            source, target = [_customer(db, name).id for name in ("来源客户", "合并目标")]
            order_id = create_order(
                db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest",
                customer_roles=[(source, "SELLER"), (target, "SELLER")],
                account_snapshot={"game_account": "role-merge"},
            ).id
            db.commit()
        merge_args = dict(source_customer_id=source, target_customer_id=target, reason="重复", actor="pytest")
        with factory() as editing, factory() as merging:
            order = editing.get(Order, order_id)
            change = ExecutionPartyEditItem(
                order_id=order_id, entity_type="customer", role="SELLER", operation="remove",
                entity_id=source if removed == "source" else target,
            )
            user = CurrentUser.build(id=1, username="pytest", roles=["ADMIN"], owner_scope="ALL")
            apply_party_edits(editing, order.account_id, order, [change], user)
            editing.flush()
            merging.connection().exec_driver_sql("SET LOCAL statement_timeout = '3s'")
            with pytest.raises(Conflict, match="订单"):
                merge_customers(merging, **merge_args)
            merging.rollback()
            editing.commit()
        with factory() as db:
            assert db.get(Customer, source).status == "ACTIVE"
            assert not _audit_actions(db, AuditAction.CUSTOMER_MERGE)
            merge_customers(db, **merge_args)
            db.commit()
            roles = db.execute(select(OrderCustomerRole.customer_id, OrderCustomerRole.role)
                               .where(OrderCustomerRole.order_id == order_id)).all()
            assert roles == [(target, "SELLER")]
            assert db.get(Customer, source).status == "MERGED"

    def test_merge_copies_missing_extra_values_to_target(self, seeded_db):
        seeded_db.add(
            OrderFormField(
                order_type_code="CUSTOMER", field_key="preferred_platform",
                label="常用平台", field_type="TEXT", is_custom=True,
                created_by="pytest", updated_by="pytest",
            )
        )
        seeded_db.flush()
        definition = seeded_db.scalar(
            select(OrderFormField).where(OrderFormField.field_key == "preferred_platform")
        )
        source = _customer(seeded_db, "带表单扩展字段的源")
        target = _customer(seeded_db, "没有表单扩展字段的目标")
        set_extra_values(
            seeded_db,
            entity_type="customer",
            entity_id=source.id,
            values=[(definition.field_key, "王者荣耀")],
        )

        merge_customers(
            seeded_db,
            source_customer_id=source.id,
            target_customer_id=target.id,
            reason="资料合并",
            actor="admin",
        )

        seeded_db.refresh(target)
        assert target.form_extra == {"preferred_platform": "王者荣耀"}
        assert target.updated_by == "admin"
        seeded_db.refresh(source)
        assert source.form_extra == {"preferred_platform": "王者荣耀"}

        other = _customer(seeded_db, "另一个来源")
        set_extra_values(
            seeded_db, entity_type="customer", entity_id=other.id,
            values=[(definition.field_key, "其他平台")],
        )
        merge_customers(
            seeded_db, source_customer_id=other.id, target_customer_id=target.id,
            reason="目标已有平台", actor="other_admin",
        )
        seeded_db.refresh(target)
        assert target.form_extra == {"preferred_platform": "王者荣耀"}
        assert target.updated_by == "admin"


class TestCustomerDetailRemaining:
    """客户详情「剩余应收」口径：与分期域 remaining_receivable 同源。"""

    @staticmethod
    def _installment(seeded_db, customer, *, paid, waived=0, bad_debt=0):
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="TH",
            trade_date=date(2026, 11, 10),
            customer_roles=[(customer.id, "BUYER")],
            actor="pytest",
        )
        inst = inst_create.create_installment(
            seeded_db,
            order_id=order.id,
            contract_type="PICKUP_SALE",
            principal=1200,
            down_payment=200,
            periods=1,
            per_period=1000,
            first_due_on=date(2026, 11, 15),
            actor="pytest",
        )
        inst.paid_amount = Decimal(paid)
        inst.waived_amount = Decimal(waived)
        inst.bad_debt_amount = Decimal(bad_debt)
        seeded_db.flush()
        return inst

    @pytest.mark.parametrize("has_payer", [False, True])
    def test_installment_totals_follow_repayment_customer_not_all_order_roles(self, seeded_db, seeded_client, headers, has_payer):
        """仅还款人档案显示分期金额和逾期，优先分期客户，同级多买家均保留。"""
        seller, buyer, second, payer = [_customer(seeded_db, name) for name in ("原卖家", "买家", "另一买家", "分期客户")]
        roles = [(seller.id, "SELLER"), (buyer.id, "BUYER"), (second.id, "BUYER")]
        if has_payer:
            roles.append((payer.id, "INSTALLMENT_CUSTOMER"))
        day = date.today() - timedelta(days=10)
        account = create_account(seeded_db, game_account="档案归属", business_mode="SELF", inventory_type="RECOVERY", actor="admin")
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, customer_roles=roles,
                             account_id=account.id, actor="admin")
        post_event(seeded_db, order.id, event_type="BUY", amount=100, occurred_on=day, actor="admin", pool_id=1)
        seeded_db.commit()
        sale = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": "profile-sale"},
            json={"order_id": order.id, "principal": "1200", "down_payment": "0", "periods": 1, "per_period": "1200",
                  "first_due_on": (date.today() - timedelta(days=1)).isoformat(), "paid_on": day.isoformat(), "operator_user_ids": [1]})
        assert sale.status_code == 201, sale.text
        for row in (seller, buyer, second, payer):
            detail = get_customer_detail(seeded_db, row.id)
            owes = row == payer if has_payer else row in (buyer, second)
            assert detail["overview"]["order_count"] == (1 if row != payer or has_payer else 0)
            assert detail["overview"]["installment_remaining_total"] == (1200 if owes else 0)
            assert detail["overview"]["overdue_period_count"] == (1 if owes else 0)
            assert [i["id"] for i in detail["installments"]] == ([sale.json()["id"]] if owes else [])

    def test_customer_read_without_installment_read_hides_contract_and_totals(self, seeded_db, seeded_client, monkeypatch):
        """仅客户查看权不返回分期明细、应收和逾期，保留关联订单。"""
        from app.settings.auth.session import get_current_user
        customer = _customer(seeded_db, "受限档案")
        item = self._installment(seeded_db, customer, paid="200")
        actor = CurrentUser(id=9, username="operator", owner_scope="ALL", permissions=frozenset({"customer.read"}))
        monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: actor)
        response = seeded_client.get(f"/api/customers/{customer.id}/detail")
        assert response.status_code == 200, response.text
        detail = response.json()
        assert len(detail["business"]) == 1
        assert detail["installments"] == [] and item.inst_no not in response.text
        for field in ("installment_remaining_total", "installment_paid_total", "installment_receivable_total", "overdue_period_count"):
            assert detail["overview"][field] is None

    def test_cancelled_contract_does_not_contribute_overdue_periods(self, seeded_db, seeded_client, headers):
        customer = _customer(seeded_db, "取消合约客户")
        active = self._installment(seeded_db, customer, paid="0")
        cancelled = self._installment(seeded_db, customer, paid="0")
        cancelled.status = "CANCELLED"
        schedules = seeded_db.scalars(select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id.in_([active.id, cancelled.id]),
        )).all()
        for schedule in schedules:
            schedule.due_on = date.today() - timedelta(days=1) if schedule.period_no == 1 else date.today()
        seeded_db.flush()

        response = seeded_client.get(f"/api/customers/{customer.id}/detail", headers=headers)
        assert response.status_code == 200, response.text
        detail = response.json()
        counts = {item["id"]: item["overdue_periods"] for item in detail["installments"]}
        assert counts == {active.id: 1, cancelled.id: 0}
        statuses = {item["id"]: (item["status"], item["display_status"]) for item in detail["installments"]}
        assert statuses == {active.id: ("PENDING", "OVERDUE"), cancelled.id: ("CANCELLED", "CANCELLED")}
        assert detail["overview"]["overdue_period_count"] == 1

    def test_customer_detail_remaining_clamps_after_waiver(self, seeded_db):
        """先收后减免：合约级与汇总级都夹底 0，不出现负数。"""
        customer = _customer(seeded_db, "减免客户")
        # 总应收 700（1200−减免500），已收 900 → 权威 0，裸减法 −200
        self._installment(seeded_db, customer, paid="900", waived="500")

        detail = get_customer_detail(seeded_db, customer.id)

        assert detail["installments"][0]["remaining_amount"] == Decimal("0.00")
        assert detail["overview"]["installment_remaining_total"] == Decimal("0.00")


    def test_customer_detail_remaining_sums_clamped_per_contract(self, seeded_db):
        """多合约：逐合约夹底后求和（对齐 totals），不先汇总再夹底。"""
        customer = _customer(seeded_db, "多合约客户")
        # 合约 A：总应收 1200，已收 1300 → 夹底 0
        self._installment(seeded_db, customer, paid="1300")
        # 合约 B：总应收 1200，已收 300，坏账 100 → 800
        self._installment(seeded_db, customer, paid="300", bad_debt="100")

        detail = get_customer_detail(seeded_db, customer.id)

        remaining = sorted(
            item["remaining_amount"] for item in detail["installments"]
        )
        assert remaining == [Decimal("0.00"), Decimal("800.00")]
        assert detail["overview"]["installment_remaining_total"] == Decimal("800.00")


def test_contact_write_requires_grant_only_when_values_change(seeded_db):
    from app.core.errors import PermissionDenied

    customer = create_customer(seeded_db, display_name="联系人授权", phone="13800000000", actor="pytest")
    editor = CurrentUser(id=45, username="editor", roles=(), owner_scope="ALL",
                         permissions=frozenset({"customer.read", "customer.contact.read", "customer.update"}))
    update_customer(seeded_db, customer.id, user=editor, actor="editor", display_name="新昵称", phone=customer.phone)
    for change in ({"phone": "13800000001"}, {"wechat": "other"}, {"note": "修改备注"}):
        with pytest.raises(PermissionDenied):
            update_customer(seeded_db, customer.id, user=editor, actor="editor", **change)
    assert customer.display_name == "新昵称" and customer.phone == "13800000000"
