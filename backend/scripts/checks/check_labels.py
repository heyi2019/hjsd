"""检查审计写入、权限和资金导出的中文文案。仅依赖标准库。"""
from __future__ import annotations

import ast
import re
import runpy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def _labels(source: str, name: str) -> dict[str, str]:
    block = source.split(f"const {name}:", 1)[1].split("};", 1)[0]
    return dict(re.findall(r'^\s*"?([\w.-]+)"?:\s*"([^"]*)"', block, re.MULTILINE))


def _result_strings(expr, constants):
    """只取条件表达式的返回值，避免把判断条件里的字符串当成审计编码。"""
    if isinstance(expr, ast.IfExp):
        yield from _result_strings(expr.body, constants)
        yield from _result_strings(expr.orelse, constants)
    elif isinstance(expr, ast.Constant) and isinstance(expr.value, str):
        yield expr.value
    elif isinstance(expr, ast.Name) and isinstance(constants.get(expr.id), str):
        yield constants[expr.id]


def _audit_codes(paths):
    actions, entities, entries = set(), set(), set()
    for path in paths:
        source = path.read_text(encoding="utf-8")
        if not any(key in source for key in ("record_audit", "AuditLog(", "entry_source", "reviews.store(")):
            continue
        tree = ast.parse(source, filename=str(path))
        constants = {node.targets[0].id: node.value.value for node in tree.body
                     if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
                     and isinstance(node.value, ast.Constant)}
        for node in ast.walk(tree):
            if isinstance(node, ast.Dict):
                for key, value in zip(node.keys, node.values):
                    if isinstance(key, ast.Constant) and key.value == "entry_source" and isinstance(value, ast.Constant):
                        if isinstance(value.value, str) and value.value.isupper():
                            entries.add(value.value)
            if not isinstance(node, ast.Call):
                continue
            func = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
            if func == "create_cashflow":
                for kw in node.keywords:
                    if kw.arg == "entry_source":
                        entries.update(_result_strings(kw.value, constants))
            if func in {"record_audit", "AuditLog"}:
                for kw in node.keywords:
                    if kw.arg not in ("action", "entity_type"):
                        continue
                    target = actions if kw.arg == "action" else entities
                    target.update(_result_strings(kw.value, constants))
            # 微博指令事件在共用写入函数内拼接前缀。
            if path.parent.name == "weibo_publisher" and func == "_audit" and node.args:
                event = node.args[-1]
                if isinstance(event, ast.Constant):
                    actions.add("WEIBO_COMMAND_" + event.value)
            if path.parent.name == "weibo_publisher" and func == "store" and node.args:
                actions.update(v.value for v in ast.walk(node.args[-1])
                               if isinstance(v, ast.Constant) and isinstance(v.value, str))
    return actions, entities, entries


def missing_labels(root: Path, sources=None) -> list[str]:
    app = root / "backend/app"
    front = root / "frontend/src"
    labels = (front / "shared/lib/labels.ts").read_text(encoding="utf-8")
    catalog = (front / "settings/configCatalog.ts").read_text(encoding="utf-8")
    enums = runpy.run_path(str(app / "domain/enums.py"))
    backend = runpy.run_path(str(app / "settings/field_definitions/value_labels.py"))
    flows = backend["CASHFLOW_VALUE_LABELS"]
    actions, entities, entries = _audit_codes(sources if sources is not None else app.rglob("*.py"))
    actions.update(enums["AuditAction"].values())
    # 这两类跟进记录通过跨模块导入的常量写入。
    actions.add("LEAD_FOLLOWUP")
    entities.update({"lead_followup", "installment_followup"})
    permissions = set(re.findall(r'["\']([a-z-]+(?:\.[a-z-]+)+)["\']',
                                 (app / "core/security.py").read_text(encoding="utf-8")))
    issues = []

    def check(group, codes, table):
        for code in sorted(codes):
            if not re.search(r"[一-鿿]", table.get(code, "")):
                issues.append(f"{group} 缺少中文名称 {code}")

    check("审计动作", actions, _labels(labels, "AUDIT_ACTION_LABEL"))
    check("后端审计动作", actions, backend["NESTED_VALUE_LABELS"]["action"])
    entity_labels = {**_labels(labels, "ENTITY_TYPE_LABEL"), **_labels(catalog, "CONFIG_ENTITY_TYPE_LABEL")}
    check("审计对象", entities, entity_labels)
    check("后端审计对象", entities.union(entity_labels), backend["NESTED_VALUE_LABELS"]["entity_type"])
    audit = (front / "settings/audit/auditLabels.ts").read_text(encoding="utf-8")
    check("审计资金来源", entries, _labels(audit, "ENTRY_SOURCE_LABEL"))
    check("角色权限", permissions, _labels(labels, "PERMISSION_LABEL"))
    check("流水类别", _labels(labels, "CASHFLOW_CATEGORY_LABEL"), flows["category"])
    for name, key, table in [("CashflowSourceType", "source", "FUND_FLOW_SOURCE_LABEL"),
                             ("AccountingAttribute", "accounting_attribute", "ACCOUNTING_ATTRIBUTE_LABEL")]:
        check("流水列表", enums[name].values(), _labels(labels, table))
        check("流水导出", enums[name].values(), flows[key])
    return issues


if __name__ == "__main__":
    errors = missing_labels(ROOT)
    if errors:
        raise SystemExit("\n".join(errors))
    print("审计、权限和资金文案检查通过")
