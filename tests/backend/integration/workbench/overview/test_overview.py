"""API-01 / CALC-01 工作台欢迎时段、总览接口、个人收益与周期汇总。"""

from datetime import date
from decimal import Decimal

_SCHEDULE_URL = "/api/workbench/day-schedule"
_LOGIN_BACKGROUND_URL = "/api/workbench/login-background"
_DEFAULT_SCHEDULE = {
    "predawn": {"start": "00:00", "greeting": "凌晨好"},
    "morning": {"start": "06:00", "greeting": "上午好"},
    "noon": {"start": "11:00", "greeting": "中午好"},
    "afternoon": {"start": "13:00", "greeting": "下午好"},
    "evening": {"start": "18:00", "greeting": "晚上好"},
}


def test_workbench_day_schedule_shared_across_accounts_and_audited(client, db, headers, viewer_headers):
    """管理员设置工作台时段后其他账号可读，旧草稿不得覆盖新设置。"""
    from sqlalchemy import select
    from app.domain.foundation import AuditLog
    from app.domain.options import OptionSet

    first = client.get(_SCHEDULE_URL, headers=viewer_headers)
    assert first.status_code == 200, first.text
    assert "no-store" in first.headers["cache-control"]
    assert first.json() == {"schedule": _DEFAULT_SCHEDULE}
    code = "WORKBENCH_DAY_SCHEDULE"
    assert db.scalar(select(OptionSet).where(OptionSet.code == code)) is None

    changed = {**_DEFAULT_SCHEDULE, "predawn": {"start": "01:20", "greeting": "夜深了"},
               "evening": {"start": "19:35", "greeting": "  辛苦了  "}}
    expected = {**changed, "evening": {"start": "19:35", "greeting": "辛苦了"}}
    saved = client.put(_SCHEDULE_URL, headers=headers, json={
        "schedule": changed, "expected_schedule": _DEFAULT_SCHEDULE,
    })
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"schedule": expected}
    db.expire_all()
    stale = client.put(_SCHEDULE_URL, headers=headers, json={
        "schedule": _DEFAULT_SCHEDULE, "expected_schedule": _DEFAULT_SCHEDULE,
    })
    assert stale.status_code == 409 and stale.json()["code"] == "VERSION_CONFLICT"
    assert client.get(_SCHEDULE_URL, headers=viewer_headers).json() == {"schedule": expected}
    audit = db.scalars(select(AuditLog).where(AuditLog.entity_type == "option_set", AuditLog.entity_id == code)).one()
    assert audit.actor == "admin"
    assert audit.before_json == first.json() and audit.after_json == saved.json()
    restored = client.put(_SCHEDULE_URL, headers=headers, json={
        "schedule": _DEFAULT_SCHEDULE, "expected_schedule": expected,
    })
    assert restored.status_code == 200 and client.get(_SCHEDULE_URL, headers=viewer_headers).json() == first.json()


def test_workbench_day_schedule_requires_login_and_admin_even_for_dictionary_managers(client, db, viewer_headers):
    """未登录不可访问，有字典管理权限的非管理员仍不能修改全员欢迎语。"""
    from app.domain.users import CustomRole

    payload = {"schedule": {**_DEFAULT_SCHEDULE, "noon": {"start": "11:15", "greeting": "午安"}},
               "expected_schedule": _DEFAULT_SCHEDULE}
    assert client.get(_SCHEDULE_URL).status_code == 401
    assert client.put(_SCHEDULE_URL, json=payload).status_code == 401
    db.add(CustomRole(code="VIEWER", name="自定义字典管理员", permissions=["option-set.manage"]))
    db.flush()
    allowed = client.post("/api/option-sets", headers=viewer_headers, json={"code": "TEST_ROLE_DICT", "label": "测试"})
    assert allowed.status_code == 201, allowed.text
    assert client.put(_SCHEDULE_URL, json=payload, headers=viewer_headers).status_code == 403
    assert client.get(_SCHEDULE_URL, headers=viewer_headers).json() == {"schedule": _DEFAULT_SCHEDULE}


def test_workbench_day_schedule_validates_image_target_and_checks_current_digest(client, headers, viewer_headers):
    """工作台图片接口要求登录，不能以直接提交哈希代替上传。"""
    digest = "a" * 64
    url = f"{_SCHEDULE_URL}/images/morning/{digest}"
    assert client.get(url).status_code == 401
    assert client.get(url, headers=viewer_headers).status_code == 404
    payload = {"schedule": _DEFAULT_SCHEDULE, "expected_schedule": _DEFAULT_SCHEDULE}
    assert client.put(_SCHEDULE_URL, json={**payload, "images": {"winter": None}}, headers=headers).status_code == 422
    assert client.put(_SCHEDULE_URL, json={**payload, "images": {"morning": None}}, headers=viewer_headers).status_code == 403
    for invalid in ("", "A" * 64, "f" * 63, digest):
        forged = {**_DEFAULT_SCHEDULE, "morning": {**_DEFAULT_SCHEDULE["morning"], "image": invalid}}
        attempt = client.put(_SCHEDULE_URL, json={**payload, "schedule": forged}, headers=headers)
        assert attempt.status_code == 422, attempt.text
    assert client.get(_SCHEDULE_URL, headers=viewer_headers).json() == {"schedule": _DEFAULT_SCHEDULE}


def test_workbench_day_schedule_uses_saved_image_hash_for_conflicts_and_audit(client, headers, viewer_headers, db):
    """替换图片后旧配置提交不得覆盖，审计和响应仅包含哈希，其他时段不可复用该地址。"""
    from base64 import b64encode
    from sqlalchemy import select
    from app.domain.foundation import AuditLog

    encoded = b64encode(_schedule_image_data("PNG", (180, 60), "cyan")).decode("ascii")
    base = {"schedule": _DEFAULT_SCHEDULE, "expected_schedule": _DEFAULT_SCHEDULE}
    saved = client.put(_SCHEDULE_URL, headers=headers, json={**base, "images": {"morning": encoded}})
    assert saved.status_code == 200, saved.status_code
    schedule = saved.json()["schedule"]
    digest = schedule["morning"]["image"]
    assert saved.json() == {"schedule": {**_DEFAULT_SCHEDULE, "morning": {**_DEFAULT_SCHEDULE["morning"], "image": digest}}}
    assert client.get(f"{_SCHEDULE_URL}/images/noon/{digest}", headers=viewer_headers).status_code == 404
    stale = client.put(_SCHEDULE_URL, headers=headers, json={**base, "images": {"morning": None}})
    assert stale.status_code == 409 and stale.json()["code"] == "VERSION_CONFLICT"
    forged = client.put(_SCHEDULE_URL, headers=headers, json={"schedule": _DEFAULT_SCHEDULE, "expected_schedule": schedule})
    assert forged.status_code == 422
    assert client.get(f"{_SCHEDULE_URL}/images/morning/{digest}", headers=viewer_headers).status_code == 200
    audit = db.scalars(select(AuditLog).where(AuditLog.entity_id == "WORKBENCH_DAY_SCHEDULE")).one()
    assert audit.after_json == saved.json()
    changed = {**schedule, "morning": {**schedule["morning"], "start": "05:55"}}
    edited = client.put(_SCHEDULE_URL, headers=headers, json={"schedule": changed, "expected_schedule": schedule})
    assert edited.status_code == 200 and edited.json() == {"schedule": changed}


def test_workbench_day_schedule_does_not_overwrite_existing_custom_dictionary(client, headers, db):
    """保留旧版已占用同名编码的普通词典，避免被当作全员设置读取或覆盖。"""
    from app.domain.options import OptionSet

    row = OptionSet(code="WORKBENCH_DAY_SCHEDULE", label="历史自定义词典", group="GENERAL", editable=True, options=[])
    db.add(row)
    db.flush()
    response = client.put(_SCHEDULE_URL, headers=headers, json={
        "schedule": _DEFAULT_SCHEDULE, "expected_schedule": _DEFAULT_SCHEDULE,
    })
    assert response.status_code == 422
    db.refresh(row)
    assert row.options == [] and row.editable
    row.options = [{"value": "OLD", "label": "旧内容"}]
    db.flush()
    assert client.get(_SCHEDULE_URL, headers=headers).json() == {"schedule": _DEFAULT_SCHEDULE}


def test_workbench_day_schedule_rejects_invalid_boundaries_and_greetings(client, headers):
    """五段必须齐全且严格递增，拒绝非法时间、空白和过长的欢迎语及缺失的原配置。"""
    valid = _DEFAULT_SCHEDULE
    assert client.put(_SCHEDULE_URL, headers=headers, json={"schedule": valid}).status_code == 422
    invalid = [
        {key: value for key, value in valid.items() if key != "noon"},
        {**valid, "extra": valid["noon"]},
        {**valid, "morning": {**valid["morning"], "extra": True}},
        *({**valid, "morning": {"start": time, "greeting": "早上好"}} for time in ("6:00", "06:60", "11:00", "12:00")),
        {**valid, "evening": {"start": "24:00", "greeting": "晚安"}},
        *({**valid, "noon": {"start": "11:15", "greeting": text}} for text in ("  ", "好" * 41, "晚\x00好")),
    ]
    for schedule in invalid:
        result = client.put(_SCHEDULE_URL, headers=headers, json={"schedule": schedule, "expected_schedule": valid})
        assert result.status_code == 422, (schedule, result.text)
    assert client.get(_SCHEDULE_URL, headers=headers).json() == {"schedule": valid}


def test_summary_rejects_missing_personal_earnings_state():
    import pytest
    from pydantic import ValidationError
    from app.workbench.overview.schemas import WorkbenchSummaryOut

    with pytest.raises(ValidationError, match="personal_earnings_pending"):
        WorkbenchSummaryOut.model_validate({
            "period": None, "orders": None, "personal_orders": None,
            "personal_customers": None, "personal_earnings": None,
            "inventory": None, "installments": None,
        })


def test_inventory_cost_alert_only_above_limit(seeded_db, seeded_client, headers):
    from sqlalchemy import select
    from app.domain.options import OptionSet
    from app.shared.options.fixed_option_codes import REMINDER_CODE
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event

    order = create_order(seeded_db, order_type="HS", trade_date=date.today(), actor="pytest", form_extra={"business_responsible_ids": [1]},
                         account_snapshot={"game_account": "inventory-cost-alert"})
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("500"), occurred_on=date.today(), actor="pytest")
    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    if setting is None:
        setting = OptionSet(code=REMINDER_CODE, label="业务提醒", group="BUSINESS", editable=False)
        seeded_db.add(setting)

    def alert(limit):
        setting.options = [{"value": "inventory_cost_limit", "label": limit}]
        seeded_db.flush()
        return seeded_client.get("/api/workbench/summary", headers=headers).json()["inventory"].get("cost_alert")

    assert alert("500") is None
    assert alert("499.99") == {"cost": "500.00", "limit": "499.99"}


def test_workbench_order_counts_preserve_scope_in_one_aggregate(seeded_db):
    """总量与本人操作量口径不同，但不应重复扫描订单。"""
    from sqlalchemy import event, select

    from app.shared.orders.order_filters import mine_order_condition
    from app.business.orders.querying.query_summaries import workbench_order_counts
    from app.core.security import CurrentUser
    from app.domain.trade_models.order import Order, OrderEvent
    from app.domain.users import Team, User
    from app.workbench.overview.service import workbench_summary

    user = CurrentUser.build(id=2, username="operator", roles=["OPERATOR"], owner_scope="SELF")
    orders = [
        Order(order_no="HS-SCOPE-1", order_type="HS", trade_date=date(2026, 11, 20),  form_extra={"business_responsible_ids": [2]}),
        Order(order_no="HS-SCOPE-2", order_type="HS", trade_date=date(2026, 11, 20),  form_extra={"business_responsible_ids": [1]}),
        Order(order_no="HS-SCOPE-3", order_type="HS", trade_date=date(2026, 11, 20),  form_extra={"business_responsible_ids": [2]}),
        Order(order_no="HS-SCOPE-4", order_type="HS", trade_date=date(2026, 11, 20),  form_extra={"business_responsible_ids": [1]}),
        Order(order_no="HS-SCOPE-5", order_type="HS", trade_date=date(2026, 11, 20), form_extra={"business_responsible_ids": [1]}),
        Order(order_no="HS-SCOPE-6", order_type="HS", trade_date=date(2026, 10, 20),  form_extra={"business_responsible_ids": [2]}),
    ]
    orders[1].status = "COMPLETED"
    orders[3].status = "CANCELLED"
    seeded_db.add_all(orders)
    seeded_db.flush()
    seeded_db.add(OrderEvent(
        event_no="EV-SCOPE-1", order_id=orders[4].id, event_type="SELL", amount=Decimal("1.00"),
        occurred_on=date(2026, 11, 20), is_posted=True, operator_user_ids=[2],
    ))
    seeded_db.flush()
    statements = []

    def record(_conn, _cursor, statement, _params, _context, _many):
        statements.append(" ".join(statement.lower().split()))

    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", record)
    try:
        result = workbench_summary(seeded_db, user=user, from_date=date(2026, 11, 1), to_date=date(2026, 11, 30))
    finally:
        event.remove(connection, "before_cursor_execute", record)

    assert result["orders"]["total_count"] == 2
    assert result["personal_orders"] == 2
    count_queries = [sql for sql in statements if "visible_orders as" in sql or "order_customer_roles" in sql
                     or sql.startswith(("select orders.status, count(orders.id)", "select count(orders.id)"))]
    assert len(count_queries) == 1
    assert "order_customer_roles" in count_queries[0]
    # 合并后的语句还包含独立库存和合约范围。订单计数自身仍只扫一次可见订单。
    from app.business.orders.querying.query_summaries import workbench_order_counts_query
    count_sql = " ".join(str(workbench_order_counts_query(
        seeded_db, user=user, trade_date_from=date(2026, 11, 1), trade_date_to=date(2026, 11, 30),
    ).compile(connection)).lower().split())
    assert count_sql.count("from orders ") == 1
    assert "left outer join order_events" not in count_sql
    assert "from order_events" in count_sql and "limit " in count_sql
    assert "join orders " not in count_sql
    assert result["personal_customers"] == 0

    period = {"trade_date_from": date(2026, 11, 1), "trade_date_to": date(2026, 11, 30)}
    personal_ids = set(seeded_db.scalars(select(Order.id).where(
        Order.trade_date >= period["trade_date_from"],
        Order.trade_date <= period["trade_date_to"],
        mine_order_condition(user.id),
    )))
    assert personal_ids == {orders[0].id, orders[2].id, orders[4].id}
    from app.business.orders.querying.queries import list_orders
    page = list_orders(seeded_db, user=user, mine=True, **period)
    assert {order.id for order in page.orders} == {orders[0].id, orders[2].id}
    assert result["personal_orders"] == page.total == 2
    admin = CurrentUser.build(id=2, username="admin", roles=["ADMIN"], owner_scope="ALL")
    assert workbench_order_counts(seeded_db, user=admin, **period) == (5, 3, 0)
    orders_only = CurrentUser.build(
        id=2, username="limited", roles=["CUSTOM_ORDERS"], owner_scope="ALL",
        custom_permissions=frozenset({"order.read"}),
    )
    statements.clear()
    event.listen(connection, "before_cursor_execute", record)
    try:
        assert workbench_order_counts(seeded_db, user=orders_only, **period) == (5, 3, None)
    finally:
        event.remove(connection, "before_cursor_execute", record)
    assert len(statements) == 1
    assert "order_customer_roles" not in statements[0] and "customers" not in statements[0]
    seeded_db.get(User, 1).team_ids = [42]
    seeded_db.get(User, 2).team_ids = [42]
    seeded_db.flush()
    team = CurrentUser.build(id=2, username="operator", roles=["OPERATOR"], owner_scope="TEAM", team_ids=[42])
    assert workbench_order_counts(seeded_db, user=team, **period) == (2, 2, 0)
    seeded_db.add(Team(id=42, code="OVERVIEW", name="工作台团队", is_active=True))
    seeded_db.flush()
    assert workbench_order_counts(seeded_db, user=team, **period) == (5, 3, 0)
    assert workbench_order_counts(seeded_db, user=team, trade_date_from=date(2027, 1, 1)) == (0, 0, 0)
    # 再售更换操作人，不能因旧售出命中过本人而重复计数。未过账记录不影响归属。
    for number, posted, operator in ((2, True, 1), (3, False, 2)):
        seeded_db.add(OrderEvent(
            event_no=f"EV-SCOPE-{number}", order_id=orders[4].id, event_type="SELL", amount=Decimal("1.00"),
            occurred_on=date(2026, 11, 20 + number), is_posted=posted, operator_user_ids=[operator],
        ))
    seeded_db.flush()
    assert workbench_order_counts(seeded_db, user=admin, **period) == (5, 2, 0)


def test_workbench_batches_only_required_settings(seeded_db):
    """默认期间和有权查看的库存提醒共用一次查询，自定义期间不读取期间配置。"""
    from sqlalchemy import event

    from app.core.security import CurrentUser, PERM_INVENTORY_READ
    from app.shared.business_period import PERIOD_CONFIG_CODE
    from app.shared.options.fixed_option_codes import REMINDER_CODE
    from app.workbench.overview.service import workbench_summary

    connection = seeded_db.connection()
    reads = []

    def record(_conn, _cursor, statement, params, _context, _many):
        if "from option_sets" in " ".join(statement.lower().split()):
            reads.append(set(value for value in params.values() if isinstance(value, str)))

    event.listen(connection, "before_cursor_execute", record)
    try:
        for inventory in (False, True):
            user = CurrentUser.build(
                id=1, username="limited", roles=["CUSTOM_OVERVIEW"], owner_scope="ALL",
                custom_permissions=frozenset([PERM_INVENTORY_READ] if inventory else []),
            )
            for dates in ({}, {"all_time": True}, {"from_date": date(2026, 1, 1), "to_date": date(2026, 1, 2)}):
                reads.clear()
                result = workbench_summary(seeded_db, user=user, **dates)
                expected = set() if dates else {PERIOD_CONFIG_CODE}
                if inventory:
                    expected.add(REMINDER_CODE)
                assert reads == ([expected] if expected else [])
                assert (result["inventory"] is not None) == inventory
    finally:
        event.remove(connection, "before_cursor_execute", record)


def test_workbench_summary_exposes_one_backend_aggregate(seeded_client, headers, monkeypatch):
    monkeypatch.setattr("app.workbench.overview.service.personal_commission_total", lambda *args, **kwargs: Decimal("123.45"))
    response = seeded_client.get("/api/workbench/summary", headers=headers)

    assert response.status_code == 200, response.text
    payload = response.json()
    assert set(payload) == {
        "period",
        "orders",
        "personal_orders",
        "personal_customers",
        "personal_earnings",
        "personal_earnings_pending",
        "inventory",
        "installments",
    }
    assert set(payload["period"]) == {"from", "to"}
    assert set(payload["orders"]) == {"total_count"}
    assert payload["personal_earnings_pending"] is False
    assert payload["personal_earnings"] == "123.45"
    assert seeded_client.get("/api/stocks/dashboard-summary", headers=headers).status_code in {404, 405}





def test_workbench_order_cards_use_the_current_period(seeded_client, seeded_db, headers, monkeypatch):
    calls = []
    class FixedDate(date):
        @classmethod
        def today(cls):
            return cls(2026, 11, 20)

    monkeypatch.setattr("app.workbench.overview.service.date", FixedDate)

    from app.business.orders.querying.query_summaries import workbench_order_counts_query

    def capture_order_counts(session, **kwargs):
        calls.append(kwargs)
        return workbench_order_counts_query(session, **kwargs)

    monkeypatch.setattr("app.workbench.overview.service.workbench_order_counts_query", capture_order_counts)

    response = seeded_client.get("/api/workbench/summary", headers=headers)

    assert response.status_code == 200, response.text
    assert len(calls) == 1
    expected = {"trade_date_from": date(2026, 11, 16), "trade_date_to": date(2026, 12, 15)}
    assert calls[0]["trade_date_from"] == expected["trade_date_from"]
    assert calls[0]["trade_date_to"] == expected["trade_date_to"]
    calls.clear()
    response = seeded_client.get("/api/workbench/summary", headers=headers, params={"from": "2026-01-02", "to": "2026-02-04"})
    assert response.status_code == 200, response.text
    assert response.json()["period"] == {"from": "2026-01-02", "to": "2026-02-04"}
    assert all(call["trade_date_from"] == date(2026, 1, 2) and call["trade_date_to"] == date(2026, 2, 4) for call in calls)
    assert seeded_client.get("/api/workbench/summary", headers=headers, params={"from": "2026-02-04", "to": "2026-01-02"}).status_code == 422
    assert seeded_client.get("/api/workbench/summary", headers=headers, params={"from": "2026-01-02"}).status_code == 422
    calls.clear()
    response = seeded_client.get("/api/workbench/summary", headers=headers, params={"all_time": "true"})
    assert response.status_code == 200, response.text
    assert response.json()["period"] is None
    assert all(call["trade_date_from"] is None and call["trade_date_to"] is None for call in calls)
    assert seeded_client.get("/api/workbench/summary", headers=headers, params={"all_time": "true", "from": "2026-01-02", "to": "2026-02-04"}).status_code == 422
    from app.domain.options import OptionSet
    setting = OptionSet(code="BUSINESS_PERIOD", label="当期设置", group="BUSINESS", editable=False, options=[{"value": "start_day", "label": "10"}], created_by="pytest", updated_by="pytest")
    seeded_db.add(setting)
    seeded_db.flush()
    response = seeded_client.get("/api/workbench/summary", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["period"] == {"from": "2026-11-10", "to": "2026-12-09"}
    from app.shared.business_period import business_period
    assert business_period(date(2028, 2, 28), 31) == (date(2028, 1, 31), date(2028, 2, 28))
    assert business_period(date(2028, 2, 29), 31) == (date(2028, 2, 29), date(2028, 3, 30))


def test_workbench_customer_count_follows_customer_read_permission(seeded_client, viewer_headers, operator_headers):
    for user_headers, allowed in ((viewer_headers, False), (operator_headers, True)):
        customers = seeded_client.get("/api/customers", params={"mine_orders": True}, headers=user_headers)
        summary = seeded_client.get("/api/workbench/summary", params={"all_time": True}, headers=user_headers)
        assert summary.status_code == 200
        assert summary.json()["personal_orders"] is not None
        if allowed:
            assert customers.status_code == 200
            assert summary.json()["personal_customers"] == customers.json()["total"]
        else:
            assert customers.status_code == 403
            assert summary.json()["personal_customers"] is None


def _schedule_image_data(fmt, size, color, **save_options):
    from io import BytesIO
    from PIL import Image

    output = BytesIO()
    source = Image.new("RGB", size, "red")
    # 居中裁切后应只留下色带，不能压扁两侧红色区域。
    width, height = size
    band = min(width // 3, height)
    source.paste(color, (0, (height - band) // 2, width, (height + band) // 2))
    source.save(output, fmt, **save_options)
    return output.getvalue()


def test_workbench_day_schedule_images_replace_crop_and_reset(client, headers, viewer_headers):
    """欢迎图经居中裁切、转码并限制尺寸，刷新或重置后不能再读取旧图。"""
    from base64 import b64encode
    from hashlib import sha256
    from io import BytesIO
    from PIL import Image

    def save(image):
        schedule = client.get(_SCHEDULE_URL, headers=headers).json()["schedule"]
        result = client.put(_SCHEDULE_URL, headers=headers, json={
            "schedule": schedule, "expected_schedule": schedule, "images": {"morning": image},
        })
        assert result.status_code == 200, result.status_code
        return result.json()["schedule"]

    previous = None
    for fmt, size, color, target in [
        ("JPEG", (1500, 850), "lime", (1440, 480)),
        ("PNG", (240, 160), "blue", (240, 80)),
        ("WEBP", (300, 200), "cyan", (300, 100)),
    ]:
        data = _schedule_image_data(fmt, size, color)
        saved = save(b64encode(data).decode("ascii"))
        digest = saved["morning"]["image"]
        path = f"{_SCHEDULE_URL}/images/morning/{digest}"
        response = client.get(path, headers=viewer_headers)
        assert response.status_code == 200
        assert response.headers["content-type"] == "image/webp"
        assert response.headers["cache-control"] == "private, no-store"
        assert response.headers["x-content-type-options"] == "nosniff"
        assert sha256(response.content).hexdigest() == digest
        with Image.open(BytesIO(response.content)) as image:
            assert image.format == "WEBP" and image.size == target
            # 有损编码的裁切边缘可能带入邻接色，检查内侧是否仍有红色区域。
            interior = image.crop((0, 5, image.width, image.height - 5))
            assert interior.getchannel("R").getextrema()[1] < 40
        if previous is not None:
            assert client.get(previous, headers=headers).status_code == 404
        previous = path
    assert save(None) == _DEFAULT_SCHEDULE
    assert client.get(previous, headers=headers).status_code == 404


def test_workbench_day_schedule_images_invalid_batch_is_atomic(client, headers, db):
    """不支持、损坏、动画、超出边界或过大的文件导致整批欢迎图和时间配置都不生效。"""
    from base64 import b64encode
    from PIL import Image
    from sqlalchemy import select
    from app.domain.options import OptionSet
    from app.shared.options.fixed_option_codes import WORKBENCH_DAY_IMAGE_CODES

    valid = _schedule_image_data("PNG", (60, 20), "blue")
    initial = client.put(_SCHEDULE_URL, headers=headers, json={
        "schedule": _DEFAULT_SCHEDULE, "expected_schedule": _DEFAULT_SCHEDULE,
        "images": {"noon": b64encode(valid).decode("ascii")},
    })
    assert initial.status_code == 200
    saved = initial.json()["schedule"]
    noon = f'{_SCHEDULE_URL}/images/noon/{saved["noon"]["image"]}'
    changed = {**saved, "evening": {"start": "19:00", "greeting": "晚安"}}
    invalid = [
        b"not an image", valid[:30], _schedule_image_data("BMP", (60, 20), "blue"),
        _schedule_image_data("PNG", (60, 20), "blue", save_all=True, append_images=[Image.new("RGB", (60, 20))]),
        _schedule_image_data("PNG", (16385, 3), "blue"), valid.ljust(5 * 1024 * 1024 + 1, b"0"),
    ]
    for value in ["bad$base64", *(b64encode(data).decode("ascii") for data in invalid)]:
        response = client.put(_SCHEDULE_URL, headers=headers, json={
            "schedule": changed, "expected_schedule": saved,
            "images": {"noon": None, "morning": b64encode(valid).decode("ascii"), "evening": value},
        })
        assert response.status_code == 422 and value not in response.text
    assert client.get(_SCHEDULE_URL, headers=headers).json()["schedule"] == saved
    assert client.get(noon, headers=headers).status_code == 200
    assert db.scalar(select(OptionSet.id).where(OptionSet.code == WORKBENCH_DAY_IMAGE_CODES["morning"])) is None


def test_login_background_exposes_only_current_configured_images_and_periods(client, headers, viewer_headers):
    """登录前只能读公开时段及其现用图片，替换或恢复默认后旧图片地址失效。"""
    from base64 import b64encode

    defaults = {key: {"start": period["start"]} for key, period in _DEFAULT_SCHEDULE.items()}
    initial = client.get(_LOGIN_BACKGROUND_URL)
    assert initial.status_code == 200, initial.text
    assert initial.headers["cache-control"] == "no-store"
    assert initial.json() == {"schedule": defaults}

    updated = {**_DEFAULT_SCHEDULE, "morning": {"start": "06:20", "greeting": "内部欢迎语"}}

    def save(schedule, expected, image):
        result = client.put(_SCHEDULE_URL, headers=headers, json={
            "schedule": schedule, "expected_schedule": expected, "images": {"morning": image},
        })
        assert result.status_code == 200, result.text
        return result.json()["schedule"]

    first = save(updated, _DEFAULT_SCHEDULE, b64encode(_schedule_image_data("PNG", (60, 20), "blue")).decode("ascii"))
    old_digest = first["morning"]["image"]
    first_path = f"{_LOGIN_BACKGROUND_URL}/images/morning/{old_digest}"
    image = client.get(first_path)
    assert image.status_code == 200, image.text
    assert image.headers["content-type"] == "image/webp"
    assert image.headers["cache-control"] == "private, no-store"
    assert image.headers["x-content-type-options"] == "nosniff"
    assert client.get(f"{_LOGIN_BACKGROUND_URL}/images/noon/{old_digest}").status_code == 404

    second = save(first, first, b64encode(_schedule_image_data("PNG", (60, 20), "cyan")).decode("ascii"))
    new_digest = second["morning"]["image"]
    assert client.get(_LOGIN_BACKGROUND_URL).json() == {"schedule": {
        **defaults, "morning": {"start": "06:20", "image": new_digest},
    }}
    assert client.get(first_path).status_code == 404
    second_path = f"{_LOGIN_BACKGROUND_URL}/images/morning/{new_digest}"
    assert client.get(second_path).status_code == 200
    assert client.get(_SCHEDULE_URL).status_code == 401
    assert client.get(f"{_SCHEDULE_URL}/images/morning/{new_digest}").status_code == 401
    payload = {"schedule": second, "expected_schedule": second, "images": {"morning": None}}
    assert client.put(_LOGIN_BACKGROUND_URL, json=payload).status_code == 405
    assert client.put(_SCHEDULE_URL, json=payload).status_code == 401
    assert client.put(_SCHEDULE_URL, headers=viewer_headers, json=payload).status_code == 403

    save(second, second, None)
    assert client.get(_LOGIN_BACKGROUND_URL).json() == {"schedule": {
        **defaults, "morning": {"start": "06:20"},
    }}
    assert client.get(second_path).status_code == 404


def test_delegated_schedule_write_independent_of_dictionary_and_revoked(client, headers, viewer_headers):
    body = {"schedule": {**_DEFAULT_SCHEDULE, "noon": {"start": "11:20", "greeting": "午安"}},
            "expected_schedule": _DEFAULT_SCHEDULE}
    for grants, status in [(["schedule.manage"], 200), ([], 403)]:
        role = client.put("/api/roles/VIEWER", headers=headers, json={"name": "时段维护", "permissions": grants})
        assert role.status_code == 200, role.text
        result = client.put(_SCHEDULE_URL, headers=viewer_headers, json=body)
        assert result.status_code == status, result.text
        assert client.post("/api/option-sets", headers=viewer_headers,
                           json={"code": "NO_DICTIONARY", "label": "未授权"}).status_code == 403
    assert client.get(_SCHEDULE_URL, headers=viewer_headers).json()["schedule"] == body["schedule"]


def test_workbench_installment_counts_skip_amounts(seeded_db, monkeypatch):
    """工作台分期笔数与列表合计同源，不构造金额汇总。"""
    from app.business.installments.queries import totals
    from app.core.security import CurrentUser, PERM_INSTALLMENT_READ
    from app.workbench.overview.service import workbench_summary

    user = CurrentUser.build(
        id=1, username="limited", roles=["CUSTOM_OVERVIEW"], owner_scope="ALL",
        custom_permissions=frozenset([PERM_INSTALLMENT_READ]),
    )
    expected = totals.installment_totals(seeded_db, user=user, contract_type="STOCK_SALE")

    def unexpected_amount(*args, **kwargs):
        raise AssertionError("工作台不需要计算应收金额")

    monkeypatch.setattr(totals, "receivable_amount", unexpected_amount)
    result = workbench_summary(seeded_db, user=user, all_time=True)
    assert result["installments"] == {key: expected[key] for key in ("total_count", "overdue_count")}
    assert result["inventory"] is None
    from app.core.security import PERM_INVENTORY_READ
    from sqlalchemy import event

    combined = CurrentUser.build(
        id=1, username="limited", roles=["CUSTOM_OVERVIEW"], owner_scope="ALL",
        custom_permissions=frozenset([PERM_INSTALLMENT_READ, PERM_INVENTORY_READ]),
    )
    queries = []

    def record(conn, cursor, statement, *args):
        if "dashboard_stocks" in statement or "overdue_count" in statement:
            queries.append(statement)

    engine = seeded_db.get_bind()
    event.listen(engine, "before_cursor_execute", record)
    try:
        both = workbench_summary(seeded_db, user=combined, all_time=True)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert both["installments"] == result["installments"]
    assert both["inventory"] is not None and "cost_alert" not in both["inventory"]
    assert len(queries) == 1


def test_workbench_cards_share_one_statement_without_customer_access(seeded_db):
    """订单、分期、库存合并一次读取，缺少客户权限不访问客户表。"""
    from sqlalchemy import event
    from app.core.security import CurrentUser
    from app.workbench.overview.service import workbench_summary

    user = CurrentUser(id=1, username="staff", owner_scope="ALL",
                       permissions=frozenset({"order.read", "inventory.read", "installment.read"}))
    queries = []
    connection = seeded_db.connection()

    def record(_conn, _cursor, statement, *_args):
        queries.append(statement.lower())

    event.listen(connection, "before_cursor_execute", record)
    try:
        result = workbench_summary(seeded_db, user=user)
    finally:
        event.remove(connection, "before_cursor_execute", record)
    assert len(queries) == 2
    assert all(key in queries[-1] for key in ("visible_orders", "dashboard_stocks", "installment_schedules"))
    assert "order_customer_roles" not in queries[-1]
    assert result["personal_customers"] is None
    assert result["orders"]["total_count"] == result["inventory"]["account_count"] == result["installments"]["total_count"] == 0


def test_workbench_no_personal_candidates_skips_commission_detail(seeded_db, monkeypatch):
    """期间无本人候选订单时保持收益零值和非待处理状态，不再读取整单分润。"""
    from app.core.security import CurrentUser
    from app.operations.reports import commission
    from app.workbench.overview.service import workbench_summary

    user = CurrentUser(id=1, username="staff", owner_scope="ALL",
                       permissions=frozenset({"order.read", "report.read"}))

    def unexpected(*args, **kwargs):
        raise AssertionError("不应读取整单分润")

    monkeypatch.setattr(commission, "_commission_rows_and_bases", unexpected)
    result = workbench_summary(seeded_db, user=user, from_date=date(2099, 1, 1), to_date=date(2099, 1, 31))
    assert str(result["personal_earnings"]) == "0"
    assert result["personal_earnings_pending"] is False


def test_workbench_commission_candidate_matches_sale_and_cancel_scope(seeded_db):
    """分润预判只认本人分配，保留取消单和期间边界上的已入账售出。"""
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import OrderProfitAllocation
    from app.domain.trade_models.order import Order, OrderEvent
    from app.operations.reports.commission import personal_commission_candidates

    day = date(2026, 11, 20)
    order = Order(order_no="HS-CAND", order_type="HS", trade_date=day)
    seeded_db.add(order)
    seeded_db.flush()
    line = OrderProfitAllocation(order_id=order.id, user_id=1, role="SALES", allocation_type="SELL")
    sale = OrderEvent(event_no="EV-CAND", order_id=order.id, event_type="SELL",
                      occurred_on=day, amount=Decimal("1.00"), is_posted=False)
    seeded_db.add_all([line, sale])

    def candidate(uid, on):
        seeded_db.flush()
        return seeded_db.scalar(select(personal_commission_candidates(uid, on, on)))

    assert not candidate(1, day)
    sale.is_posted = True
    assert candidate(1, day)
    assert not candidate(2, day)
    outside = date(2026, 11, 21)
    assert not candidate(1, outside)
    order.status = "CANCELLED"
    assert candidate(1, outside)
    assert not candidate(2, outside)


def test_workbench_installment_counts_keep_order_scope(seeded_db):
    """全量且未绑定工作室时免扫订单，个人范围和工作室范围仍须关联订单。"""
    from app.business.installments.queries.totals import installment_counts_query
    from app.core.security import CurrentUser
    from app.shared.team_scope import bind_team, reset_scope

    def statement(scope):
        user = CurrentUser(id=1, username="staff", owner_scope=scope)
        query = installment_counts_query(seeded_db, user=user, contract_type="STOCK_SALE", today=date.today())
        return " ".join(str(query).lower().split())

    assert "join orders " not in statement("ALL")
    assert "join orders " in statement("SELF")
    try:
        bind_team(seeded_db, 1)
        assert "join orders " in statement("ALL")
    finally:
        reset_scope(seeded_db)
