"""发布前后表单字段核对：只允许实际跨越的迁移声明删除范围。"""
from __future__ import annotations

import json
import re
import sys

from alembic.config import Config
from alembic.script import ScriptDirectory


def verify_0012_income_options(before, after, *, migration_applied):
    """仅允许 0012 首次创建收入科目；已有配置必须原样保留。"""
    if before is not None and not isinstance(before, list):
        raise ValueError("收入科目快照格式异常")
    expected = before
    if before is None and migration_applied:
        expected = [
            {"value": "studio_income_item_01", "label": "货款"},
            {"value": "studio_income_item_02", "label": "其他"},
        ]
    if after != expected:
        raise ValueError("收入科目存在未声明的变更")


def verify_0011_options(before, after, *, migration_applied):
    """仅允许合并迁移声明的字典删除、账户状态文案和废弃属性移除。"""
    retired = {"STUDIO_EXPENSE_POOL", "REFUND_RESPONSIBILITY", "QUALITY_SEVERITY"}
    affected = retired | {"POOL_STATUS", "FUND_FLOW_ACCOUNTING_ATTRIBUTE"}
    if not isinstance(before, dict) or not isinstance(after, dict) or set(before) - affected or set(after) - affected:
        raise ValueError("0011 字典快照格式异常")
    expected = dict(before)
    if migration_applied:
        for code in retired:
            expected.pop(code, None)
        statuses = expected.get("POOL_STATUS")
        if isinstance(statuses, list):
            labels = {"ACTIVE": "启用", "DISABLED": "停用"}
            expected["POOL_STATUS"] = [
                {**item, "label": labels[item["value"]]}
                if isinstance(item, dict) and item.get("value") in labels else item
                for item in statuses
            ]
        attributes = expected.get("FUND_FLOW_ACCOUNTING_ATTRIBUTE")
        if isinstance(attributes, list):
            expected["FUND_FLOW_ACCOUNTING_ATTRIBUTE"] = [
                item for item in attributes
                if not isinstance(item, dict) or item.get("value") not in {"EXTERNAL_FUNDING", "SERVICE_REVENUE"}
            ]
    if after != expected:
        raise ValueError("0011 字典存在未声明的变更")


def verify_lead_status_options(before, after, *, migration_applied):
    """Only the 0010 correction to the legacy OPEN label is permitted."""
    if before is None:
        if after is not None:
            raise ValueError("需求状态字典被新增")
        return
    if not isinstance(before, list) or any(not isinstance(item, dict) for item in before):
        raise ValueError("需求状态字典格式异常")
    expected = [
        {**item, "label": "待跟进"}
        if migration_applied and item.get("value") == "OPEN" and item.get("label") == "未结算"
        else item
        for item in before
    ]
    if after != expected:
        raise ValueError("需求状态字典发生未声明的变更")


def verify_audit_action_options(before, after, labels, *, migration_applied):
    """只允许已跨越迁移声明的系统动作文案变更，其他配置逐项保持。"""
    if before is None:
        if after is not None:
            raise ValueError("审计动作字典被新增或改写")
        return
    if not isinstance(before, list) or any(not isinstance(item, dict) or not isinstance(item.get("value"), str) for item in before):
        raise ValueError("审计动作字典格式异常")
    expected = [
        {**item, "label": labels[item["value"]]}
        if migration_applied and item["value"] in labels else item
        for item in before
    ]
    if after != expected:
        raise ValueError("审计动作字典存在未声明的变更")


def _snapshot(rows):
    if not isinstance(rows, (list, tuple)):
        raise ValueError("字段快照格式异常")
    result = {}
    for row in rows:
        if not isinstance(row, (tuple, list)) or len(row) != 3:
            raise ValueError("字段快照格式异常")
        ident, scope, key = row
        if (type(ident) is not int or ident <= 0 or ident in result
                or not isinstance(scope, str) or not scope
                or not isinstance(key, str) or not key):
            raise ValueError("字段快照格式异常")
        result[ident] = (scope, key)
    return result


def verify_migration_fields(before_revision, after_revision, before_rows, after_rows, alembic_cfg):
    before, after = _snapshot(before_rows), _snapshot(after_rows)
    scripts = ScriptDirectory.from_config(alembic_cfg)
    start = scripts.get_revision(before_revision)
    current = scripts.get_revision(after_revision)
    if not start or not current or start.revision != before_revision or current.revision != after_revision:
        raise ValueError("迁移版本无效")
    removals = set()
    impacts = []
    visited = set()
    while current.revision != start.revision:
        if current.revision in visited:
            raise ValueError("迁移链包含循环")
        visited.add(current.revision)
        revision_impacts = []
        for attr in ("RELEASE_FORM_FIELD_REMOVALS", "RELEASE_FORM_FIELD_ADDITIONS"):
            declarations = getattr(current.module, attr, ())
            if not isinstance(declarations, tuple):
                raise ValueError("迁移声明格式异常")
            entries = set()
            for entry in declarations:
                if not isinstance(entry, tuple) or len(entry) != 2:
                    raise ValueError("迁移声明格式异常")
                scope, key = entry
                if (not isinstance(scope, str) or not re.fullmatch(r"[A-Z][A-Z0-9_]{0,15}", scope)
                        or (key is None and attr == "RELEASE_FORM_FIELD_ADDITIONS")
                        or (key is not None and (not isinstance(key, str)
                            or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", key)))
                        or entry in entries):
                    raise ValueError("迁移声明格式异常")
                entries.add(entry)
            revision_impacts.append(entries)
        removals.update(revision_impacts[0])
        impacts.append(revision_impacts)
        parent = current.down_revision
        if not isinstance(parent, str):
            raise ValueError("起始版本不是目标迁移链的祖先")
        current = scripts.get_revision(parent)
        if current is None:
            raise ValueError("迁移链不完整")
    for ident, (scope, key) in before.items():
        if ident in after:
            if after[ident] != (scope, key):
                raise ValueError("已有字段标识发生变化")
            if (scope, key) in removals or (scope, None) in removals:
                raise ValueError("声明移除的字段仍然存在")
        elif (scope, key) not in removals and (scope, None) not in removals:
            raise ValueError("未声明的字段被删除")
    for scope, key in after.values():
        forbidden = False
        for removed, added in reversed(impacts):
            if (scope, key) in removed or (scope, None) in removed:
                forbidden = True
            if (scope, key) in added:
                forbidden = False
        if forbidden:
            raise ValueError("声明移除的字段仍然存在")


if __name__ == "__main__":
    try:
        data = json.load(sys.stdin)
        if sys.argv[1:] == ["--income-options"]:
            if set(data) != {"before_revision", "after_revision", "before", "after"}:
                raise ValueError("收入科目校验输入格式异常")
            before, after = data["before"], data["after"]
            if not isinstance(before, list) or not isinstance(after, list) or len(before) > 1 or len(after) > 1 or any(x is None for x in before + after):
                raise ValueError("收入科目快照格式异常")
            scripts = ScriptDirectory.from_config(Config("alembic.ini"))
            crossed = any(rev.revision == "0012" for rev in scripts.iterate_revisions(data["after_revision"], data["before_revision"]))
            verify_0012_income_options(before[0] if before else None, after[0] if after else None, migration_applied=crossed)
            print("收入科目迁移校验通过")
            raise SystemExit(0)
        if not isinstance(data, dict) or set(data) != {"before_revision", "after_revision", "before_rows", "after_rows"}:
            raise ValueError("字段校验输入格式异常")
        verify_migration_fields(data["before_revision"], data["after_revision"], data["before_rows"], data["after_rows"], Config("alembic.ini"))
    except Exception as exc:
        print(f"表单字段迁移校验失败：{exc}", file=sys.stderr)
        raise SystemExit(1)
    print("表单字段迁移校验通过")
