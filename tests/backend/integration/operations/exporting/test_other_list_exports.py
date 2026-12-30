"""EXPORT-01 主列表导出（/xxx/export.csv）：列配置口径 —— 可见列 + 中文表头 + 自定义列 + 值翻译。

口径：
- 导出列 = 「设置 → 列表字段」该 scope 的可见列（隐藏列不导，actions 等 UI 列不导）；
- 自定义列值从行扩展字段注入，SELECT 选项翻中文；
- 客户联系方式沿用列表原值口径；
- 每次导出写 LIST_EXPORT 审计。
"""

from __future__ import annotations

import csv

import io


from datetime import date




from sqlalchemy import select


from app.domain.foundation import AuditLog

from app.domain.trade_models.order import Order

from app.domain.trade_models.form_config import OrderFormField







def _seed_select_field(db, *, field_key: str = "trade_role") -> OrderFormField:
    row = OrderFormField(
        order_type_code="CUSTOMER",
        field_key=field_key,
        label="交易角色",
        field_type="SELECT",
        options=[{"value": "BUYER", "label": "买家"}, {"value": "SELLER", "label": "卖家"}],
        flow_direction=None,
        required=False,
        required_when=None,
        is_active=True,
        sort_order=0,
        locked=False,
        is_custom=True,
        section="EXTRA",
        created_by="tester",
        updated_by="tester",
    )
    db.add(row)
    db.flush()
    return row

def _seed_order(
    db,
    *,
    order_no: str = "HS9901",
    form_extra: dict | None = None,
    order_type: str = "HS",
) -> Order:
    order = Order(
        order_no=order_no,
        order_type=order_type,
        trade_date=date(2026, 1, 1),
        form_extra=form_extra,
        created_by="tester",
        updated_by="tester",
    )
    db.add(order)
    db.flush()
    return order

def _headers(text: str) -> list[str]:
    # 导出带 UTF-8 BOM，表头首列实际是 "\ufeff行类型"；CSV 恒为单行表头
    return text.splitlines()[0].lstrip("\ufeff").split(",")

def test_customers_export_returns_full_contact(seeded_client, headers, seeded_db):
    created = seeded_client.post(
        "/api/customers",
        json={"display_name": "导出客户甲", "phone": "13800001111"},
        headers=headers,
    )
    assert created.status_code == 201, created.text

    admin_body = seeded_client.get("/api/customers/export.csv", headers=headers).text
    assert "13800001111" in admin_body
    customer_row = next(row for row in csv.DictReader(io.StringIO(admin_body.lstrip("\ufeff"))) if row["名字"] == "导出客户甲")
    assert customer_row["状态"] != "ACTIVE"

def test_cashflows_export_chinese_header(seeded_client, headers, seeded_db):
    response = seeded_client.get("/api/cashflows/export.csv", headers=headers)
    assert response.status_code == 200, response.text
    header = _headers(response.text)
    assert header[0] == "行类型"

def test_cashflow_export_distinguishes_installment_refunds_from_receipts(seeded_db):
    from app.settings.lists.export import build_list_csv

    rows = [
        {"category": "REFUND", "source": "INSTALLMENT", "direction": "OUT"},
        {"category": "INSTALLMENT_PAYMENT", "source": "INSTALLMENT", "direction": "IN"},
        {"category": "REFUND", "source": "MANUAL", "direction": "OUT"},
    ]
    text, _ = build_list_csv(seeded_db, "CASHFLOW", rows)
    items = csv.DictReader(io.StringIO(text.lstrip("\ufeff")))
    assert [(row["类别"], row["来源"]) for row in items] == [
        ("退款", "分期退款"), ("分期还款", "分期收款"), ("退款", "手工登记"),
    ]
    assert rows[0]["source"] == "INSTALLMENT"


def test_rebates_export_csv_route_is_retired(app, seeded_client, headers):
    assert "/api/rebates/export.csv" not in app.openapi()["paths"]
    assert "/api/rebates" in app.openapi()["paths"]
    assert "/api/rebates/{rebate_id}" in app.openapi()["paths"]
    response = seeded_client.get("/api/rebates/export.csv", headers=headers)
    assert response.status_code in (404, 422)

def test_stocks_export_has_no_total_limit(seeded_client, headers, monkeypatch):
    """库存导出不截断结果。"""
    from app.business.inventory.inventory import list_accounts

    seen: dict[str, object] = {}
    original = list_accounts

    def spy(db, **kwargs):
        seen.update(kwargs)
        return original(db, **kwargs)

    monkeypatch.setattr("app.business.inventory_ledger.inventory_ledger_router.query_inventory_accounts", spy)
    resp = seeded_client.get("/api/stocks/export.csv", headers=headers)
    assert resp.status_code == 200, resp.text
    assert "limit" in seen and seen["limit"] is None

def test_customers_export_has_no_total_limit(seeded_client, headers, monkeypatch):
    """客户导出不截断结果。"""
    from app.customers.profiles.customer_ops.queries import list_customers

    seen: dict[str, object] = {}
    original = list_customers

    def spy(db, **kwargs):
        seen.update(kwargs)
        return original(db, **kwargs)

    monkeypatch.setattr("app.customers.profiles.customer_export.parties_list_customers", spy)
    resp = seeded_client.get("/api/customers/export.csv", headers=headers)
    assert resp.status_code == 200, resp.text
    assert "limit" in seen and seen["limit"] is None

def test_stocks_export_audit_records_row_count_and_truncated(
    seeded_client, headers, seeded_db
):
    seeded_client.get("/api/stocks/export.csv", headers=headers)
    audit = seeded_db.scalars(
        select(AuditLog)
        .where(
            AuditLog.entity_type == "list_export",
            AuditLog.entity_id == "INVENTORY",
        )
        .order_by(AuditLog.id.desc())
    ).first()
    assert audit is not None
    after = audit.after_json or {}
    assert "rows" in after
    assert after["truncated"] is False
