"""PARTY-01 parties / policy service 守门用例（批3 覆盖收口）。

直接驱动业务校验/守卫分支，把 parties.service 与 policy.service 推到 100%。
源码级死代码（policy.set_allocations 的 rate 解析/负数、重复人员、不完整分配项）
已在前置提交中移除；本文件只覆盖可达分支。
"""

from datetime import date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.core.errors import Conflict, NotFound, Validation
from app.shared.operation_operators import list_operation_operators
from app.core.security import CurrentUser
from app.domain.parties import (
    CustomerLead,
    OrderCustomerRole,
)
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.users import User
from app.business.orders.creation.create import create_order
from app.customers.profiles.customer_detail import get_customer_activity_summary
from app.customers.profiles.customer_merge import merge_customers
from app.customers.profiles.customer_ops.writes import create_customer
from app.customers.leads.leads_queries import get_lead, list_leads
from app.customers.leads.leads_lifecycle import close_lead, convert_lead
from app.customers.leads.leads_writes import create_lead, update_lead
from app.business.profit_allocation import write as policy_allocations


# ───────────────────────────── 共用辅助 ─────────────────────────────

def _customer(session, **kwargs):
    return create_customer(
        session, display_name=kwargs.pop("display_name", "守门客户"), actor="pytest", **kwargs
    )


def _non_admin_user(session):
    """造一个非管理员、owner_scope=SELF 的占位用户（供范围过滤分支）。"""
    user = User(
        username="guarduser1",
        display_name="守门用户",
        password_hash="not-real",
        role="VIEWER",
        owner_scope="SELF",
        pool_ids=[],
        team_ids=[],
        is_active=True,
    )
    session.add(user)
    session.flush()
    return user


def _scoped_user(user: User) -> CurrentUser:
    return CurrentUser.build(
        id=user.id,
        username=user.username,
        roles=("VIEWER",),
        owner_scope="SELF",
        pool_ids=frozenset(),
    )


def _order(session):
    return create_order(
        session, order_type="HS", trade_date=date.today(), actor="pytest"
    )


def _sold_order(session):
    order = _order(session)
    order.status = "COMPLETED"
    # 分润规则按售出日期匹配（2026-11-18 口径）：补一条已过账 SELL 事件提供售出日期，
    # 否则 set_allocations 会先被「尚未配置分润规则」拦住，测不到各用例真正的校验分支。
    session.add_all([
        OrderEvent(
            event_no=f"EV-BUY-{order.id}",
            order_id=order.id,
            event_type="BUY",
            amount=Decimal("100"),
            occurred_on=date.today(),
            is_posted=True,
            created_at=datetime.now(),
            created_by="seeduser1",
            updated_by="seeduser1",
        ),
        OrderEvent(
            event_no=f"EV-SOLD-{order.id}",
            order_id=order.id,
            event_type="SELL",
            amount=Decimal("200"),
            occurred_on=date.today(),
            is_posted=True,
            created_at=datetime.now(),
            created_by="seeduser1",
            updated_by="seeduser1",
        ),
    ])
    session.flush()
    return order


def _compliant_items(*, buy_user=1, sell_user=1, operation_user=1, company_user=None):
    """合规分润基线：公司 40%（规则2）+ 运营 60%，其余 0%；比例合计 100%。

    各用例在此基线上只改动一处，确保精确触发目标校验、不被前置的比例/人员校验抢先拦截。
    """
    return [
        {"allocation_type": "BUY", "user_id": buy_user, "role": "OWNER", "allocation_rate": "0"},
        {"allocation_type": "SELL", "user_id": sell_user, "role": "OWNER", "allocation_rate": "0"},
        {"allocation_type": "OPERATION", "user_id": operation_user, "role": "OWNER", "allocation_rate": "60"},
        {"allocation_type": "COMPANY", "user_id": company_user, "role": "OWNER", "allocation_rate": "40"},
    ]


def _add_buy_event(session, order, *, created_by="seeduser1"):
    session.add(
        OrderEvent(
            event_no=f"EV-G{order.id}-{created_by}",
            order_id=order.id,
            event_type="BUY",
            amount=Decimal("100"),
            occurred_on=date.today(),
            is_posted=True,
            created_at=datetime.now(),
            created_by=created_by,
            updated_by=created_by,
        )
    )
    session.flush()


# ───────────────────────────── parties.service ─────────────────────────────

class TestPartiesActivitySummary:
    def test_empty_ids_returns_empty(self, seeded_db):
        # 249: not ids -> 直接返回空 summary
        assert get_customer_activity_summary(seeded_db, []) == {}

    def test_event_last_interaction(self, seeded_db):
        # 285/289: 事件时间线回写 last_interaction_at
        cust = _customer(seeded_db)
        seeded_db.add(
            Order(
                id=1, order_no="ORD0001", order_type="HS",
                trade_date=date.today(), status="ACTIVE",
                created_by="pytest", updated_by="pytest",
                created_at=datetime.now(), updated_at=datetime.now(),
            )
        )
        seeded_db.flush()
        seeded_db.add(OrderCustomerRole(order_id=1, customer_id=cust.id, role="BUYER"))
        seeded_db.add(
            OrderEvent(
                event_no="EV-SUM1", order_id=1, event_type="BUY", amount=100,
                occurred_on=date.today(), is_posted=True, created_at=datetime.now(),
                created_by="seeduser1", updated_by="seeduser1",
            )
        )
        seeded_db.flush()
        result = get_customer_activity_summary(seeded_db, [cust.id])
        assert result[cust.id]["last_interaction_at"] is not None

    def test_latest_event_is_aggregated_per_customer(self, seeded_db):
        from sqlalchemy import event

        customer = _customer(seeded_db)
        order = _order(seeded_db)
        order.created_at = datetime(2026, 1, 1)
        another, completed = _order(seeded_db), _order(seeded_db)
        another.created_at = completed.created_at = datetime(2026, 1, 1)
        completed.status = "COMPLETED"
        seeded_db.add_all([
            OrderCustomerRole(order_id=order.id, customer_id=customer.id, role=role)
            for role in ("BUYER", "SELLER")
        ])
        seeded_db.add_all([
            OrderCustomerRole(order_id=item.id, customer_id=customer.id, role="BUYER")
            for item in (another, completed)
        ])
        for day in (2, 3, 4):
            seeded_db.add(OrderEvent(
                event_no=f"EV-ACTIVITY-{day}", order_id=order.id, event_type="BUY", amount=100,
                occurred_on=date(2026, 1, day), is_posted=True, created_at=datetime(2026, 1, day),
                created_by="pytest", updated_by="pytest",
            ))
        seeded_db.flush()
        returned_rows = []
        order_rows = []

        def record_rows(_conn, cursor, statement, _params, _context, _many):
            if "order_events" in statement.lower():
                returned_rows.append(cursor.rowcount)
            elif "order_customer_roles" in statement.lower():
                order_rows.append(cursor.rowcount)

        connection = seeded_db.connection()
        event.listen(connection, "after_cursor_execute", record_rows)
        try:
            result = get_customer_activity_summary(seeded_db, [customer.id])
        finally:
            event.remove(connection, "after_cursor_execute", record_rows)

        assert result[customer.id]["last_interaction_at"] == datetime(2026, 1, 4)
        assert result[customer.id]["order_roles"] == ["BUYER", "SELLER"]
        assert result[customer.id]["active_order_count"] == 2
        assert returned_rows == [1]
        assert order_rows == [1]

    def test_latest_event_respects_order_owner_scope(self, seeded_db):
        customer = _customer(seeded_db)
        user = _non_admin_user(seeded_db)
        visible, hidden = _order(seeded_db), _order(seeded_db)
        visible.owner_id = user.id
        hidden.owner_id = None
        visible.created_at = hidden.created_at = datetime(2026, 1, 1)
        for order, day in ((visible, 2), (hidden, 4)):
            seeded_db.add(OrderCustomerRole(order_id=order.id, customer_id=customer.id, role="BUYER"))
            seeded_db.add(OrderEvent(
                event_no=f"EV-SCOPE-{day}", order_id=order.id, event_type="BUY", amount=100,
                occurred_on=date(2026, 1, day), is_posted=True, created_at=datetime(2026, 1, day),
                created_by="pytest", updated_by="pytest",
            ))
        seeded_db.flush()

        scoped = get_customer_activity_summary(seeded_db, [customer.id], _scoped_user(user))
        assert scoped[customer.id]["last_interaction_at"] == datetime(2026, 1, 2)
        assert scoped[customer.id]["active_order_count"] == 1


class TestPartiesMerge:
    def test_merge_reassigns_leads(self, seeded_db):
        # 632/633: 来源客户的客户需求迁移到目标
        source = _customer(seeded_db)
        target = _customer(seeded_db)
        seeded_db.commit()
        create_lead(
            seeded_db, customer_id=source.id, request_type="FIND_ACCOUNT",
            target="找号", actor="pytest",
        )
        seeded_db.commit()
        merge_customers(
            seeded_db, source_customer_id=source.id, target_customer_id=target.id,
            reason="重复建档", actor="admin",
        )
        migrated = seeded_db.scalars(
            select(CustomerLead).where(CustomerLead.customer_id == target.id)
        ).all()
        assert len(migrated) == 1

    def test_merge_skips_existing_extra(self, seeded_db):
        # 654: 目标已存在同字段扩展值时跳过（保留目标值）
        source = _customer(seeded_db)
        target = _customer(seeded_db)
        seeded_db.commit()
        source.form_extra = {"k1": "来源值"}
        target.form_extra = {"k1": "目标值"}
        seeded_db.commit()
        # 不应抛错；来源仍被标记为 MERGED
        merge_customers(
            seeded_db, source_customer_id=source.id, target_customer_id=target.id,
            reason="重复建档", actor="admin",
        )
        assert source.status == "MERGED"


class TestPartiesLeadGuards:
    def test_lead_actions_persist_action_operators(self, seeded_db):
        lead = create_lead(
            seeded_db,
            customer_id=_customer(seeded_db).id,
            request_type="FIND_ACCOUNT",
            target="动作操作人",
            actor="pytest",
            operator_user_ids=[1, 2],
        )
        close_lead(
            seeded_db,
            lead.id,
            reason="已完成",
            actor="pytest",
            operator_user_ids=[2],
        )

        rows = list_operation_operators(
            seeded_db,
            entity_type="lead",
            entity_id=lead.lead_no,
        )

        assert {row.operation_key: row.operator_user_ids for row in rows} == {
            "CREATE": [1, 2],
            "CLOSE": [2],
        }

    def test_get_lead_missing(self, seeded_db):
        # 697: 需求不存在 -> NotFound
        with pytest.raises(NotFound):
            get_lead(seeded_db, 99999)

    def test_get_lead_scope_excludes(self, seeded_db):
        # 703: 非管理员且 owner 不在可见范围 -> NotFound
        user = _non_admin_user(seeded_db)
        lead = create_lead(
            seeded_db, customer_id=_customer(seeded_db).id, request_type="FIND_ACCOUNT",
            target="x", actor="pytest",
        )
        seeded_db.commit()
        scoped = _scoped_user(user)
        with pytest.raises(NotFound):
            get_lead(seeded_db, lead.id, user=scoped)
        lead.owner_id = user.id
        seeded_db.flush()
        from sqlalchemy import event
        statements = []

        def capture(_conn, _cursor, statement, _parameters, _context, _many):
            sql = statement.lower()
            if sql.lstrip().startswith("select") and "from customer_leads" in sql:
                statements.append(sql)

        event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
        try:
            update_lead(seeded_db, lead.id, user=scoped, actor="pytest", note="更新")
        finally:
            event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
        assert len(statements) == 1
        assert "for update" in statements[0]

    def test_create_lead_invalid_type(self, seeded_db):
        # 729/730: 非法 request_type -> Validation
        cust = _customer(seeded_db)
        with pytest.raises(Validation):
            create_lead(
                seeded_db, customer_id=cust.id, request_type="BADTYPE",
                target="x", actor="pytest",
            )

    def test_create_lead_negative_budget(self, seeded_db):
        # 736: 预算为负 -> Validation
        cust = _customer(seeded_db)
        with pytest.raises(Validation):
            create_lead(
                seeded_db, customer_id=cust.id, request_type="FIND_ACCOUNT",
                target="x", budget=Decimal("-1"), actor="pytest",
            )

    def test_list_leads_invalid_status(self, seeded_db):
        # 784/785: 非法 status -> Validation
        with pytest.raises(Validation):
            list_leads(seeded_db, status="BADSTATUS", limit=10)

    def test_list_leads_keyword(self, seeded_db):
        # 791/792: 关键字过滤分支
        create_lead(
            seeded_db, customer_id=_customer(seeded_db).id, request_type="FIND_ACCOUNT",
            target="守门专用目标", actor="pytest",
        )
        seeded_db.commit()
        rows = list_leads(seeded_db, keyword="守门专用", limit=10)
        assert any("守门专用" in r.target for r in rows)

    def test_lead_search_by_customer_matches_list_and_summary(self, seeded_client, seeded_db):
        customer = _customer(seeded_db, display_name="搜索客户甲")
        create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="目标一", actor="pytest")
        create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="目标二", actor="pytest")
        other = _customer(seeded_db, display_name="其他客户")
        create_lead(seeded_db, customer_id=other.id, request_type="FIND_ACCOUNT", target="目标三", actor="pytest")
        headers = {"X-Dev-User": "admin"}
        page = seeded_client.get("/api/leads/page", params={"keyword": "搜索客户甲", "limit": 1}, headers=headers)
        summary = seeded_client.get("/api/leads/summary", params={"keyword": "搜索客户甲"}, headers=headers)
        assert page.status_code == 200, page.text
        assert summary.status_code == 200, summary.text
        assert page.json()["total"] == summary.json()["total_count"] == 2
        assert len(page.json()["items"]) == 1

    def test_update_lead_not_open(self, seeded_db):
        # 非 OPEN 需求可编辑，关闭状态不改变。
        cust = _customer(seeded_db)
        lead = create_lead(
            seeded_db, customer_id=cust.id, request_type="FIND_ACCOUNT",
            target="x", actor="pytest",
        )
        seeded_db.commit()
        close_lead(seeded_db, lead.id, reason="关闭", actor="pytest")
        seeded_db.commit()
        result = update_lead(seeded_db, lead.id, actor="pytest", note="改")
        assert result.note == "改" and result.status == "CLOSED"

    def test_update_lead_unknown_field(self, seeded_db):
        # 820: 不支持的更新字段 -> Validation
        cust = _customer(seeded_db)
        lead = create_lead(
            seeded_db, customer_id=cust.id, request_type="FIND_ACCOUNT",
            target="x", actor="pytest",
        )
        seeded_db.commit()
        with pytest.raises(Validation):
            update_lead(seeded_db, lead.id, actor="pytest", bogus="y")

    def test_update_lead_negative_budget(self, seeded_db):
        # 836: 更新预算为负 -> Validation
        cust = _customer(seeded_db)
        lead = create_lead(
            seeded_db, customer_id=cust.id, request_type="FIND_ACCOUNT",
            target="x", actor="pytest",
        )
        seeded_db.commit()
        with pytest.raises(Validation):
            update_lead(
                seeded_db, lead.id, actor="pytest", budget=Decimal("-1")
            )

    def test_update_lead_invalid_owner(self, seeded_db):
        # 838: owner_id 非法 -> _validate_owner_id -> Validation
        cust = _customer(seeded_db)
        lead = create_lead(
            seeded_db, customer_id=cust.id, request_type="FIND_ACCOUNT",
            target="x", actor="pytest",
        )
        seeded_db.commit()
        with pytest.raises(Validation):
            update_lead(seeded_db, lead.id, actor="pytest", owner_id=-1)

    def test_convert_lead_not_open(self, seeded_db):
        # 883: 非 OPEN 需求不可转单 -> Conflict
        cust = _customer(seeded_db)
        lead = create_lead(
            seeded_db, customer_id=cust.id, request_type="FIND_ACCOUNT",
            target="x", actor="pytest",
        )
        seeded_db.commit()
        close_lead(seeded_db, lead.id, reason="关闭", actor="pytest")
        seeded_db.commit()
        with pytest.raises(Conflict):
            convert_lead(
                seeded_db, lead.id, order_no="HS0001", actor="pytest"
            )

    def test_convert_lead_order_missing(self, seeded_db):
        # 886: 订单不存在 -> NotFound
        cust = _customer(seeded_db)
        lead = create_lead(
            seeded_db, customer_id=cust.id, request_type="FIND_ACCOUNT",
            target="x", actor="pytest",
        )
        seeded_db.commit()
        with pytest.raises(NotFound):
            convert_lead(
                seeded_db, lead.id, order_no="HS99999", actor="pytest"
            )

    def test_convert_lead_order_scope_excludes(self, seeded_db):
        # 891: 订单不在用户可见范围 -> NotFound
        user = _non_admin_user(seeded_db)
        scoped = _scoped_user(user)
        cust = _customer(seeded_db)
        lead = create_lead(
            seeded_db, customer_id=cust.id, request_type="FIND_ACCOUNT",
            target="x", actor="pytest", owner_id=user.id,
        )
        from app.customers.leads.leads_queries import list_lead_order_options
        order = create_order(seeded_db, order_type="HS", trade_date=date.today(), actor="pytest",
                             customer_roles=[(cust.id, "BUYER")])
        seeded_db.commit()
        assert list_lead_order_options(seeded_db, lead.id, scoped, "") == []
        with pytest.raises(NotFound):
            convert_lead(seeded_db, lead.id, order_no=order.order_no, confirmed_order_no=order.order_no,
                         actor="pytest", user=scoped)

    def test_close_lead_not_open(self, seeded_db):
        # 917: 非 OPEN 需求不可关闭 -> Conflict
        cust = _customer(seeded_db)
        lead = create_lead(
            seeded_db, customer_id=cust.id, request_type="FIND_ACCOUNT",
            target="x", actor="pytest",
        )
        seeded_db.commit()
        close_lead(seeded_db, lead.id, reason="关闭", actor="pytest")
        seeded_db.commit()
        with pytest.raises(Conflict):
            close_lead(seeded_db, lead.id, reason="再关闭", actor="pytest")


class TestPolicyAllocationGuards:
    def test_buy_actor_not_found(self, seeded_db):
        # 543: BUY 动作执行人不是用户 -> 无法绑定收益人
        order = _sold_order(seeded_db)
        _add_buy_event(seeded_db, order, created_by="ghostuser")  # 最新 BUY 事件执行人不是用户
        seeded_db.commit()
        items = _compliant_items()
        with pytest.raises(Validation, match="BUY 动作执行人不存在"):
            policy_allocations.set_allocations(seeded_db, order.id, items=items, actor="pytest")

    def test_sell_actor_not_found(self, seeded_db):
        # 553: 售出动作执行人不是用户 -> 无法绑定收益人。
        # 现行 resolve_action_actor_ids 优先取 SELL 事件的执行人；事件存在时合同分支
        # （原「售出动作执行人不存在」）不再进入，故改用事件分支的同义校验。
        order = _sold_order(seeded_db)
        # 目标分支是「SELL 执行人不存在」；补重新买入避免连续 SELL 先命中利润成本守卫。
        seeded_db.add(OrderEvent(
            event_no=f"EV-REBUY-{order.id}", order_id=order.id, event_type="BUY",
            amount=Decimal("100"), occurred_on=date.today(), is_posted=True,
            created_at=datetime.now(), created_by="seeduser1", updated_by="seeduser1",
        ))
        seeded_db.add(OrderEvent(
            event_no=f"EV-SOLD-GHOST-{order.id}",
            order_id=order.id, event_type="SELL", amount=Decimal("200"),
            occurred_on=date.today() + timedelta(days=1), is_posted=True,
            created_at=datetime.now(), created_by="ghostuser", updated_by="ghostuser",
        ))
        seeded_db.commit()
        items = _compliant_items()
        with pytest.raises(Validation, match="SELL 动作执行人不存在"):
            policy_allocations.set_allocations(seeded_db, order.id, items=items, actor="pytest")

    def test_invalid_allocation_type(self, seeded_db):
        # 581: 分配项类型非法（在合规基线上仅把 BUY 改为 BAD）
        order = _sold_order(seeded_db)
        items = _compliant_items()
        items[0]["allocation_type"] = "BAD"
        with pytest.raises(Validation, match="分配项必须为"):
            policy_allocations.set_allocations(seeded_db, order.id, items=items, actor="pytest")

    def test_duplicate_allocation_type(self, seeded_db):
        # 583 → 2026-11-05 新口径：一个动作多人时按人数各录一行、份额均分，
        # 「项类型」允许重复；判重改为 (allocation_type, user_id)，同一动作同一人员不可重复。
        # 合规模板上加一行与 BUY 同 user_id 的重复项。
        order = _sold_order(seeded_db)
        items = _compliant_items()
        items.append({"allocation_type": "BUY", "user_id": 1, "role": "SALES", "allocation_rate": "0"})
        with pytest.raises(Validation, match="同一动作下同一人员不可重复分润"):
            policy_allocations.set_allocations(seeded_db, order.id, items=items, actor="pytest")

    def test_company_with_user_rejected(self, seeded_db):
        # 586: 公司收益不绑定人员（合规模板上仅给 COMPANY 绑人）
        order = _sold_order(seeded_db)
        items = _compliant_items(company_user=1)
        with pytest.raises(Validation, match="公司收益不绑定人员"):
            policy_allocations.set_allocations(seeded_db, order.id, items=items, actor="pytest")

    def test_operation_without_user_rejected(self, seeded_db):
        # 588: 运营收益必须绑定人员。现行口径下 complete_allocations 先于
        # set_action_allocations 拦截「有份额却无人员」，文案随之迁移（2026-11 校验链调整）。
        order = _sold_order(seeded_db)
        items = _compliant_items(operation_user=None)
        with pytest.raises(Validation, match="有分润份额的动作必须选择人员"):
            policy_allocations.set_allocations(seeded_db, order.id, items=items, actor="pytest")

    def test_buy_recipient_mismatch(self, seeded_db):
        # 594: 买号收益人必须绑定对应动作执行人（BUY 执行人是用户1，收益人给2）
        order = _sold_order(seeded_db)
        _add_buy_event(seeded_db, order, created_by="seeduser1")  # 执行人 = 用户 1
        seeded_db.commit()
        items = _compliant_items(buy_user=2)
        with pytest.raises(Validation, match="BUY 收益人必须绑定对应动作执行人"):
            policy_allocations.set_allocations(seeded_db, order.id, items=items, actor="pytest")

    def test_staff_rate_cannot_exceed_allocable(self, seeded_db):
        # 624 → 现行口径：complete_allocations 自动把余量补到最后一人，不再要求手填凑满
        # 100%；替代守卫是「人员比例不得超过扣除公司比例后的可分配比例」（规则2 公司40%→上限60%）。
        order = _sold_order(seeded_db)
        items = _compliant_items()
        items[2]["allocation_rate"] = "70"  # OPERATION 70% > 可分配 60%
        with pytest.raises(Validation, match="人员分润比例不能超过扣除公司比例后的可分配比例"):
            policy_allocations.set_allocations(seeded_db, order.id, items=items, actor="pytest")


def test_customer_activity_summary_accepts_large_customer_sets(seeded_db):
    summary = get_customer_activity_summary(seeded_db, list(range(1, 65537)))
    assert len(summary) == 65536
    assert summary[65536]["active_order_count"] == 0
