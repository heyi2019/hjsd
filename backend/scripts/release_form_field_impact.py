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


def _party_status_0017(row, old_label):
    """只接受历史系统值或已经升级的值，保留所有附加属性和顺序。"""
    options = row[5]
    if row[4] or not isinstance(options, list) or not all(isinstance(item, dict) for item in options):
        raise ValueError("档案状态字典必须为只读系统配置")
    active = {"value": "ACTIVE", "label": "正常"}
    disabled = {"value": "DISABLED", "label": "已拉黑"}
    merged = {"value": "MERGED", "label": "已合并"}
    original = [{"value": item.get("value"), "label": item.get("label")} for item in options]
    legacy = [{"value": "ACTIVE", "label": old_label}, disabled]
    if row[1] == "CUSTOMER_STATUS":
        legacy.append(merged)
    if original not in (legacy, [active, disabled, merged]):
        raise ValueError("档案状态字典与历史系统配置不一致")
    updated = [{**options[0], **active}, options[1], options[2] if len(options) == 3 else merged]
    return [*row[:5], updated, row[6]]


def verify_option_sets(before_revision, after_revision, before_rows, after_rows, alembic_cfg):
    """校验 0014 的唯一字典新增，并在 0013 及以后保护所有既有配置。"""
    def snapshot(rows):
        if not isinstance(rows, list):
            raise ValueError("字典快照格式异常")
        result, identifiers = {}, set()
        for row in rows:
            if (not isinstance(row, list) or len(row) != 7 or type(row[0]) is not int or row[0] <= 0
                    or row[0] in identifiers or not isinstance(row[1], str) or not row[1] or row[1] in result
                    or not isinstance(row[2], str) or not isinstance(row[3], str) or type(row[4]) is not bool
                    or (row[5] is not None and not isinstance(row[5], list))
                    or (row[6] is not None and not isinstance(row[6], str))):
                raise ValueError("字典快照格式异常")
            identifiers.add(row[0])
            result[row[1]] = row
        return result

    before, after = snapshot(before_rows), snapshot(after_rows)
    scripts = ScriptDirectory.from_config(alembic_cfg)
    start, current = scripts.get_revision(before_revision), scripts.get_revision(after_revision)
    if not start or not current or start.revision != before_revision or current.revision != after_revision:
        raise ValueError("迁移版本无效")
    crossed = set()
    while current.revision != start.revision:
        crossed.add(current.revision)
        if not isinstance(current.down_revision, str) or current.down_revision in crossed:
            raise ValueError("起始版本不是目标迁移链的祖先")
        current = scripts.get_revision(current.down_revision)
        if current is None:
            raise ValueError("迁移链不完整")

    code = "WECHAT_FOLLOWUP_STATUS"
    new = code not in before and code in after
    if new:
        if "0014" not in crossed or after[code][2:] != ["微信跟进状态", "CUSTOMER", True, [], None]:
            raise ValueError("微信跟进状态字典存在未声明的新增或内容")
    elif before.get(code) != after.get(code):
        raise ValueError("已有微信跟进状态字典发生变化")
    if "0014" in crossed and code not in after:
        raise ValueError("微信跟进状态字典未创建")

    # 档案状态在演练和部署中共用完整行校验，不能仅按显示名称比对。
    expected = dict(before)
    for key, old_label in (("CUSTOMER_STATUS", "启用中"), ("COUNTERPARTY_STATUS", "进行中")):
        if "0017" in crossed and key in before:
            expected[key] = _party_status_0017(before[key], old_label)
        if expected.get(key) != after.get(key):
            raise ValueError("档案状态字典发生未声明的变更")

    # 0013 及之后保护所有字典，较早的迁移使用专用校验和数量校验。
    cursor = start
    strict = False
    while cursor:
        if cursor.revision == "0013":
            strict = True
            break
        if not isinstance(cursor.down_revision, str):
            break
        cursor = scripts.get_revision(cursor.down_revision)
    if strict:
        if "0017" in crossed and "AUDIT_ACTION" in before and "AUDIT_ACTION" in after:
            audit = before["AUDIT_ACTION"]
            updated = after["AUDIT_ACTION"][5]
            if audit[4] or audit[5] is None:
                raise ValueError("审计动作字典必须为只读系统配置")
            verify_audit_action_options(audit[5], updated, {}, migration_applied=False, crossed_0017=True)
            expected["AUDIT_ACTION"] = [*audit[:5], updated, audit[6]]
        if new:
            expected[code] = after[code]
        if "0024" in crossed:
            expected = scripts.get_revision("0024").module.release_option_snapshot(expected)
        if after != expected:
            raise ValueError("已有字典发生未声明的变更")
        if "0024" in crossed:
            excluded = {"GAME_REFERENCE_ARCHIVE", "OPTION_ITEM_ARCHIVE", "STUDIO_EXPENSE_POOL",
                        "REFUND_RESPONSIBILITY", "QUALITY_SEVERITY", "STUDIO_INCOME_ITEM"}
            return len(after.keys() - excluded) - len(before.keys() - excluded)
    return int(new)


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


def verify_audit_action_options(before, after, labels, *, migration_applied, crossed_0017=False):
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
    if crossed_0017:
        additions = {"COUNTERPARTY_MERGE": "合并合作方", "CALIBRATION_CORRECT": "更正校准余额"}
        for index, item in enumerate(expected):
            if item["value"] in additions:
                expected[index] = {**item, "label": additions.pop(item["value"])}
        expected.extend({"value": code, "label": label} for code, label in additions.items())
    if after != expected:
        raise ValueError("审计动作字典存在未声明的变更")


def _snapshot(rows):
    if not isinstance(rows, (list, tuple)):
        raise ValueError("字段快照格式异常")
    result = {}
    for row in rows:
        if not isinstance(row, (tuple, list)) or len(row) not in (3, 4):
            raise ValueError("字段快照格式异常")
        ident, scope, key = row[:3]
        custom = row[3] if len(row) == 4 else False
        if type(custom) is not bool:
            raise ValueError("字段快照格式异常")
        if (type(ident) is not int or ident <= 0 or ident in result
                or not isinstance(scope, str) or not scope
                or not isinstance(key, str) or not key):
            raise ValueError("字段快照格式异常")
        result[ident] = (scope, key, custom)
    return result


def verify_migration_fields(before_revision, after_revision, before_rows, after_rows, alembic_cfg):
    before, after = _snapshot(before_rows), _snapshot(after_rows)
    scripts = ScriptDirectory.from_config(alembic_cfg)
    start = scripts.get_revision(before_revision)
    current = scripts.get_revision(after_revision)
    if not start or not current or start.revision != before_revision or current.revision != after_revision:
        raise ValueError("迁移版本无效")
    impacts = []
    visited = set()
    while current.revision != start.revision:
        if current.revision in visited:
            raise ValueError("迁移链包含循环")
        visited.add(current.revision)
        revision_impacts = []
        for attr in ("RELEASE_FORM_FIELD_REMOVALS", "RELEASE_FORM_FIELD_ADDITIONS",
                     "RELEASE_BUILTIN_FORM_FIELD_REMOVALS"):
            declarations = getattr(current.module, attr, ())
            if not isinstance(declarations, tuple):
                raise ValueError("迁移声明格式异常")
            entries = set()
            for entry in declarations:
                if not isinstance(entry, tuple) or len(entry) != 2:
                    raise ValueError("迁移声明格式异常")
                scope, key = entry
                if (not isinstance(scope, str) or not re.fullmatch(r"[A-Z][A-Z0-9_]{0,15}", scope)
                        or (key is None and attr != "RELEASE_FORM_FIELD_REMOVALS")
                        or (key is not None and (not isinstance(key, str)
                            or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", key)))
                        or entry in entries):
                    raise ValueError("迁移声明格式异常")
                entries.add(entry)
            revision_impacts.append(entries)
        renames = getattr(current.module, "RELEASE_BUILTIN_FORM_FIELD_RENAMES", ())
        if not isinstance(renames, tuple) or any(
            not isinstance(row, tuple) or len(row) != 3
            or not all(isinstance(value, str) and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", value)
                       for value in row) or row[1] == row[2] for row in renames
        ):
            raise ValueError("迁移声明格式异常")
        mapping = {(scope, key): target for scope, key, target in renames}
        if len(mapping) != len(renames):
            raise ValueError("迁移声明格式异常")
        impacts.append((*revision_impacts, mapping))
        parent = current.down_revision
        if not isinstance(parent, str):
            raise ValueError("起始版本不是目标迁移链的祖先")
        current = scripts.get_revision(parent)
        if current is None:
            raise ValueError("迁移链不完整")
    def retired(scope, key, custom, removed, builtin):
        return (scope, key) in removed or (scope, None) in removed or (not custom and (scope, key) in builtin)

    for ident, (scope, key, custom) in before.items():
        for removed, _, builtin, renamed in reversed(impacts):
            if retired(scope, key, custom, removed, builtin):
                if ident in after:
                    raise ValueError("声明移除的字段仍然存在")
                break
            if not custom:
                key = renamed.get((scope, key), key)
        else:
            if ident not in after:
                raise ValueError("未声明的字段被删除")
            if after[ident] != (scope, key, custom):
                raise ValueError("已有字段标识发生变化")
    for scope, key, custom in after.values():
        forbidden = False
        for removed, added, builtin, renamed in reversed(impacts):
            if retired(scope, key, custom, removed, builtin) or (not custom and (scope, key) in renamed):
                forbidden = True
            if (scope, key) in added or (not custom and any(
                source_scope == scope and target == key for (source_scope, _), target in renamed.items()
            )):
                forbidden = False
        if forbidden:
            raise ValueError("声明移除的字段仍然存在")


if __name__ == "__main__":
    try:
        data = json.load(sys.stdin)
        if sys.argv[1:] == ["--option-sets"]:
            if not isinstance(data, dict) or set(data) != {"before_revision", "after_revision", "before", "after"}:
                raise ValueError("字典校验输入格式异常")
            print(verify_option_sets(data["before_revision"], data["after_revision"], data["before"], data["after"], Config("alembic.ini")))
            raise SystemExit(0)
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
        label = "字典" if sys.argv[1:] == ["--option-sets"] else "表单字段"
        print(f"{label}迁移校验失败：{exc}", file=sys.stderr)
        raise SystemExit(1)
    print("表单字段迁移校验通过")
