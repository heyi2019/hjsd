"""订单导入明细关联与资金来源凭证预检。"""
from __future__ import annotations

from collections import Counter
import json

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import CurrentUser

from app.business.orders.importing.references.details import read_details
from app.business.orders.importing.parsing.parser import ImportTable

SECTION_LABELS = {"details": "详情信息", "events": "操作明细", "cashflows": "资金明细", "rebates": "返点明细"}


def detail_import_warnings(sections: set[str], action: str) -> list[str]:
    """说明所选明细的导入副作用和只读数据限制。"""
    warnings = []
    if "rebates" in sections:
        warnings.append("导入返点会同步登记关联业务事件与资金流水，原登记人仅供参考")
    if "cashflows" in sections:
        warnings.append("已有流水仅在内容一致时识别；关联业务的流水需保留来源凭证")
        if "events" in sections:
            warnings.append("请确认文件包含全部相关账户的流水；受权限限制的导出可能不完整")
    if "events" in sections:
        warnings.append("操作人按员工名称唯一匹配；买入、售出及有退款的取消会同步生成对应资金流水，零退款取消不生成流水")
    if "details" in sections:
        if action == "update":
            warnings.append("已有订单的图片、附件、审计等只读详情仅核对并保留，不会通过导入更改")
        else:
            warnings.append("账号图片、附件等无法从数量或链接恢复；须另行补充原文件")
    return warnings


def preview_details(
    session: Session,
    tables: dict[str, ImportTable],
    records: list[dict],
    results: list[dict],
    sections: set[str],
    frequency: Counter,
    user: CurrentUser,
) -> tuple[dict, list[dict], dict, dict]:
    """检查明细表与主表的关联，读取可导入的只读详情。"""
    main = tables["main"]
    actions = {row["order_no"]: row["action"] for row in results}
    available = {name: len(table.rows) for name, table in tables.items() if name != "main"}
    detail_errors = []
    for name in sorted(sections):
        label = SECTION_LABELS[name]
        table = tables.get(name)
        if table is not None:
            if "订单号" not in table.headers:
                detail_errors.append({"sheet": label, "message": "明细缺少订单号列"})
                continue
            number_index = table.headers.index("订单号")
            for row in table.rows:
                if row.values[number_index].strip().upper() not in frequency:
                    detail_errors.append({"sheet": row.sheet, "row": row.row, "message": "明细的订单号未出现在主订单信息中"})
            continue
        # CSV 导出把明细放在订单行的 JSON 单元格里；无对应列时不能静默忽略选择。
        if name in {"events", "cashflows", "rebates"} and label in main.headers:
            available[name] = 0
            for row, record in zip(main.rows, records):
                raw = record[label].strip()
                if not raw:
                    continue
                try:
                    values = json.loads(raw)
                    if not isinstance(values, list):
                        raise ValueError("not a list")
                    available[name] += len(values)
                except (ValueError, TypeError):
                    if actions.get(record.get("订单号", "").strip().upper()) != "skip":
                        detail_errors.append({"sheet": row.sheet, "row": row.row, "message": f"{label}须为明细数组"})
        elif name == "details" and any(header in main.headers for header in ("订单备注", "订单扩展字段", "渠道 / 区服")):
            available[name] = len(main.rows)
        else:
            detail_errors.append({"sheet": label, "message": f"文件缺少所选的{label}"})
    detail_values = {}
    if "details" in sections and not any(error["sheet"] == SECTION_LABELS["details"] for error in detail_errors):
        try:
            detail_values = read_details(session, tables, records, actions, user)
        except Validation as exc:
            columns = exc.details.get("columns") or []
            detail_errors.append({"sheet": exc.details.get("sheet", SECTION_LABELS["details"]),
                                  "row": exc.details.get("row"),
                                  "message": exc.message + (f"：{'、'.join(columns)}" if columns else "")})
    return available, detail_errors, detail_values, actions
