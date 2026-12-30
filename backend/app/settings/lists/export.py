"""lists.export：业务主列表「按列配置导出 CSV」的通用拼装（主列表与报表共用）。

口径：
- 导出列 = 「设置 → 列表字段」里该 scope 的**可见列**，表头用中文列名、顺序同配置，
  隐藏列不导 —— 保证「界面看到的列 = 导出的列」；
- 自定义列（`extra:{key}`）从行扩展字段（form_extra / extra_values）平铺注入明细行；
- 枚举值按 option_sets / 自定义列选项快照翻中文；
- 行 dict 由各业务 router 组装：筛选、权限、派生列都以列表接口同口径复用，
  这里只做「列 × 行 → CSV」；无 total 时不写合计行；
- `actions` 等纯 UI 列不导出（非数据列，仅行内操作入口）。
"""
from __future__ import annotations

from typing import Any
from json import loads

from app.core.errors import Validation

from sqlalchemy.orm import Session

from app.core.report_csv import report_csv
from app.settings.lists.services import configs, labels as list_labels
from app.settings.lists import export_values
from app.settings.field_definitions.value_labels import CASHFLOW_VALUE_LABELS
from app.settings.lists.scopes import UI_ONLY_KEYS


def _template_columns(columns: list[tuple[str, str, bool]], raw: str) -> list[tuple[str, str, bool]]:
    try:
        fields = loads(raw)
    except (ValueError, RecursionError) as exc:
        raise Validation("导出模板格式无效") from exc
    visible = {key: label for key, label, shown in columns if shown}
    if not isinstance(fields, list) or not fields or len(fields) > len(visible):
        raise Validation("请检查导出模板列数")
    result = []
    labels = set()
    for field in fields:
        if not isinstance(field, dict) or not isinstance(key := field.get("key"), str) or key not in visible:
            raise Validation("导出字段重复、已隐藏或已失效，请重新配置")
        label = field.get("label") or visible[key]
        if (not isinstance(label, str) or not label.strip() or label != label.strip() or len(label) > 128
                or not label.isprintable() or label.startswith(("=", "+", "-", "@")) or label in labels):
            raise Validation("导出列名无效或重复")
        result.append((key, label, True))
        labels.add(label)
        del visible[key]
    return result


def build_list_csv(
    db: Session,
    scope_code: str,
    rows: list[dict[str, Any]],
    *,
    total: dict[str, Any] | None = None,
    extra_columns: list[tuple[str, str, bool]] | None = None,
    include_header: bool = True,
    include_row_type: bool = True,
    readable_values: bool = False,
    column_template: str | None = None,
    excluded_keys: tuple[str, ...] = (),
) -> tuple[str, dict[str, Any]]:
    """按 scope 的列配置把行 dict 列表拼成 CSV 文本。

    CSV 一律**单行表头**：导入解析以首个非空行为表头，多行表头会让回流导入错位。
    需要板块分组/合并表头时走 `lists.xlsx`（导出 Excel）。

    返回 `(csv_text, meta)`，meta 带 `column_count`（可见列数）与
    `translated_columns`（做了值翻译的列键），供审计记录使用。
    """
    render = list_csv_renderer(
        db, scope_code, extra_columns=extra_columns, column_template=column_template,
        readable_values=readable_values, include_row_type=include_row_type, excluded_keys=excluded_keys,
    )
    return render(rows, total=total, include_header=include_header)


def list_csv_renderer(db: Session, scope_code: str, *, extra_columns=None, column_template=None,
                      readable_values=False, include_row_type=True, dynamic_value_labels=None, excluded_keys=()):
    """同一次下载的所有批次共用相同的列顺序、可见性及字典。"""
    config = configs.get_config(db, scope_code)
    columns = [
        (column["key"], column["label"], column["is_visible"])
        for column in config["columns"]
        if column["key"] not in UI_ONLY_KEYS and column["key"] not in excluded_keys
    ]
    if column_template is not None:
        columns = _template_columns(columns, column_template)
    if extra_columns:
        columns.extend(extra_columns)
    if dynamic_value_labels is None:
        dynamic_value_labels = list_labels.get_value_labels(db, scope_code)
    value_labels = export_values.merge_static_value_labels(dynamic_value_labels, scope_code=scope_code)
    # 自定义列已按每行的名称快照翻译；避免名称恰好等于另一选项编码时再次翻译。
    for column in config["columns"]:
        if column.get("custom"):
            value_labels.pop(column["key"], None)
    if scope_code == "CASHFLOW":
        for key, labels in CASHFLOW_VALUE_LABELS.items():
            value_labels[key] = {**labels, **value_labels.get(key, {})}

    def render(rows, *, total=None, include_header=True):
        items = export_values.inject_custom_columns(rows, config)
        if scope_code == "CASHFLOW":
            # 分期退款与回款共用来源编码，按类别区分，原始行仍供列表和审计使用。
            items = [
                {**row, "source": "分期退款"}
                if row.get("source") == "INSTALLMENT" and row.get("category") == "REFUND" else row
                for row in items
            ]
        if readable_values:
            items = [{key: export_values.readable_value(value) for key, value in item.items()} for item in items]
        report: dict[str, Any] = {"items": items}
        if total is not None:
            report["total"] = total
        csv_text = report_csv(
            report,
            columns=columns,
            value_labels=value_labels,
            # 机器行标记翻中文（明细/合计），与业务人员看到的界面同语言
            row_type_label="行类型",
            include_header=include_header,
            include_row_type=include_row_type,
        )
        return csv_text, {
            "column_count": sum(1 for _key, _label, visible in columns if visible),
            "translated_columns": sorted(dynamic_value_labels),
            "row_count": len(items),
            "truncated": False,
        }

    return render
