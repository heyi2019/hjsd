#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Playwright E2E 执行结果 → 测试结果库/results.jsonl（后端执行记录器的 E2E 补口）。

为什么需要它：`tests/backend/conftest.py` 只能记录 pytest，`record_frontend_results.py`
只能记录 vitest。E2E 跑完原本只在终端留痕 —— 浏览器用例在《测试报告》里
永远显示「未执行」，报告的 E2E 行恒为 0。本脚本把 Playwright 的 JSON 报告翻成
与后端完全相同的记录格式，追加进同一份 results.jsonl，报告侧无需任何特判。

用法：
    npm run test:e2e               # playwright.config.ts 已配 json reporter
    python3 scripts/record_e2e_results.py --json test-results/playwright-report.json

关联口径：case_index.json 的 E2E 键为 `tests/e2e/<区域>/<规格文件名>::<标题>`
（2026-11-04 规格从包内 frontend/e2e/ 迁到仓库根 tests/e2e/<区域>/）。
case_index.json 按设计不入库，CI 也不跑生成器 → 文件缺失时脚本从入库的
《测试用例库.csv》自举同一份映射，避免整步因 FileNotFoundError 失败。
Playwright JSON 的 `spec.file` 是**相对 testDir 的路径**（`system/modal-footer.spec.ts`），
故必须补 `tests/e2e/` 前缀；漏了就是全部记录落空、报告仍旧显示 0。

状态映射：
    test.status  expected   -> PASS
                 unexpected -> FAIL
                 flaky      -> PASS（重试后最终通过），reason 记「重试后通过」，
                               不能记 FAIL —— 那会让报告把「不稳定」误报成「一直红」
                 skipped    -> SKIP
同一 spec 在多个 project / 多次重试下有多条 test，按最差状态归并，与后端
「参数化变体按 base nodeid 归并、同 run 内取最差」保持一致。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path

from _case_logic import read_mapping, read_scenarios
from _git import git_commit
from _result_rank import RESULT_RANK as _RANK

REPO = Path(__file__).resolve().parents[2]
FRONTEND = REPO / "frontend"
CASE_INDEX = REPO / "tests" / "backend" / "_report" / "case_index.json"
CASE_LIBRARY_CSV = REPO / "docs" / "testing" / "测试用例库.csv"
RESULTS = REPO / "docs" / "testing" / "测试结果库" / "results.jsonl"

# Playwright test.status -> 体系状态
_STATUS = {
    "expected": "PASS",
    "unexpected": "FAIL",
    "flaky": "PASS",
    "skipped": "SKIP",
}


def _skip_expr(text: str, i: int) -> int:
    """i 指向 `{`，返回配对 `}` 之后的位置。

    嵌套 `${...}` 里的 `{` 同样计入深度，故两层模板（`` `a${x ? `${n}` : ""}` ``）
    也能正确配对。标题里不会出现裸花括号，无需区分是否在字符串内。
    """
    depth = 0
    j = i
    while j < len(text):
        ch = text[j]
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return j + 1
        j += 1
    return len(text)


def _template_regex(title: str) -> "re.Pattern[str]":
    """用例库里的模板标题（含 `${...}`）→ 匹配运行时展开标题的正则。

    与 `record_frontend_results.py` 处理 `it.each` 的 `%s` 同构：源码里一个
    “全叶子走查”按中心展开，运行结果须归并到同一条模板定义。
    """
    parts: list[str] = []
    i = 0
    while i < len(title):
        j = title.find("${", i)
        if j < 0:
            parts.append(re.escape(title[i:]))
            break
        parts.append(re.escape(title[i:j]))
        parts.append(".*?")
        i = _skip_expr(title, j + 1)
    return re.compile("^" + "".join(parts) + "$", re.S)


def _build_templates(index: dict) -> dict:
    """文件 → [(模板正则, 用例键)]，供模板标题的运行时展开归并。"""
    out: dict = {}
    for key in index:
        if not key.startswith("tests/e2e/"):
            continue
        fname, _, title = key.partition("::")
        if "${" in title:
            out.setdefault(fname, []).append((_template_regex(title), key))
    return out


def _match_template(templates: dict, key: str) -> str | None:
    fname, _, title = key.partition("::")
    cands = [k for pat, k in templates.get(fname, []) if pat.match(title)]
    return cands[0] if len(cands) == 1 else None


def _walk_suites(suites, out: list) -> None:
    """递归收集 spec（describe 嵌套时 suites 会套 suites）。"""
    for s in suites or []:
        for sp in s.get("specs") or []:
            out.append(sp)
        _walk_suites(s.get("suites"), out)


def _load_case_index() -> dict:
    """nodeid -> 测试编号。

    case_index.json 由 gen_test_case_library.py 生成、按设计不入库
    （docs/README.md：CI 重建、本地各自生成）。自动化门禁不跑该生成器，
    所以 CI 上这份文件根本不存在——旧实现直接 read_text() 会抛
    FileNotFoundError，令「记录 E2E 结果」整步失败、门禁红。

    故优先读生成器产物；缺失时从用例主表和场景映射恢复同一份
    映射——生成器写 csv 的 nodeid 口径正是 f"{文件}::{函数标识}"。
    """
    if CASE_INDEX.exists():
        return json.loads(CASE_INDEX.read_text(encoding="utf-8"))
    out: dict[str, str] = {}
    for no, row in read_scenarios(CASE_LIBRARY_CSV).items():
        rel = row.get("自动化测试文件及函数")
        name = row.get("测试函数标识")
        if rel and name and no:
            out[f"{rel}::{name}"] = no
    return out


def _select_checks(steps):
    for step in steps or []:
        if step.get("title") == "H5 下拉定位检查":
            yield step
        yield from _select_checks(step.get("steps"))


def _merge(rows, key, result):
    # 每次尝试的耗时和次数只加一次，最终状态按项目和参数取最差。
    if key not in rows:
        rows[key] = dict(result)
        return
    current = rows[key]
    for field in ("duration", "executions", "select_checks", "select_failures"):
        current[field] += result[field]
    if _RANK[result["status"]] > _RANK[current["status"]]:
        current.update(status=result["status"], reason=result["reason"])
    current["flaky"] |= result["flaky"]


def main() -> int:
    ap = argparse.ArgumentParser(description="把 Playwright E2E JSON 结果写入测试结果库")
    ap.add_argument("--json", default="test-results/playwright-report.json",
                    help="playwright json reporter 的输出文件（相对 frontend/）")
    ap.add_argument("--dry-run", action="store_true", help="只统计不写入")
    args = ap.parse_args()

    report_path = Path(args.json)
    if not report_path.is_absolute():
        report_path = (FRONTEND / report_path).resolve()
    if not report_path.exists():
        print(f"[e2e] 找不到 Playwright JSON：{report_path}")
        print("[e2e] 请先执行 `npm run test:e2e`（playwright.config.ts 已配 json reporter）")
        return 2

    index: dict = _load_case_index()
    data = json.loads(report_path.read_text(encoding="utf-8"))

    specs: list = []
    _walk_suites(data.get("suites"), specs)

    raw: dict[str, dict] = {}
    for sp in specs:
        file = (sp.get("file") or "").replace("\\", "/").lstrip("./")
        title = sp.get("title") or ""
        if not file:
            continue
        key = f"tests/e2e/{file}::{title}"

        for t in sp.get("tests") or []:
            st = _STATUS.get(t.get("status") or "", "FAIL")
            flaky = t.get("status") == "flaky"
            reason = "重试后通过（flaky）" if flaky else ""
            results = t.get("results") or []
            attempts = [r for r in results if r.get("status", t.get("status")) != "skipped"]
            checks = [step for r in attempts for step in _select_checks(r.get("steps"))]
            if st == "FAIL":
                # 取最后一次尝试的错误摘要，便于直接看出红在哪
                errs = (results[-1].get("errors") or []) if results else []
                msg = errs[0].get("message") if errs and isinstance(errs[0], dict) else ""
                reason = re.sub(r"\s+", " ", (msg or ""))[:400]
            elif st == "SKIP":
                annotations = (t.get("annotations") or []) + [
                    annotation for result in results for annotation in (result.get("annotations") or [])
                ]
                reason = next((re.sub(r"\s+", " ", str(a["description"]))[:400]
                               for a in annotations if a.get("type") in ("skip", "fixme")
                               and a.get("description")), "")
            _merge(raw, key, {
                "status": st, "reason": reason, "flaky": flaky,
                "duration": sum(float(r.get("duration") or 0) for r in results) / 1000,
                "executions": len(attempts), "select_checks": len(checks),
                "select_failures": sum(bool(step.get("error")) for step in checks),
            })

    # 归并到用例库编号
    templates = _build_templates(index)
    matched: dict[str, dict] = {}
    unmatched: list[str] = []
    variants = 0
    for key, v in raw.items():
        target = key if key in index else _match_template(templates, key)
        if target is None:
            unmatched.append(key)
            continue
        if target != key:
            variants += 1
        _merge(matched, target, v)

    mapping = read_mapping(CASE_LIBRARY_CSV.parent)
    primary = {m["场景编号"]: m["用例编号"] for m in mapping if m["关系"] == "主用例"}
    select = {m["场景编号"] for m in mapping if m["流程函数"] == "checkSelectPosition"}
    scenarios = {index[key] for key in matched}
    case_numbers = {primary.get(no, no) for no in scenarios}
    now = datetime.now()
    commit = git_commit(REPO)
    run_id = f"{now.strftime('%Y%m%d-%H%M%S')}-{commit}-e2e"
    env = "ci" if (os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS")) else "local"
    evidence = str(report_path.relative_to(FRONTEND)) if report_path.is_relative_to(FRONTEND) \
        else str(report_path.name)

    if not args.dry_run and matched:
        RESULTS.parent.mkdir(parents=True, exist_ok=True)
        with RESULTS.open("a", encoding="utf-8") as f:
            for key, v in matched.items():
                f.write(json.dumps({
                    "run_id": run_id,
                    "commit": commit,
                    "env": env,
                    "db": "heijin_erp_e2e",
                    "time": now.isoformat(timespec="seconds"),
                    "nodeid": key,
                    "case_no": index[key],  # 保留历史场景编号
                    "logic_no": primary.get(index[key], index[key]),
                    "executions": v["executions"],
                    "select_checks": v["select_checks"],
                    "select_failures": v["select_failures"],
                    "status": v["status"],
                    "duration": round(v["duration"], 4),
                    "reason": (v["reason"] or "").replace("\n", " "),
                    "evidence": evidence,
                }, ensure_ascii=False) + "\n")

    dist: dict[str, int] = {}
    for v in matched.values():
        dist[v["status"]] = dist.get(v["status"], 0) + 1
    flaky_n = sum(1 for v in matched.values() if v.get("flaky"))

    scope = "H5 下拉专项 用例=1" if scenarios and scenarios <= select else f"主用例={len(case_numbers)}"
    print(f"[e2e] {scope} 登记场景={len(scenarios)} "
          f"执行次数={sum(v['executions'] for v in matched.values())} "
          f"（模板展开归并 {variants} 条） 未命中={len(unmatched)} flaky={flaky_n}")
    if scenarios & select:
        covered = [v for key, v in matched.items() if index[key] in select]
        recorded = sum(v["select_checks"] for v in covered)
        label = "H5 下拉专项 用例=1 " if not scenarios <= select else ""
        print(f"[e2e] {label}下拉场景={len(covered)} 执行次数={sum(v['executions'] for v in covered)} "
              f"定位检查次数={recorded or '无步骤记录'}")
    print(f"[e2e] 场景状态分布={dist}")
    if unmatched:
        print("[e2e] 未命中示例（用例库标题与规格漂移、或新规格未登记）：")
        for k in unmatched[:8]:
            print(f"     {k}")
    if args.dry_run:
        print("[e2e] --dry-run：未写入")
    elif matched:
        print(f"[e2e] 已追加 {len(matched)} 条 → {RESULTS}")
    else:
        print("[e2e] 无命中，未写入")
    return 0


if __name__ == "__main__":
    sys.exit(main())
