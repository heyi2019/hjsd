"""EXPORT-01 报表导出与「设置 → 列表字段」列配置的一致性（2026-10-29 口径）。

规则：
- 导出列 = 该报表对应 `RPT_*` 作用域的可见列，顺序与界面一致；
- 表头用注册表中文名，不再是原始英文键名；
- 「已登记但被隐藏」的列一律不导 —— 隐藏列不能以英文键回填成新列；
- 唯一例外：**完全未登记**的键（如合计行独有字段）追加末尾，避免合计信息丢失；
- 枚举列的值按 `option_sets` 字典翻成中文（列注册表用 value_set 声明归属），
  row_type 是机器标记，保持 ITEM / TOTAL 英文。
"""
from __future__ import annotations

import csv
import io
from decimal import Decimal
import pytest
from app.core.report_csv import report_csv


def _header(csv_text: str) -> list[str]:
    return csv_text.lstrip("\ufeff").splitlines()[0].split(",")


def test_report_csv_uses_chinese_headers_in_configured_order():
    report = {
        "items": [{"order_no": "HS-1", "income": "100.00", "net_profit": "20.00"}],
        "total": {"net_profit": "20.00"},
    }
    text = report_csv(
        report,
        columns=[
            ("income", "收入", True),
            ("order_no", "订单号", True),
            ("net_profit", "净利", True),
        ],
    )
    lines = text.lstrip("\ufeff").splitlines()
    assert lines[0] == "row_type,收入,订单号,净利"
    assert lines[1] == "ITEM,100.00,HS-1,20.00"
    assert lines[2] == "TOTAL,,,20.00"


def test_report_csv_uses_actual_row_kind_when_data_contains_row_type():
    text = report_csv(
        {"items": [{"row_type": "TOTAL", "name": "甲"}], "total": {"row_type": "ITEM", "name": "合计"}},
        columns=[("name", "名称", True)],
    )
    rows = list(csv.reader(io.StringIO(text.lstrip("\ufeff"))))
    assert rows == [["row_type", "名称"], ["ITEM", "甲"], ["TOTAL", "合计"]]


def test_report_csv_drops_hidden_registered_column_without_refilling_key():
    """隐藏列既不出现在表头，也不得以英文键「作为未登记字段」回填。"""
    report = {
        "items": [{"order_no": "HS-1", "income": "100.00", "net_profit": "20.00"}],
        "total": {"net_profit": "20.00"},
    }
    header = _header(
        report_csv(
            report,
            columns=[
                ("order_no", "订单号", True),
                ("income", "收入", False),
                ("net_profit", "净利", True),
            ],
        )
    )
    assert header == ["row_type", "订单号", "净利"]
    assert "income" not in header
    assert "收入" not in header


def test_report_csv_appends_total_only_keys_and_drops_item_internal_keys():
    """合计行独有的键要保留（否则合计丢了），明细里的内部字段一律不导。"""
    report = {
        "items": [{"order_no": "HS-1", "order_id": 7, "extra_values": {"a": 1}}],
        "total": {"net_profit": "20.00"},
    }
    header = _header(report_csv(report, columns=[("order_no", "订单号", True)]))
    # 合计行独有键保留英文键（注册表里没有中文名），排在上表头之后
    assert header == ["row_type", "订单号", "net_profit"]
    assert "order_id" not in header
    assert "extra_values" not in header


def test_report_csv_does_not_refill_keys_shared_by_item_and_total():
    """明细与合计都有的未登记键不算「合计独有」，不能漏回导出表。"""
    report = {
        "items": [{"order_no": "HS-1", "cost": "5.00"}],
        "total": {"cost": "5.00"},
    }
    header = _header(report_csv(report, columns=[("order_no", "订单号", True)]))
    assert header == ["row_type", "订单号"]


def test_report_csv_requires_explicit_columns():
    with pytest.raises(TypeError):
        report_csv({"items": [{"order_no": "HS-1", "internal_id": 7}]})


@pytest.mark.parametrize("report", [
    {},
    {"items": None},
    {"items": [{"order_no": "HS-1"}, None]},
    {"items": [], "total": "invalid"},
])
def test_report_csv_rejects_invalid_rows_instead_of_silently_losing_data(report):
    with pytest.raises((KeyError, TypeError)):
        report_csv(report, columns=[("order_no", "订单号", True)])


def test_report_csv_includes_visible_columns_when_values_are_missing():
    text = report_csv({"items": [{"order_no": "HS-1"}]}, columns=[("order_no", "订单号", True), ("note", "备注", True), ("internal", "内部", False)])
    assert _header(text) == ["row_type", "订单号", "备注"]


def test_readable_order_supplement_follows_detail_column_order():
    from app.business.orders.exporting.readable import prepare_readable_rows

    detail = {"order_no": "HS0001", "detail_audit": '{"记录":"审计"}',
              "detail_installment": '{"金额":"100"}', "detail_order_extra": '{"备注":"内容"}',
              "detail_buy_delivery_responsible": '["甲"]', "detail_sell_delivery_responsible": '["乙"]'}
    _, _, rows = prepare_readable_rows([], [detail], [])
    assert [row["category"] for row in rows] == ["订单扩展字段", "买号交付-交付操作人", "卖号交付-交付操作人", "分期合约", "审计记录"]


def test_report_csv_translates_enum_values_and_keeps_row_type():
    """值中文：命中的码翻译，row_type / 金额保持原样。"""
    report = {
        "items": [
            {"biz_kind": "STOCK", "direction": "IN", "status": "COMPLETED", "amount": "100.00"},
            {"biz_kind": "CONSIGN", "direction": "OUT", "status": "ACTIVE", "amount": "40.00"},
        ],
        "total": None,
    }
    lines = report_csv(
        report,
        columns=[
            ("biz_kind", "业务类型", True),
            ("direction", "现金方向", True),
            ("status", "状态", True),
            ("amount", "发生额", True),
        ],
        value_labels={
            "biz_kind": {"STOCK": "回收现货", "CONSIGN": "代挂寄售"},
            "direction": {"IN": "收入", "OUT": "支出"},
            "status": {"COMPLETED": "已完成", "ACTIVE": "进行中"},
        },
    ).lstrip("\ufeff").splitlines()
    assert lines[0] == "row_type,业务类型,现金方向,状态,发生额"
    assert lines[1] == "ITEM,回收现货,收入,已完成,100.00"
    assert lines[2] == "ITEM,代挂寄售,支出,进行中,40.00"


def test_report_csv_translates_custom_column_value():
    """自定义列（router 已把值注入明细行）：中文表头 + 选项码翻中文。"""
    report = {"items": [{"order_no": "HS-1", "extra:vip_tag": "A"}], "total": None}
    lines = report_csv(
        report,
        columns=[("order_no", "订单号", True), ("extra:vip_tag", "会员等级", True)],
        value_labels={"extra:vip_tag": {"A": "甲"}},
    ).lstrip("\ufeff").splitlines()
    assert lines[0] == "row_type,订单号,会员等级"
    assert lines[1] == "ITEM,HS-1,甲"


def test_report_csv_keeps_untranslated_values_intact():
    """未命中码 / 无映射的列 / None / 嵌套值都不该被翻译函数改写。"""
    from app.settings.lists.export_values import merge_static_value_labels

    labels = merge_static_value_labels({"status": {"ACTIVE": "自定义进行中"}}, scope_code="LEDGER")
    assert labels["status"]["ACTIVE"] == "自定义进行中"
    assert labels["status"]["COMPLETED"] == "已完成"
    assert labels["status"].get("UNKNOWN_CODE", "UNKNOWN_CODE") == "UNKNOWN_CODE"
    report = {
        "items": [
            {"status": "UNKNOWN_CODE", "amount": "100.00", "note": None, "meta": {"k": 1}},
        ],
        "total": None,
    }
    rows = list(
        csv.reader(
            io.StringIO(
                report_csv(
                    report,
                    columns=[
                        ("status", "状态", True),
                        ("amount", "发生额", True),
                        ("note", "备注", True),
                        ("meta", "附加", True),
                    ],
                    value_labels={"status": {"COMPLETED": "已完成"}},
                ).lstrip("\ufeff")
            )
        )
    )
    assert rows[0] == ["row_type", "状态", "发生额", "备注", "附加"]
    assert rows[1] == ["ITEM", "UNKNOWN_CODE", "100.00", "", '{"k": 1}']


def test_report_csv_treats_formula_like_text_as_text_and_keeps_numbers():
    from app.core.csv_cells import restore_spreadsheet_csv_text

    values = ["=1+1", "+SUM(1,2)", "-cmd|' /C'!A0", "@SUM(A1)", " \t=1+1", "＝1+1", "'=literal", "''=literal", "普通文本"]
    report = {"items": [{"value": value, "amount": Decimal("-12.50"), "number_text": "-12.50"} for value in values]}
    text = report_csv(report, columns=[("value", "=文本", True), ("amount", "金额", True), ("number_text", "数字字符串", True)])
    rows = list(csv.reader(io.StringIO(text.lstrip("\ufeff"))))
    assert rows[0][1] == "'=文本"
    assert [restore_spreadsheet_csv_text(row[1]) for row in rows[1:]] == values
    assert all(row[2:] == ["-12.50", "-12.50"] for row in rows[1:])
    assert all(rows[index][1].startswith("'") for index in range(1, 7))


def test_analysis_export_respects_desktop_columns_and_keeps_mobile_defaults(monkeypatch):
    """每日之外的维度报表按 PC 列设置导出，移动端仍导出默认字段。"""
    from app.operations.reports.analysis import analysis_csv
    from app.settings.lists.services import configs

    def configured_columns(_session, code):
        assert code == "RPT_ANALYSIS_CUSTOMER"
        return {"columns": [
            {"key": "rate", "label": "利润率", "is_visible": True},
            {"key": "profit", "label": "订单利润", "is_visible": False},
            {"key": "name", "label": "购买频次", "is_visible": True},
        ]}

    monkeypatch.setattr(configs, "get_config", configured_columns)
    rows = [{"name": "期内复购", "rate": "10.00", "profit": "120.00"}]
    desktop = analysis_csv(None, "customer", rows, desktop_columns=True)
    assert list(csv.reader(io.StringIO(desktop.lstrip("\ufeff")))) == [
        ["利润率（%）", "购买频次"], ["10.00", "期内复购"],
    ]
    assert _header(analysis_csv(None, "customer", rows)) == [
        "购买频次", "订单数", "收入", "支出", "订单利润", "单均利润", "亏损单数", "利润率（%）",
    ]
