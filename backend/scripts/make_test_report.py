#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""宜游轩 ERP 测试报告生成器。

聚合：
  - docs/testing/测试用例库.csv   （用例定义：编号/模块/层级/功能/文件）
  - docs/testing/测试结果库/results.jsonl  （每次执行的追加记录，历史不覆盖）

产出：
  - docs/testing/测试报告_YYYYMMDD.md   （模块×层级矩阵、SKIP/ERROR 单列、跨模块覆盖、按功能查询）
  - docs/testing/测试报告_YYYYMMDD.json （机器可读汇总，供 CI 上传/比对）

最新日报写入成功后，旧日期的 md/json 移入 docs/archive/test-reports/local/（本地留存）。

验收对齐：
  - A–F/SYS 各模块用例数 + 最近执行结果
  - UT/IT/E2E 各层级用例数 + 最近执行结果
  - 跨模块测试覆盖情况（FLOW-*）
  - 任意功能编号 -> 用例 / 方法 / 合格标准 / 最近是否通过 / 历史 / 失败原因 / 代码
"""
from __future__ import annotations

import fcntl
import json
import os
import re
import shutil
import tempfile
from collections import Counter, defaultdict
from datetime import datetime, timezone

if __package__:
    from . import _case_logic as logic
else:
    import _case_logic as logic

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CASE_CSV = os.path.join(REPO, "docs", "testing", "测试用例库.csv")
RESULTS = os.path.join(REPO, "docs", "testing", "测试结果库", "results.jsonl")
CASE_INDEX = os.path.join(REPO, "tests", "backend", "_report", "case_index.json")
REPORT_DIR = os.path.join(REPO, "docs", "testing")
REPORT_ARCHIVE = os.path.join(REPO, "docs", "archive", "test-reports", "local")


def report_paths(stamp: str) -> tuple[str, str]:
    """按生成日期返回 md/json 路径。"""
    return (
        os.path.join(REPORT_DIR, f"测试报告_{stamp}.md"),
        os.path.join(REPORT_DIR, f"测试报告_{stamp}.json"),
    )


def archive_stale_reports(keep_stamp: str) -> list[str]:
    """按日期归档旧日报，保留同名历史批次。"""
    if not os.path.isdir(REPORT_DIR):
        return []
    stale: dict[str, list[str]] = defaultdict(list)
    for name in sorted(os.listdir(REPORT_DIR)):
        match = re.fullmatch(r"测试报告_(\d{8})\.(md|json)", name)
        if match and match[1] != keep_stamp and os.path.isfile(os.path.join(REPORT_DIR, name)):
            stale[match[1]].append(match[2])

    moved = []
    for stamp, extensions in stale.items():
        os.makedirs(REPORT_ARCHIVE, exist_ok=True)
        archive_stem = f"测试报告_{stamp}（历史留存）"
        target_dir = REPORT_ARCHIVE
        if any(os.path.lexists(os.path.join(target_dir, f"{archive_stem}.{ext}")) for ext in ("md", "json")):
            target_dir = tempfile.mkdtemp(prefix=f"{stamp}-", dir=REPORT_ARCHIVE)

        created = []
        try:
            for ext in extensions:
                name = f"测试报告_{stamp}.{ext}"
                target = os.path.join(target_dir, f"{archive_stem}.{ext}")
                with open(os.path.join(REPORT_DIR, name), "rb") as source, open(target, "xb") as output:
                    created.append(target)
                    shutil.copyfileobj(source, output)
        except OSError:
            for target in created:
                os.unlink(target)
            if target_dir != REPORT_ARCHIVE:
                os.rmdir(target_dir)
            raise

        # 归档副本全部写好后才清理同批原文件，失败时仍能重试。
        for ext in extensions:
            name = f"测试报告_{stamp}.{ext}"
            os.unlink(os.path.join(REPORT_DIR, name))
            moved.append(name)
    return moved


MODULES = ["A", "B", "C", "D", "E", "F", "SYS"]
LAYERS = ["UT", "IT", "E2E"]


def load_cases() -> dict[str, dict]:
    return logic.read_scenarios(CASE_CSV) if os.path.exists(CASE_CSV) else {}


def load_node_index() -> dict[str, str]:
    """nodeid -> 测试编号。

    新写的用例第一次跑时，用例库还没给它分配编号，执行记录里的 `case_no` 只能是
    空串——这些记录若无补救就永远归不到编号上，报告会显示「未执行」。报告生成阶段
    case_index 一定是最新的，故按 nodeid 反查补号（无需为此重跑一遍测试）。
    """
    if not os.path.exists(CASE_INDEX):
        return {}
    try:
        with open(CASE_INDEX, encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError):
        return {}


def load_results():
    if not os.path.exists(RESULTS):
        return
    with open(RESULTS, encoding="utf-8") as f:
        for line in f:
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def aggregate_results(scenarios, members, results, node_index):
    """按场景保留最近一批的最差结果，历史执行次数按原记录累加，跨用例关联不重复计数。"""
    latest = {}
    runs = {}
    attempts = Counter()
    legacy = Counter()
    checks = Counter()
    failed_checks = Counter()
    retired = set()
    rank = {"PASS": 0, "—": 1, "SKIP": 2, "FAIL": 3, "ERROR": 4}
    for record in results:
        batch = record.get("run_id")
        if batch:
            runs[batch] = None
        node = record.get("nodeid", "")
        no = record.get("case_no") or node_index.get(node) or node_index.get(node.partition("[")[0])
        if not no:
            continue
        if no not in scenarios:
            retired.add(no)
            continue
        status = record.get("status", "—")
        if status not in rank:
            status = "—"
        if "executions" in record:
            attempts[no] += record["executions"]
        elif status in ("PASS", "FAIL", "ERROR"):
            current_path = (scenarios[no] or {}).get("自动化测试文件及函数", "")
            if current_path.startswith("tests/backend/") and not (batch or "").endswith(("-fe", "-e2e")):
                attempts[no] += 1
            else:
                # 旧浏览器和前端记录已合并变体、项目和重试，不能反推出次数。
                legacy[no] += 1
        checks[no] += record.get("select_checks", 0)
        failed_checks[no] += record.get("select_failures", 0)
        prior = latest.get(no)
        if prior is None or batch != prior["run_id"] or rank[status] > rank[prior["status"]]:
            latest[no] = {"run_id": batch, "status": status, "reason": record.get("reason", "")}

    by_case = {}
    shared = {}
    for number, ids in members.items():
        # 一端通过不能覆盖另一端的失败、跳过或缺测。
        worst = max(ids, key=lambda i: rank[latest.get(i, {}).get("status", "—")])
        if worst in latest and latest[worst]["status"] != "—":
            by_case[number] = {**latest[worst], "scenario": worst}
        if len(ids) > 1:
            shared[number] = {
                "scenarios": len(ids),
                "executions": sum(attempts[i] for i in ids),
                "legacy_records": sum(legacy[i] for i in ids),
                "select_checks": sum(checks[i] for i in ids),
                "status": by_case.get(number, {}).get("status", "—"),
                "scenario_status": {i: latest.get(i, {}).get("status", "—") for i in ids},
            }
    layers = defaultdict(Counter)
    runners = defaultdict(Counter)
    for no, row in scenarios.items():
        path = (row or {}).get("自动化测试文件及函数", "")
        runner = runners[path.split("/")[1] if path.startswith("tests/") else "other"]
        runner["cases"] += int(no in members)
        runner["scenarios"] += 1
        runner["executions"] += attempts[no]
        runner["legacy_records"] += legacy[no]
        layer = layers[(row or {}).get("测试层级", "")]
        layer["scenarios"] += 1
        layer["executions"] += attempts[no]
        layer["legacy_records"] += legacy[no]
    counts = {
        "runner_activity": dict(runners),
        "layer_activity": dict(layers),
        "scenarios_total": len(scenarios),
        "executions": sum(attempts.values()),
        "legacy_records": sum(legacy.values()),
        "select_checks": sum(checks.values()),
        "select_failures": sum(failed_checks.values()),
        "scenarios_without_results": len(scenarios) - len(latest),
        "shared_cases": shared,
    }
    return by_case, sorted(retired), list(runs), counts


def main() -> None:
    scenarios = load_cases()
    mappings = logic.read_mapping(REPORT_DIR)
    cases, members = logic.definitions(scenarios, mappings)
    latest, retired, run_ids, counts = aggregate_results(scenarios, members, load_results(), load_node_index())
    last_run = run_ids[-1] if run_ids else None

    # 模块 × 层级：用例定义数 与 最近执行结果分布
    def_mod = Counter()          # 定义数（按 模块|层级）
    def_mod_total = Counter()    # 定义数（按 模块）
    last_status = defaultdict(Counter)   # 最近状态（按 模块）
    for no, c in cases.items():
        mod = c.get("所属模块", "")
        layer = c.get("测试层级", "")
        def_mod[f"{mod}|{layer}"] += 1
        def_mod_total[mod] += 1
        st = latest.get(no, {}).get("status", "—")
        last_status[mod][st] += 1

    # 层级定义数 / 最近结果
    layer_def = Counter()
    for no, c in cases.items():
        layer_def[c.get("测试层级", "")] += 1

    # 跨模块覆盖（FLOW-*）
    flow_cases = [c for c in cases.values() if c.get("流程编号", "").strip()]
    flow_status = Counter()
    for c in flow_cases:
        no = c["测试编号"]
        flow_status[latest.get(no, {}).get("status", "—")] += 1

    # ----- 输出 MD -----
    now_dt = datetime.now(timezone.utc)
    now = now_dt.strftime("%Y-%m-%d %H:%M UTC")
    stamp = now_dt.strftime("%Y%m%d")
    out_md, out_json = report_paths(stamp)
    L = ["# 宜游轩 ERP 测试报告", "", f"> 生成：{now} ｜ 最近执行 run_id：`{last_run or '无'}` ｜ "
         f"历史执行批次：{len(run_ids)} 次", ""]
    L.append(f"**{len(cases)} 个用例 · {len(scenarios)} 个登记场景 · "
             f"{counts['executions']} 次可核实执行**（当前结果库保留范围）")
    L.append(f"另有 {counts['legacy_records']} 条旧汇总记录无法还原次数，仅用于状态判断。"
             f"未取得执行结果的场景有 {counts['scenarios_without_results']} 个。")
    L.append("")
    L.extend(["| 执行端 | 独立用例 | 登记场景 | 可核实执行次数 | 旧汇总记录 |", "|---|---:|---:|---:|---:|"])
    for key, label in (("frontend", "前端 Vitest"), ("backend", "后端 pytest"), ("e2e", "浏览器 Playwright")):
        activity = counts["runner_activity"].get(key, Counter())
        executed = activity["executions"] or ("未知" if activity["legacy_records"] else 0)
        L.append(f"| {label} | {activity['cases']} | {activity['scenarios']} | {executed} | {activity['legacy_records']} |")
    L.append("")
    if counts["shared_cases"]:
        L.extend(["## 共用验证逻辑", "",
                  "| 用例编号 | 验证逻辑 | 登记场景 | 可核实执行次数 | 旧汇总记录 | 最近状态 | 未通过或缺测的场景 |",
                  "|---|---|---:|---:|---:|---|---|"])
        for number, detail in counts["shared_cases"].items():
            issues = "、".join(f"{i} {status}" for i, status in detail["scenario_status"].items() if status != "PASS")
            executed = detail["executions"] or ("未知" if detail["legacy_records"] else 0)
            L.append(f"| {number} | {cases[number]['测试名称']} | {detail['scenarios']} | {executed} | "
                     f"{detail['legacy_records']} | {detail['status']} | {issues} |")
        L.extend(["", "跨流程关联场景可以出现在多行，总数按原始执行记录统计。未记录的历史检查不推算。", ""])
        if counts["select_checks"]:
            L.extend([f"H5 下拉定位检查 {counts['select_checks']} 次，其中失败 {counts['select_failures']} 次。", ""])
    L.append("## 一、模块 × 层级 用例分布与最近结果")
    L.append("")
    L.append("| 模块 | 定义用例 | UT最近 | IT最近 | E2E最近 | PASS | FAIL | SKIP | ERROR |")
    L.append("|---|---|---|---|---|---|---|---|---|")
    for m in MODULES:
        d_ut = def_mod.get(f"{m}|UT", 0)
        d_it = def_mod.get(f"{m}|IT", 0)
        d_e2e = def_mod.get(f"{m}|E2E", 0)
        st = last_status.get(m, Counter())
        L.append(f"| {m} | {def_mod_total.get(m,0)} | {d_ut} | {d_it} | {d_e2e} | "
                 f"{st.get('PASS',0)} | {st.get('FAIL',0)} | {st.get('SKIP',0)} | {st.get('ERROR',0)} |")
    L.append("")

    L.append("## 二、测试层级分布（定义 / 最近结果）")
    L.append("")
    L.append("| 层级 | 定义用例 | 登记场景 | 可核实执行次数 | 旧汇总记录 | PASS | FAIL | SKIP | ERROR | 缺测 |")
    L.append("|---|---|---|---|---|---|---|---|---|---|")
    for ly in LAYERS:
        st = Counter()
        for no, c in cases.items():
            if c.get("测试层级") == ly:
                st[latest.get(no, {}).get("status", "—")] += 1
        activity = counts["layer_activity"].get(ly, Counter())
        executions = activity["executions"] or ("未知" if activity["legacy_records"] else 0)
        L.append(f"| {ly} | {layer_def[ly]} | {activity['scenarios']} | {executions} | "
                 f"{activity['legacy_records']} | {st['PASS']} | {st['FAIL']} | "
                 f"{st['SKIP']} | {st['ERROR']} | {st['—']} |")
    L.append("")

    L.append("## 三、跨模块测试覆盖（FLOW-*）")
    L.append("")
    if flow_cases:
        L.append(f"- 跨模块流程用例：**{len(flow_cases)}** 条；最近结果 "
                 f"PASS={flow_status.get('PASS',0)} FAIL={flow_status.get('FAIL',0)} "
                 f"SKIP={flow_status.get('SKIP',0)} ERROR={flow_status.get('ERROR',0)}")
        L.append("")
        L.append("| 流程编号 | 测试编号 | 主功能 | 跨模块 | 最近状态 |")
        L.append("|---|---|---|---|---|")
        seen = set()
        for c in flow_cases:
            fl = c.get("流程编号", "")
            if fl in seen:
                continue
            seen.add(fl)
            L.append(f"| {fl} | {c['测试编号']} | {c.get('功能名称','')} | "
                     f"{c.get('关联模块','') or c.get('所属模块','')} | "
                     f"{latest.get(c['测试编号'], {}).get('status','—')} |")
    else:
        L.append("- 暂无跨模块流程用例记录（请先运行 run_regression.py cross 生成执行记录）。")
    L.append("")

    L.append("## 四、未覆盖 / 风险")
    L.append("")
    no_exec = [no for no in cases if no not in latest]
    if no_exec:
        L.append(f"- 用例覆盖不完整（至少一个场景缺少结果）：**{len(no_exec)}** 条，例如 "
                 + "、".join(no_exec[:10]) + " …")
    fails = [
        no for no, r in latest.items()
        if no in cases and r.get("status") in ("FAIL", "ERROR")
    ]
    if fails:
        L.append(f"- 最近执行 FAIL/ERROR：**{len(fails)}** 条："
                 + "、".join(fails[:15]) + " …")
    skips = [
        no for no, r in latest.items()
        if no in cases and r.get("status") == "SKIP"
    ]
    if skips:
        L.append(f"- 最近执行 SKIP：**{len(skips)}** 条（SKIP 不计入 PASS）："
                 + "、".join(skips[:10]) + " …")
        for no in skips[:10]:
            reason = (latest[no].get("reason") or "").replace("\n", " ").replace("|", "\\|")
            if reason:
                L.append(f"  - {no}：{reason}")
    # 已退役编号（用例被删/改号，结果库里仍有历史记录）不计入任何状态统计，
    # 否则会出现「矩阵全绿但汇总说 SKIP=1」的自相矛盾。
    if retired:
        L.append(f"- 已退役编号（仅存历史记录、不计入统计）：**{len(retired)}** 条，例如 "
                 + "、".join(retired[:10]) + " …")
    pending = [no for no, c in cases.items() if c.get("合格标准", "") == "待确认"]
    if pending:
        L.append(f"- 合格标准「待确认」（业务规则待澄清）：**{len(pending)}** 条，需逐条补确认。")
    # 合格标准已从真实断言机械推导；完全没有显式断言的用例会落到这里的「弱标准」，
    # 它反映的是**测试本身薄弱**（只验证不抛异常），不是文档缺失。
    weak = [
        no for no, c in cases.items()
        if c.get("合格标准", "").startswith("正常执行不抛异常")
    ]
    if weak:
        L.append(f"- 合格标准为「弱标准」（用例无显式断言，仅验证不抛异常）："
                 f"**{len(weak)}** 条，建议补断言：" + "、".join(weak[:10]) + " …")
    if not (no_exec or fails or skips or pending or weak):
        L.append("- 当前无显著未覆盖/风险项。")
    L.append("")

    L.append("## 五、按功能编号查询（节选：最近执行状态）")
    L.append("")
    by_func: dict[str, list[dict]] = defaultdict(list)
    for no, c in cases.items():
        by_func[c.get("功能编号", "")].append(c)
    L.append("| 功能编号 | 功能名称 | 模块 | 用例数 | 最近PASS | 最近FAIL | 最近SKIP | 最近ERROR |")
    L.append("|---|---|---|---|---|---|---|---|")
    for fn in sorted(by_func):
        group = by_func[fn]
        name = group[0].get("功能名称", "")
        mod = group[0].get("所属模块", "")
        st = Counter()
        for c in group:
            st[latest.get(c["测试编号"], {}).get("status", "—")] += 1
        L.append(f"| {fn} | {name} | {mod} | {len(group)} | {st.get('PASS',0)} | "
                 f"{st.get('FAIL',0)} | {st.get('SKIP',0)} | {st.get('ERROR',0)} |")
    L.append("")

    L.append("---")
    L.append("> 用例定义见《测试用例库.csv》；每次执行明细见《测试结果库/results.jsonl》（按 run_id 可查历史，不覆盖）。")
    L.append("> 关联规则见《测试规范》。")
    L.append("> 按验证逻辑统计用例，按原编号统计登记场景。执行次数包含重试和参数展开，跳过不计。")
    L.append("> 各场景分别取最近批次的最差结果。全部场景通过才计 PASS，缺少结果用 — 表示。")

    # 机器可读汇总
    summary = {
        "generated_at": now,
        "last_run_id": last_run,
        "run_batches": len(run_ids),
        "cases_total": len(cases),
        **counts,
        "module_def": dict(def_mod_total),
        "layer_def": dict(layer_def),
        "cross_flow_cases": len(flow_cases),
        "no_execution": len(no_exec),
        "fail_error": len(fails),
        "skip": len(skips),
        "retired_cases": len(retired),
        "pending_criteria": len(pending),
        "weak_criteria": len(weak),
    }
    report_dir_fd = os.open(REPORT_DIR, os.O_RDONLY)
    try:
        fcntl.flock(report_dir_fd, fcntl.LOCK_EX)
        with tempfile.TemporaryDirectory(prefix=".test-report-", dir=REPORT_DIR) as staging:
            staged_md = os.path.join(staging, "report.md")
            staged_json = os.path.join(staging, "report.json")
            with open(staged_md, "w", encoding="utf-8") as f:
                f.write("\n".join(L))
            with open(staged_json, "w", encoding="utf-8") as f:
                json.dump(summary, f, ensure_ascii=False, indent=2)
            os.replace(staged_json, out_json)
            os.replace(staged_md, out_md)
        archived = archive_stale_reports(stamp)
    finally:
        os.close(report_dir_fd)

    print(f"[report] 用例定义={len(cases)} 场景={len(scenarios)} 执行次数={counts['executions']} 历史批次={len(run_ids)} 最近 run={last_run}")
    print(f"[report] 覆盖不完整={len(no_exec)} FAIL/ERROR={len(fails)} SKIP={len(skips)} "
          f"待确认合格标准={len(pending)} 弱断言={len(weak)}")
    print(f"[report] 输出：{out_md}")
    if archived:
        print(f"[report] 旧报告归档 {len(archived)} 份 → {REPORT_ARCHIVE}")


if __name__ == "__main__":
    main()
